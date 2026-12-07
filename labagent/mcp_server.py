"""labagent as a Model Context Protocol server (stdio), so an AI client can list packs and GPU offers, plan a launch, and, only if you allow it,
launch and destroy.

    labagent mcp                              read-only: packs, clouds, offers, ssh keys, status, plan_launch (a dry run), plan_job, job results
    labagent mcp --allow launch               also the launch tool (rents machines: costs money)
    labagent mcp --allow launch,destroy       also destroy
    labagent mcp --allow all                  everything: launch, destroy, keys (register an SSH key), jobs (AWS job documents that change things),
                                              local (the local RAG lab and dataset snapshots: writes folders on this computer)

No dependency: the protocol is JSON-RPC 2.0, one message per line on stdin/stdout. Rules this file keeps:
- The model never writes a command line. Each tool maps to one fixed labagent command; every argument is checked against a pattern first, so a value
  can never be read as a flag, and the parameters a remote job may not set (`run.JOB_PARAM_DENY`) are refused here too.
- Every tool runs the labagent CLI as a child process with its JSON output. The child's stdout never reaches this process's stdout, which carries
  only protocol messages.
- Anything that takes minutes (launch, destroy, job documents, the local servers) starts in the background and returns a job id; `job_result`
  reads the result when it is there, `stop_job` interrupts it the way Ctrl-C would.
- Tools that spend money, delete things or write files are not even listed unless `--allow` names their group. A client should still ask the person before each call:
  the tools carry the `destructiveHint` annotation for that.
- Nothing secret goes to the model: the envelope's `secrets` list is dropped, and any line that looks like a login is removed from error text.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import signal
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, IO, List, Optional, Tuple

from . import __version__
from .run import COMMANDS as JOB_COMMANDS, JOB_PARAM_DENY, PACK_COMMANDS

PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")       # newest first; an unknown request gets the newest
GROUPS = ("launch", "destroy", "keys", "jobs", "local")                        # what --allow takes
TOOL_GROUP = {"launch": "launch", "destroy": "destroy", "ssh_key_add": "keys", "run_job": "jobs",
              "rag_init": "local", "rag_destroy": "local", "rag_serve": "local", "dataset_build": "local"}
GATED = tuple(TOOL_GROUP)
MAX_JOB_BYTES = 400_000
READ_TIMEOUT = 120                                                                # seconds, for the tools that answer at once

PACK_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,60}$")
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")                                 # same as run.NAME_RE
WORD_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,80}$")                       # cloud, gpu, region, vendor, shape: never starts with a dash
KEY_RE = re.compile(r"^[a-z_][a-z0-9_]{0,60}$")
LABEL_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.-]{0,60}$")                       # an SSH key name, a dataset name or version
TTL_RE = re.compile(r"^[0-9]{1,4}[mhd]$")
JOB_RE = re.compile(r"^[a-f0-9]{12}$")
SECRETISH = re.compile(r"(token|passw|secret|api[_-]?key|authorization|bearer|private)", re.I)

Runner = Callable[[List[str], int], Tuple[int, str, str]]          # (labagent arguments, timeout) -> (exit code, stdout, stderr)


class ToolError(Exception):
    """A problem the model or the person can act on. Shown as the tool's error text."""


def cli_command(argv: List[str]) -> List[str]:
    return [sys.executable, "-m", "labagent.cli"] + argv


def run_cli(argv: List[str], timeout: int) -> Tuple[int, str, str]:
    try:
        p = subprocess.run(cli_command(argv), stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ToolError(f"labagent did not answer within {timeout} seconds")
    return p.returncode, p.stdout, p.stderr


def jobs_dir() -> Path:
    return Path(os.environ.get("LABAGENT_HOME") or Path.home() / ".labagent") / "mcp" / "jobs"


# -- checking what the model sent ---------------------------------------------------------------------------------------------------------
def _word(args: Dict[str, Any], key: str, pattern=WORD_RE, required: bool = False) -> Optional[str]:
    v = args.get(key)
    if v is None or v == "":
        if required:
            raise ToolError(f"'{key}' is required")
        return None
    if not isinstance(v, str) or not pattern.match(v):
        raise ToolError(f"'{key}' has characters that are not allowed, or is too long")
    return v


def _number(args: Dict[str, Any], key: str, lo: float, hi: float, whole: bool = False) -> Optional[str]:
    v = args.get(key)
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not lo <= v <= hi or (whole and int(v) != v):
        raise ToolError(f"'{key}' must be a {'whole ' if whole else ''}number from {lo:g} to {hi:g}")
    return str(int(v)) if whole else f"{v:g}"


def _path(args: Dict[str, Any], key: str, required: bool = False, suffixes: Tuple[str, ...] = ()) -> Optional[str]:
    """A path on this computer, made absolute. One line, never starting with a dash (so it cannot be read as a flag)."""
    v = args.get(key)
    if v is None or v == "":
        if required:
            raise ToolError(f"'{key}' is required")
        return None
    if not isinstance(v, str) or len(v) > 400 or v.startswith("-") or any(ord(c) < 32 or ord(c) == 127 for c in v):
        raise ToolError(f"'{key}' must be a path of one line that does not start with a dash")
    if suffixes and not v.lower().endswith(suffixes):
        raise ToolError(f"'{key}' must end in " + " or ".join(suffixes))
    return str(Path(v).expanduser().resolve())


def _cohort(args: Dict[str, Any]) -> Optional[str]:
    v = args.get("cohort")
    if v is None or v == "":
        return None
    if not isinstance(v, str) or len(v.strip()) > 80 or not v.strip() or v.strip().startswith("-") or any(ord(c) < 32 or ord(c) == 127 for c in v):
        raise ToolError("'cohort' must be one line of at most 80 characters that does not start with a dash")
    return v.strip()


def _params(args: Dict[str, Any]) -> List[str]:
    params = args.get("params") or {}
    if not isinstance(params, dict):
        raise ToolError("'params' must be an object of name: value")
    denied = sorted(JOB_PARAM_DENY & set(params))
    if denied:
        raise ToolError("these parameters cannot be set from here: " + ", ".join(denied))
    out: List[str] = []
    for k, v in params.items():
        if not isinstance(k, str) or not KEY_RE.match(k):
            raise ToolError(f"parameter name not allowed: {str(k)[:40]}")
        if isinstance(v, bool):
            v = "true" if v else "false"
        if not isinstance(v, (str, int, float)) or len(str(v)) > 500 or "\n" in str(v):
            raise ToolError(f"parameter '{k}' must be one line of text or a number")
        out += ["--param", f"{k}={v}"]              # always after --param and prefixed by the name, so a value is never read as a flag
    return out


def launch_argv(verb: str, args: Dict[str, Any]) -> List[str]:
    """The fixed command for launch, plan_launch (launch --dry-run) and destroy.

    Three ways to say what: a launch file (`file`, with pack and name inside it), a pack and a name, or for destroy a name alone (labagent
    remembers which pack and cloud that instance was launched with)."""
    file = _path(args, "file", suffixes=(".yaml", ".yml"))
    pack, name = _word(args, "pack", PACK_RE), _word(args, "name", NAME_RE)
    if file:
        out = [verb] + ([pack] if pack else []) + ["-f", file] + (["--name", name] if name else [])
    elif pack:
        out = [verb, pack, "--name", _word(args, "name", NAME_RE, required=True) or ""]
    elif verb == "destroy" and name:
        out = [verb, name]
    else:
        raise ToolError("give 'pack' and 'name', or a launch 'file'" + (", or for destroy just the instance 'name'" if verb == "destroy" else ""))
    if verb == "launch":
        cohort = _cohort(args)
        if cohort:
            out += ["--cohort", cohort]
        for key, flag in (("cloud", "--cloud"), ("gpu", "--gpu")):
            v = _word(args, key)
            if v:
                out += [flag, v]
        mode = args.get("mode")
        if mode is not None:
            if mode not in ("mig", "whole", "shared"):
                raise ToolError("'mode' must be mig, whole or shared")
            out += ["--mode", mode]
        ttl = _word(args, "ttl", TTL_RE)
        if ttl:
            out += ["--ttl", ttl]
    return out + _params(args)


def shown(argv: List[str]) -> str:
    return "labagent " + " ".join(shlex.quote(a) for a in argv)


def scrub(text: str, lines: int = 15) -> str:
    """The last lines of an error stream, without anything that looks like a login."""
    kept = [ln for ln in text.strip().splitlines() if not SECRETISH.search(ln)]
    return "\n".join(kept[-lines:])[:3000]


def clean_envelope(doc: Any) -> Any:
    if isinstance(doc, dict) and "secrets" in doc:
        n = len(doc["secrets"]) if isinstance(doc["secrets"], list) else 0
        doc = dict(doc, secrets=f"{n} sealed item(s), not shown here")
    return doc


# -- the tools ----------------------------------------------------------------------------------------------------------------------------
def _schema(props: Dict[str, Any], required: Optional[List[str]] = None) -> Dict[str, Any]:
    return {"type": "object", "properties": props, "required": required or [], "additionalProperties": False}


_S = {"type": "string"}
_LAUNCH_PROPS = {
    "pack": dict(_S, description="Pack id from list_packs, e.g. gpu-notebooks"),
    "name": dict(_S, description="Instance name: lower-case letters, digits and dashes, up to 31 characters. Re-running with the same name resumes"),
    "cloud": dict(_S, description="GPU packs: cloud id from list_clouds, e.g. shadeform, lambda, runpod"),
    "gpu": dict(_S, description="GPU packs: shape, e.g. H100 or H100x8"),
    "mode": {"type": "string", "enum": ["mig", "whole", "shared"], "description": "gpu-notebooks on a VM: mig (one JupyterLab per GPU slice), whole or shared"},
    "ttl": dict(_S, description="Planned lifetime, e.g. 90m, 2h, 1d. Only some clouds delete the machine themselves at that point"),
    "params": {"type": "object", "description": "Other pack parameters by name (list_packs with a pack id shows them)", "additionalProperties": {"type": ["string", "number", "boolean"]}},
    "cohort": dict(_S, description="The cohort this machine is for (a class, a workshop, a hackathon group), by name, e.g. Fall workshop. Only recorded, for a console that attaches the machine to that cohort"),
    "file": dict(_S, description="Path of a YAML launch file (.yaml or .yml) on this computer, holding pack, name, cohort and params. Then pack and name are optional; arguments given here win over the file"),
}
_JOB_PROPS = {
    "job": {"type": "object", "description": "A labagent job document: {command, mode, cohort: {id, created_date}, learners: [...], ruleset: {...}, options: {...}, ...}. "
                                             "list_job_commands names the commands; the job contract is in docs/job-contract.md"},
    "plan_from_job": dict(_S, description="For mode apply: the job_id of the earlier plan_job whose plan is applied, instead of pasting the plan into the job"),
}
_DIR = dict(_S, description="Folder on this computer (absolute, or starting with ~)")
_READ = {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True}

TOOLS: List[Dict[str, Any]] = [
    {"name": "list_packs", "annotations": dict(_READ, openWorldHint=False),
     "description": "The lab packs labagent can launch. Without `pack`: id, title, summary, platforms and cost tier of each. With `pack`: that pack's full entry, including its parameters.",
     "inputSchema": _schema({"pack": dict(_S, description="A pack id, to see its parameters")})},
    {"name": "list_clouds", "annotations": dict(_READ, openWorldHint=False),
     "description": "The GPU clouds this install knows, what each can do, and whether its API key is set (never the key itself).",
     "inputSchema": _schema({})},
    {"name": "gpu_offers", "annotations": dict(_READ, openWorldHint=True),
     "description": "GPU machines that can be rented right now, cheapest first, with the hourly price in US dollars and the launch parameters for each. Read only: asks the clouds' price lists, rents nothing.",
     "inputSchema": _schema({
         "cloud": dict(_S, description="One cloud id. Without it: every cloud whose API key is set"),
         "gpu": dict(_S, description="GPU family, e.g. H100, H200, A100, L40S"),
         "gpus": {"type": "integer", "minimum": 1, "maximum": 16, "description": "Exactly this many GPUs per machine"},
         "region": _S, "vendor": _S,
         "location": {"type": "string", "enum": ["europe", "north-america", "asia-pacific"]},
         "kind": {"type": "string", "enum": ["vm", "baremetal", "container"]},
         "max_price": {"type": "number", "minimum": 0, "maximum": 1000, "description": "At most this many dollars per hour"},
         "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "How many of the cheapest to return (default 10)"}})},
    {"name": "list_ssh_keys", "annotations": dict(_READ, openWorldHint=True),
     "description": "The SSH keys registered in one cloud account: ids, names and fingerprints (never key material).",
     "inputSchema": _schema({"cloud": dict(_S, description="Cloud id")}, ["cloud"])},
    {"name": "status", "annotations": dict(_READ, openWorldHint=False),
     "description": "What was launched from this computer and not yet destroyed (from the local record; it does not ask the clouds).",
     "inputSchema": _schema({})},
    {"name": "plan_launch", "annotations": dict(_READ, openWorldHint=False),
     "description": "A dry run of a launch: checks the pack, name and parameters and lists the steps. Creates nothing and costs nothing. Also returns the exact command a person can run by hand.",
     "inputSchema": _schema(_LAUNCH_PROPS)},
    {"name": "job_result", "annotations": dict(_READ, openWorldHint=False),
     "description": "The state of something started here in the background: running (with its latest progress lines), or finished with its result. Launches take 10 to 20 minutes: check again after a minute or two, do not start the same thing twice.",
     "inputSchema": _schema({"job_id": dict(_S, description="The job_id a tool returned")}, ["job_id"])},
    {"name": "list_jobs", "annotations": dict(_READ, openWorldHint=False),
     "description": "The background jobs started through this server, newest first: id, what it was, when, and whether it is running or finished.",
     "inputSchema": _schema({"limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "How many (default 10)"}})},
    {"name": "list_job_commands", "annotations": dict(_READ, openWorldHint=False),
     "description": "The commands a job document can carry (the AWS cohort engine: provision, inventory, sweep, reset, offboard, audit, cleanup; plus launch and destroy, which have their own tools here).",
     "inputSchema": _schema({})},
    {"name": "plan_job", "annotations": dict(_READ, openWorldHint=True),
     "description": "Run a job document that only looks: inventory, audit, sweep or cleanup with mode plan, provision with mode dry-run. Reads the AWS account, changes nothing. Starts in the background and returns a job_id; a plan's id is what run_job applies.",
     "inputSchema": _schema({"job": _JOB_PROPS["job"]}, ["job"])},
    {"name": "terraform_state_backend_path", "annotations": dict(_READ, openWorldHint=False),
     "description": "Where the packaged Terraform module for the state backend is on this computer.",
     "inputSchema": _schema({})},
    {"name": "launch", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": True},
     "description": "Launch a lab pack. THIS CAN RENT REAL MACHINES AND COST MONEY, and some clouds bill until destroy is run. Call plan_launch first, tell the person the hourly price and lifetime, and get their yes before calling this. Starts in the background and returns a job_id for job_result.",
     "inputSchema": _schema(_LAUNCH_PROPS)},
    {"name": "destroy", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": True},
     "description": "Remove what a pack instance created (for GPU packs: delete the rented machine and everything on it). Cannot be undone. Get the person's yes first. `confirm_name` must repeat `name`. Starts in the background and returns a job_id for job_result.",
     "inputSchema": _schema({"pack": dict(_S, description="Pack id. Optional: labagent remembers the pack of an instance it launched"), "name": dict(_S, description="The instance name from status"),
                             "confirm_name": dict(_S, description="The same instance name again"), "params": _LAUNCH_PROPS["params"], "file": _LAUNCH_PROPS["file"]}, ["confirm_name"])},
    {"name": "stop_job", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": True},
     "description": "Interrupt a background job started by this server, the way Ctrl-C would. An interrupted launch deletes the machine it rented; a local server just stops.",
     "inputSchema": _schema({"job_id": dict(_S, description="The job_id to stop")}, ["job_id"])},
    {"name": "ssh_key_add", "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": True},
     "description": "Make labagent's one SSH key on this computer if it does not exist yet (never overwritten) and add its PUBLIC half to a cloud account, so launches there can be logged in to. `cloud` all means every cloud whose API key is set.",
     "inputSchema": _schema({"cloud": dict(_S, description="Cloud id, or all"), "name": dict(_S, description="What the cloud calls the key, e.g. labagent")}, ["cloud", "name"])},
    {"name": "run_job", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": False, "openWorldHint": True},
     "description": "Run a job document that CHANGES an AWS account: provision (creates learner users), reset, offboard, and sweep or cleanup with mode apply (DELETES the resources in the plan). Get the person's yes first, after showing them the plan. For apply give plan_from_job. Starts in the background and returns a job_id. Passwords stay encrypted in the result file and are not shown here.",
     "inputSchema": _schema(_JOB_PROPS, ["job"])},
    {"name": "rag_init", "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
     "description": "Create the local, zero-cost RAG lab folder: README, .env, sample documents and notebooks. Refuses to overwrite existing files unless `force`.",
     "inputSchema": _schema({"dir": _DIR, "force": {"type": "boolean", "description": "Overwrite files that already exist"},
                             "solutions": {"type": "boolean", "description": "Instructors: also write the solved notebooks"}}, ["dir"])},
    {"name": "rag_destroy", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": False},
     "description": "DELETE a lab folder that rag_init created, with everything in it. labagent refuses a folder that is not such a lab. `confirm_dir` must repeat `dir`.",
     "inputSchema": _schema({"dir": _DIR, "confirm_dir": dict(_S, description="The same folder again")}, ["dir", "confirm_dir"])},
    {"name": "rag_serve", "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": False, "openWorldHint": False},
     "description": "Start a local server for the RAG lab on this computer: `ide` (VS Code in the browser, port 8080) or `playground` (chunks, scores and answers, port 8501). It runs until stop_job; job_result shows its address.",
     "inputSchema": _schema({"what": {"type": "string", "enum": ["ide", "playground"]}, "dir": _DIR,
                             "port": {"type": "integer", "minimum": 1024, "maximum": 65535}}, ["what", "dir"])},
    {"name": "dataset_build", "annotations": {"readOnlyHint": False, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False},
     "description": "Maintainers: package a chunk file (JSONL) or a folder of tables as a versioned, checksummed dataset snapshot in `out`. Give exactly one of `chunks` and `tables`.",
     "inputSchema": _schema({"chunks": dict(_S, description="Path of a JSONL file of chunks"), "tables": dict(_S, description="Folder of CSV or Parquet files with a provenance.json"),
                             "name": dict(_S, description="Dataset name"), "version": dict(_S, description="Version, e.g. 2026.12"), "out": dict(_S, description="Output folder")}, ["name", "version", "out"])},
]
JOB_LOOKS = {"inventory": None, "audit": None, "sweep": "plan", "cleanup": "plan", "provision": "dry-run"}        # the commands plan_job takes, and the mode each must have


class Server:
    def __init__(self, allow: Tuple[str, ...] = (), runner: Runner = run_cli, spawn: Optional[Callable[[List[str], Path], Any]] = None):
        self.allow = tuple(g for g in GROUPS if g in allow or "all" in allow)
        self.runner = runner
        self.spawn = spawn or self._spawn
        self.jobs: Dict[str, Any] = {}             # job id -> the child process, for jobs started by this server

    # ---- protocol ----
    def tools(self) -> List[Dict[str, Any]]:
        on = [t for t in TOOLS if t["name"] not in TOOL_GROUP or TOOL_GROUP[t["name"]] in self.allow]
        return [t for t in on if t["name"] != "stop_job" or self.allow]             # nothing can be started without a group, so nothing to stop

    def instructions(self) -> str:
        names = [n for n, g in TOOL_GROUP.items() if g in self.allow]
        gated = ("Tools that change things are enabled here: " + ", ".join(names) + ". Always ask the person before calling one, and say the price or what is deleted."
                 if names else "Tools that change things (launch, destroy and the rest) are switched off on this server: use plan_launch and plan_job, and give the person the command to run.")
        return ("labagent builds and tears down hands-on labs. Start with list_packs; for GPU labs use list_clouds and gpu_offers to find a machine, "
                "then plan_launch. AWS cohort work goes through job documents: list_job_commands, then plan_job. " + gated + " Secrets (lab tokens, passwords, keys) are never returned by these tools.")

    def handle(self, msg: Any) -> Optional[Dict[str, Any]]:
        """One JSON-RPC message in, the reply out (None for a notification)."""
        if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0" or not isinstance(msg.get("method"), str):
            if isinstance(msg, dict) and "method" not in msg and ("result" in msg or "error" in msg):
                return None                         # a reply to something we never asked: ignore
            return _error(msg.get("id") if isinstance(msg, dict) else None, -32600, "Invalid Request")
        method, mid, params = msg["method"], msg.get("id"), msg.get("params") or {}
        if "id" not in msg:
            return None                             # a notification (notifications/initialized, cancelled, ...): nothing to answer
        if method == "initialize":
            asked = params.get("protocolVersion") if isinstance(params, dict) else None
            return _result(mid, {"protocolVersion": asked if asked in PROTOCOL_VERSIONS else PROTOCOL_VERSIONS[0],
                                 "capabilities": {"tools": {"listChanged": False}},
                                 "serverInfo": {"name": "labagent", "title": "LabAgent", "version": __version__}, "instructions": self.instructions()})
        if method == "ping":
            return _result(mid, {})
        if method == "tools/list":
            return _result(mid, {"tools": self.tools()})
        if method == "tools/call":
            if not isinstance(params, dict) or not isinstance(params.get("name"), str):
                return _error(mid, -32602, "tools/call needs a tool name")
            name, args = params["name"], params.get("arguments") or {}
            if name not in [t["name"] for t in self.tools()] or not isinstance(args, dict):
                return _error(mid, -32602, f"Unknown tool: {name[:60]}" if isinstance(args, dict) else "arguments must be an object")
            try:
                return _result(mid, _content(self.call(name, args), False))
            except ToolError as e:
                return _result(mid, _content({"error": str(e)}, True))
            except Exception as e:                  # never let one bad call end the server; the class name only, like the packs do
                return _result(mid, _content({"error": f"internal error ({type(e).__name__})"}, True))
        return _error(mid, -32601, f"Method not found: {method[:60]}")

    # ---- tools ----
    def call(self, name: str, args: Dict[str, Any]) -> Any:
        unknown = sorted(set(args) - set(next(t for t in TOOLS if t["name"] == name)["inputSchema"]["properties"]))
        if unknown:
            raise ToolError("unknown argument(s): " + ", ".join(str(u)[:40] for u in unknown))
        return getattr(self, "tool_" + name)(args)

    def _json(self, argv: List[str]) -> Any:
        code, out, err = self.runner(argv, READ_TIMEOUT)
        try:
            return clean_envelope(json.loads(out))
        except ValueError:
            raise ToolError(f"labagent failed (exit {code}): {scrub(err) or 'no output'}")

    def tool_list_packs(self, args: Dict[str, Any]) -> Any:
        want = _word(args, "pack", PACK_RE)
        packs = self._json(["packs", "--json"]).get("packs", [])
        if want:
            hit = [p for p in packs if p.get("id") == want or want in (p.get("aliases") or [])]
            if not hit:
                raise ToolError(f"no pack '{want}'. Known: " + ", ".join(p.get("id", "") for p in packs))
            return hit[0]
        return {"packs": [{k: p.get(k) for k in ("id", "title", "summary", "platforms", "cost_tier")} for p in packs]}

    def tool_list_clouds(self, args: Dict[str, Any]) -> Any:
        return self._json(["compute", "clouds", "--json"])

    def tool_gpu_offers(self, args: Dict[str, Any]) -> Any:
        argv = ["compute", "offers", "--json", "--limit", _number(args, "limit", 1, 50, whole=True) or "10"]
        for key, flag in (("cloud", "--cloud"), ("gpu", "--gpu"), ("region", "--region"), ("vendor", "--vendor")):
            v = _word(args, key)
            if v:
                argv += [flag, v]
        for key, allowed, flag in (("location", ("europe", "north-america", "asia-pacific"), "--location"), ("kind", ("vm", "baremetal", "container"), "--kind")):
            if args.get(key) is not None:
                if args[key] not in allowed:
                    raise ToolError(f"'{key}' must be one of: " + ", ".join(allowed))
                argv += [flag, args[key]]
        for key, flag, lo, hi, whole in (("gpus", "--gpus", 1, 16, True), ("max_price", "--max-price", 0, 1000, False)):
            v = _number(args, key, lo, hi, whole)
            if v:
                argv += [flag, v]
        return self._json(argv)

    def tool_list_ssh_keys(self, args: Dict[str, Any]) -> Any:
        return self._json(["compute", "ssh-keys", "--json", "--cloud", _word(args, "cloud", required=True) or ""])

    def tool_status(self, args: Dict[str, Any]) -> Any:
        return self._json(["status", "--json"])

    def tool_plan_launch(self, args: Dict[str, Any]) -> Any:
        argv = launch_argv("launch", args)
        plan = self._json(argv + ["--dry-run", "--json"])
        return {"plan": plan, "command": shown(argv), "note": "Nothing was created. " + ("To run it, call launch after the person agrees." if "launch" in self.allow
                else "This server cannot launch: give the person the command to run themselves.")}

    def tool_launch(self, args: Dict[str, Any]) -> Any:
        argv = launch_argv("launch", args)
        return self._start("launch", argv, lambda out: argv + ["--output", str(out), "--color", "never"])

    def tool_destroy(self, args: Dict[str, Any]) -> Any:
        rest = {k: v for k, v in args.items() if k != "confirm_name"}
        if not isinstance(args.get("confirm_name"), str) or not args["confirm_name"]:
            raise ToolError("confirm_name is required: the instance name again")
        if args.get("name") is not None and args["confirm_name"] != args["name"]:
            raise ToolError("confirm_name must repeat the instance name exactly")
        argv = launch_argv("destroy", rest)
        if args.get("name") is None and args["confirm_name"] not in self._file_names(rest):
            raise ToolError("confirm_name must be the instance name that the launch file names")
        return self._start("destroy", argv, lambda out: argv + ["--output", str(out), "--color", "never"])

    def _file_names(self, args: Dict[str, Any]) -> List[str]:
        """The instance name inside a launch file, for destroy's confirmation. Read with labagent's own strict loader."""
        from . import spec
        try:
            return [n for n in [spec.load(_path(args, "file") or "").get("name")] if n]
        except spec.SpecError as e:
            raise ToolError(str(e))

    # ---- job documents (the AWS cohort engine) ----
    def tool_list_job_commands(self, args: Dict[str, Any]) -> Any:
        return {"commands": sorted(JOB_COMMANDS), "looks_only": {c: (m or "any mode") for c, m in JOB_LOOKS.items()},
                "note": "launch and destroy have their own tools here (plan_launch, launch, destroy). The rest go through plan_job (looks only) and run_job (changes things)."}

    def _job(self, args: Dict[str, Any]) -> Dict[str, Any]:
        job = args.get("job")
        if not isinstance(job, dict) or not isinstance(job.get("command"), str):
            raise ToolError("'job' must be an object with a command")
        if job["command"] not in JOB_COMMANDS:
            raise ToolError("unknown command. One of: " + ", ".join(sorted(JOB_COMMANDS)))
        if job["command"] in PACK_COMMANDS:
            raise ToolError("launch and destroy have their own tools here: plan_launch, launch and destroy")
        if len(json.dumps(job)) > MAX_JOB_BYTES:
            raise ToolError("the job document is too large")
        return job

    def _run_job(self, verb: str, job: Dict[str, Any]) -> Any:
        d = self._dir()
        ident = uuid.uuid4().hex[:12]
        job_file = d / f"{ident}.job.json"                       # holds the roster: only the owner can read it, and job_result removes it when the run ends
        fd = os.open(str(job_file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(job, f)
        label = ["run", "--job", f"<{job['command']}" + (f", mode {job['mode']}" if job.get("mode") else "") + ">"]
        return self._start(verb, label, lambda out: ["run", "--job", str(job_file), "--output", str(out)], ident)

    def tool_plan_job(self, args: Dict[str, Any]) -> Any:
        job = self._job(args)
        cmd, mode = job["command"], job.get("mode")
        if cmd not in JOB_LOOKS or (JOB_LOOKS[cmd] and mode != JOB_LOOKS[cmd]):
            raise ToolError(f"plan_job only looks: inventory, audit, sweep or cleanup with mode plan, provision with mode dry-run. '{cmd}'"
                            + (f" with mode {mode}" if mode else "") + " changes things: that is run_job" + ("" if "jobs" in self.allow else ", which is switched off on this server"))
        return self._run_job("plan_job", job)

    def tool_run_job(self, args: Dict[str, Any]) -> Any:
        job = dict(self._job(args))
        source = _word(args, "plan_from_job", JOB_RE)
        if source:
            prior = self._dir() / f"{source}.json"
            try:
                plan = json.loads(prior.read_text(encoding="utf-8")).get("plan")
            except (OSError, ValueError):
                plan = None
            if not isinstance(plan, dict) or not plan.get("hash"):
                raise ToolError("that job has no plan to apply: run plan_job first and wait until job_result says it finished")
            job["plan"] = plan
            job.setdefault("approved_hash", plan["hash"])            # the person approved the plan this job_id showed them
        return self._run_job("run_job", job)

    # ---- keys, the local RAG lab, datasets ----
    def tool_ssh_key_add(self, args: Dict[str, Any]) -> Any:
        return self._json(["compute", "ssh-key-add", "--json", "--cloud", _word(args, "cloud", required=True) or "", "--name", _word(args, "name", LABEL_RE, required=True) or ""])

    def tool_terraform_state_backend_path(self, args: Dict[str, Any]) -> Any:
        code, out, err = self.runner(["bootstrap-path"], READ_TIMEOUT)
        if code != 0 or not out.strip():
            raise ToolError(f"labagent failed (exit {code}): {scrub(err) or 'no output'}")
        return {"path": out.strip()}

    def _text(self, argv: List[str]) -> Any:
        """For the commands that print text, not JSON."""
        code, out, err = self.runner(argv, READ_TIMEOUT)
        if code != 0:
            raise ToolError(f"labagent failed (exit {code}): {scrub(err) or scrub(out) or 'no output'}")
        return {"ok": True, "output": scrub(out, 40), "command": shown(argv)}

    def tool_rag_init(self, args: Dict[str, Any]) -> Any:
        argv = ["rag", "init", "--dir", _path(args, "dir", required=True) or ""]
        for key in ("force", "solutions"):
            if args.get(key) not in (None, False, True):
                raise ToolError(f"'{key}' must be true or false")
            if args.get(key):
                argv.append("--" + key)
        return self._text(argv)

    def tool_rag_destroy(self, args: Dict[str, Any]) -> Any:
        if not args.get("dir") or args.get("confirm_dir") != args.get("dir"):
            raise ToolError("confirm_dir must repeat dir exactly")
        return self._text(["rag", "destroy", "--dir", _path(args, "dir", required=True) or "", "--yes"])

    def tool_rag_serve(self, args: Dict[str, Any]) -> Any:
        if args.get("what") not in ("ide", "playground"):
            raise ToolError("'what' must be ide or playground")
        argv = ["rag", args["what"], "--dir", _path(args, "dir", required=True) or ""]
        port = _number(args, "port", 1024, 65535, whole=True)
        if port:
            argv += ["--port", port]
        return self._start("rag_serve", argv, lambda out: argv, note="It keeps running until stop_job. job_result shows the address it printed.")

    def tool_dataset_build(self, args: Dict[str, Any]) -> Any:
        chunks, tables = _path(args, "chunks"), _path(args, "tables")
        if bool(chunks) == bool(tables):
            raise ToolError("give exactly one of 'chunks' and 'tables'")
        argv = ["dataset", "--chunks" if chunks else "--tables", chunks or tables or "", "--name", _word(args, "name", LABEL_RE, required=True) or "",
                "--version", _word(args, "version", LABEL_RE, required=True) or "", "--out", _path(args, "out", required=True) or ""]
        return self._json(argv)

    # ---- background jobs ----
    def _dir(self) -> Path:
        d = jobs_dir()
        d.mkdir(parents=True, exist_ok=True)
        os.chmod(d, 0o700)
        return d

    def _spawn(self, argv: List[str], log_file: Path) -> Any:
        log = open(log_file, "w", encoding="utf-8")
        return subprocess.Popen(cli_command(argv), stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)

    def _start(self, verb: str, label: List[str], full: Callable[[Path], List[str]], job: Optional[str] = None, note: Optional[str] = None) -> Any:
        """Start `full(result file)` in the background. `label` is the command as a person would type it: no temporary paths, nothing from a job's roster."""
        d = self._dir()
        job = job or uuid.uuid4().hex[:12]
        (d / f"{job}.meta.json").write_text(json.dumps({"verb": verb, "command": shown(label), "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}), encoding="utf-8")
        self.jobs[job] = self.spawn(full(d / f"{job}.json"), d / f"{job}.log")
        return {"job_id": job, "state": "running", "command": shown(label),
                "note": note or "Started in the background. Call job_result with this job_id in a minute or two; do not start it again."}

    def _state(self, job: str) -> Tuple[str, Optional[int]]:
        d = jobs_dir()
        proc = self.jobs.get(job)
        code = proc.poll() if proc is not None else None
        if proc is not None and code is None:
            return "running", None
        if (d / f"{job}.json").is_file():
            return "finished", code
        return ("unknown" if proc is None else ("finished" if code == 0 else "failed")), code

    def tool_list_jobs(self, args: Dict[str, Any]) -> Any:
        limit = int(_number(args, "limit", 1, 50, whole=True) or 10)
        d = jobs_dir()
        metas = sorted(d.glob("*.meta.json"), key=lambda f: f.stat().st_mtime, reverse=True)[:limit] if d.is_dir() else []
        out = []
        for f in metas:
            job = f.name.split(".")[0]
            try:
                out.append(dict(json.loads(f.read_text(encoding="utf-8")), job_id=job, state=self._state(job)[0]))
            except ValueError:
                continue
        return {"jobs": out}

    def tool_stop_job(self, args: Dict[str, Any]) -> Any:
        job = _word(args, "job_id", JOB_RE, required=True) or ""
        proc = self.jobs.get(job)
        if proc is None:
            raise ToolError("this server did not start that job, so it cannot stop it")
        if proc.poll() is not None:
            return {"job_id": job, "state": self._state(job)[0], "note": "It had already ended."}
        try:
            os.killpg(proc.pid, signal.SIGINT)                  # the job is its own process group; SIGINT is Ctrl-C, so a launch cleans up what it rented
        except (ProcessLookupError, PermissionError, AttributeError, OSError):
            proc.send_signal(signal.SIGINT)
        return {"job_id": job, "state": "stopping", "note": "Interrupted. A launch now deletes what it rented: check job_result, then status."}

    def tool_job_result(self, args: Dict[str, Any]) -> Any:
        job = _word(args, "job_id", JOB_RE, required=True) or ""
        d = jobs_dir()
        meta_file, out, log = d / f"{job}.meta.json", d / f"{job}.json", d / f"{job}.log"
        if not meta_file.is_file():
            raise ToolError("no such job")
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        proc = self.jobs.get(job)
        code = proc.poll() if proc is not None else None
        tail = scrub(log.read_text(encoding="utf-8", errors="replace"), 8) if log.is_file() else ""
        if proc is None or code is not None:
            try:
                (d / f"{job}.job.json").unlink()                 # the roster is not kept once the run has ended
            except OSError:
                pass
        if out.is_file() and (proc is None or code is not None):
            try:
                return dict(meta, job_id=job, state="finished", result=clean_envelope(json.loads(out.read_text(encoding="utf-8"))), result_file=str(out))
            except ValueError:
                pass                                # still being written, or not JSON: fall through
        if proc is not None and code is None:
            return dict(meta, job_id=job, state="running", progress=tail)
        if proc is not None and code == 0:
            return dict(meta, job_id=job, state="finished", output=tail)                 # a command with no result file (a local server that was stopped)
        if proc is None and not out.is_file():
            return dict(meta, job_id=job, state="unknown", note="This server did not start that job (it may have been restarted) and no result was written. Check with status.")
        return dict(meta, job_id=job, state="failed", exit_code=code, error=scrub(log.read_text(encoding="utf-8", errors="replace")) if log.is_file() else "no output")


def _result(mid: Any, result: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": mid, "result": result}


def _error(mid: Any, code: int, message: str) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": mid, "error": {"code": code, "message": message}}


def _content(doc: Any, is_error: bool) -> Dict[str, Any]:
    return {"content": [{"type": "text", "text": json.dumps(doc, indent=1, ensure_ascii=False)}], "isError": is_error}


def serve(server: Server, stdin: IO[str], stdout: IO[str]) -> int:
    """Read one JSON-RPC message per line until stdin closes. Each request is answered on its own thread, so a slow tool does not block a ping."""
    lock = threading.Lock()
    threads: List[threading.Thread] = []

    def send(reply: Optional[Dict[str, Any]]) -> None:
        if reply is not None:
            with lock:
                stdout.write(json.dumps(reply, ensure_ascii=False, separators=(",", ":")) + "\n")
                stdout.flush()

    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            send(_error(None, -32700, "Parse error"))
            continue
        for one in (msg if isinstance(msg, list) else [msg]):
            if isinstance(one, dict) and one.get("method") == "tools/call":
                t = threading.Thread(target=lambda m=one: send(server.handle(m)), daemon=True)
                t.start()
                threads.append(t)
            else:
                send(server.handle(one))
    for t in threads:
        t.join(timeout=READ_TIMEOUT + 5)
    return 0


def add_parser(sub) -> None:
    m = sub.add_parser("mcp", help="Run labagent as a Model Context Protocol server on stdin/stdout, for AI clients (read-only unless --allow is given)")
    m.add_argument("--allow", default=os.environ.get("LABAGENT_MCP_ALLOW", ""), metavar="LIST",
                   help="Comma-separated groups of tools to switch on beyond the read-only ones: launch (rents machines, costs money), destroy, "
                        "keys (register an SSH key in a cloud), jobs (AWS job documents that change an account), local (the local RAG lab and dataset "
                        "snapshots: writes folders on this computer), or all. Or LABAGENT_MCP_ALLOW")


def run(args) -> int:
    allow = tuple(a.strip() for a in (args.allow or "").split(",") if a.strip())
    bad = [a for a in allow if a not in GROUPS + ("all",)]
    if bad:
        print(f"error: --allow takes {', '.join(GROUPS)} or all; not: {', '.join(bad)}", file=sys.stderr)
        return 2
    if sys.stdin.isatty():
        print("labagent mcp speaks a protocol on stdin/stdout and is started by an AI client, not typed into. See docs/mcp.md.", file=sys.stderr)
    return serve(Server(allow=allow), sys.stdin, sys.stdout)
