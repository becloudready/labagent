"""labagent as a Model Context Protocol server (stdio), so an AI client can find GPU offers, plan an instance, and, only if you allow it,
create and delete instances.

    labagent mcp                              read-only: instance kinds, clouds, offers, ssh keys, instances, plan_instance (a dry run)
    labagent mcp --allow create               also create_instance (rents machines: costs money)
    labagent mcp --allow create,delete        also delete_instance

No dependency: the protocol is JSON-RPC 2.0, one message per line on stdin/stdout. Rules this file keeps:
- The model never writes a command line. Each tool maps to one fixed labagent command; every argument is checked against a pattern first, so a value
  can never be read as a flag, and the settings a remote job may not set (`jobs.JOB_PARAM_DENY`) are refused here too.
- Every tool runs the labagent CLI as a child process with its JSON output. The child's stdout never reaches this process's stdout, which carries
  only protocol messages.
- create and delete take minutes, so they start in the background and return a job id; `job_result` reads the result envelope when it is there.
- Tools that spend money or delete things are not even listed unless `--allow` names them. A client should still ask the person before each call:
  the tools carry the `destructiveHint` annotation for that.
- Nothing secret goes to the model: the envelope's `secrets` list is dropped, and any line that looks like a login is removed from error text.
"""
from __future__ import annotations

import json
import os
import re
import shlex
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, IO, List, Optional, Tuple

from . import __version__
from .jobs import JOB_PARAM_DENY

PROTOCOL_VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05")       # newest first; an unknown request gets the newest
GATED = ("create", "delete")                                                       # the --allow names; each switches on one tool
GATED_TOOL = {"create_instance": "create", "delete_instance": "delete"}
READ_TIMEOUT = 120                                                                # seconds, for the tools that answer at once

KIND_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")                                 # same as jobs.NAME_RE: never starts with a dash
WORD_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,80}$")                       # cloud, gpu, region, vendor, shape: never starts with a dash
KEY_RE = re.compile(r"^[a-z_][a-z0-9_]{0,60}$")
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


def instance_argv(verb: str, args: Dict[str, Any]) -> List[str]:
    """The fixed command for create_instance, plan_instance (create --dry-run) and delete_instance."""
    out = ["instance", verb, _word(args, "name", NAME_RE, required=True) or ""]
    if verb == "delete":
        return out
    kind = _word(args, "kind", KIND_RE)
    if kind:
        out += ["--kind", kind]
    if verb == "create":
        notebooks = _number(args, "notebooks", 1, 99, whole=True)
        if notebooks:
            out += ["--notebooks", notebooks]
        for key, flag in (("cloud", "--cloud"), ("gpu", "--gpu")):
            v = _word(args, key)
            if v:
                out += [flag, v]
        mode = args.get("mode")
        if mode is not None:
            if mode not in ("mig", "whole", "shared"):
                raise ToolError("'mode' must be mig, whole or shared")
            out += ["--mode", mode]
        app = args.get("app")
        if app is not None:
            if app not in ("none", "jupyter"):
                raise ToolError("'app' must be none or jupyter")
            out += ["--app", app]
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
_CREATE_PROPS = {
    "name": dict(_S, description="Instance name: lower-case letters, digits and dashes, up to 31 characters. Re-running with the same name resumes"),
    "kind": {"type": "string", "enum": ["vm", "container"], "description": "vm: one JupyterLab per GPU slice on a rented VM. container: the cloud's own JupyterLab on a pod. Default: the cloud decides"},
    "cloud": dict(_S, description="Cloud id from list_clouds, e.g. shadeform, lambda, runpod, or auto"),
    "gpu": dict(_S, description="Shape, e.g. H100 or H100x8 (the instance_type of an offer from list_offers)"),
    "notebooks": {"type": "integer", "minimum": 1, "maximum": 99, "description": "vm with app jupyter: how many JupyterLabs (default one per MIG slice)"},
    "mode": {"type": "string", "enum": ["mig", "whole", "shared"], "description": "vm with app jupyter only: how JupyterLab gets the GPU: mig (one JupyterLab per GPU slice), whole or shared"},
    "app": {"type": "string", "enum": ["none", "jupyter"], "description": "What to install. vm: none (default) = the GPU VM and an ssh login only; jupyter = JupyterLab (then mode and notebooks apply). container: always jupyter"},
    "ttl": dict(_S, description="Planned lifetime, e.g. 90m, 2h, 1d. Only some clouds delete the machine themselves at that point"),
    "params": {"type": "object", "description": "Other settings by name (list_instance_kinds with a kind shows them), e.g. vendor, region",
               "additionalProperties": {"type": ["string", "number", "boolean"]}},
}
_READ = {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True}

TOOLS: List[Dict[str, Any]] = [
    {"name": "list_instance_kinds", "annotations": dict(_READ, openWorldHint=False),
     "description": "The kinds of instance labagent can create (vm, container). Without `kind`: id, title, summary and clouds of each. With `kind`: its full entry, including every setting.",
     "inputSchema": _schema({"kind": dict(_S, description="vm or container, to see its settings")})},
    {"name": "list_clouds", "annotations": dict(_READ, openWorldHint=False),
     "description": "The GPU clouds this install knows, what each can do, and whether its API key is set (never the key itself).",
     "inputSchema": _schema({})},
    {"name": "list_offers", "annotations": dict(_READ, openWorldHint=True),
     "description": "GPU machines that can be rented right now, cheapest first, with the hourly price in US dollars and the create_instance settings for each. Read only: asks the clouds' price lists, rents nothing.",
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
    {"name": "list_instances", "annotations": dict(_READ, openWorldHint=False),
     "description": "The instances created from this computer and not yet deleted (from the local record; it does not ask the clouds).",
     "inputSchema": _schema({})},
    {"name": "show_instance", "annotations": dict(_READ, openWorldHint=False),
     "description": "One instance: its kind, cloud, address, URL, price and planned end (no passwords or tokens).",
     "inputSchema": _schema({"name": dict(_S, description="The instance name from list_instances")}, ["name"])},
    {"name": "plan_instance", "annotations": dict(_READ, openWorldHint=False),
     "description": "A dry run of create_instance: checks the kind, name and settings and lists the steps. Creates nothing and costs nothing. Also returns the exact command a person can run by hand.",
     "inputSchema": _schema(_CREATE_PROPS, ["name"])},
    {"name": "job_result", "annotations": dict(_READ, openWorldHint=False),
     "description": "The state of a create or delete started here: running, or finished with its result. A create takes 10 to 20 minutes: check again after a minute or two, do not start the same one twice.",
     "inputSchema": _schema({"job_id": dict(_S, description="The job_id that create_instance or delete_instance returned")}, ["job_id"])},
    {"name": "create_instance", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": True},
     "description": "Create a GPU instance. THIS RENTS A REAL MACHINE AND COSTS MONEY, and some clouds bill until delete_instance is run. Call plan_instance first, tell the person the hourly price and lifetime, and get their yes before calling this. Starts in the background and returns a job_id for job_result.",
     "inputSchema": _schema(_CREATE_PROPS, ["name"])},
    {"name": "delete_instance", "annotations": {"readOnlyHint": False, "destructiveHint": True, "idempotentHint": True, "openWorldHint": True},
     "description": "Delete an instance: the rented machine and everything on it. Cannot be undone. Get the person's yes first. `confirm_name` must repeat `name`. Starts in the background and returns a job_id for job_result.",
     "inputSchema": _schema({"name": dict(_S, description="The instance name from list_instances"),
                             "confirm_name": dict(_S, description="The same instance name again")}, ["name", "confirm_name"])},
]


class Server:
    def __init__(self, allow: Tuple[str, ...] = (), runner: Runner = run_cli, spawn: Optional[Callable[[List[str], Path], Any]] = None):
        self.allow = tuple(a for a in GATED if a in allow)
        self.runner = runner
        self.spawn = spawn or self._spawn
        self.jobs: Dict[str, Any] = {}             # job id -> the child process, for jobs started by this server

    # ---- protocol ----
    def tools(self) -> List[Dict[str, Any]]:
        return [t for t in TOOLS if t["name"] not in GATED_TOOL or GATED_TOOL[t["name"]] in self.allow]

    def instructions(self) -> str:
        on = [n for n, g in GATED_TOOL.items() if g in self.allow]
        gated = ("Enabled here: " + ", ".join(on) + ". Always ask the person before calling them, and say the price." if on
                 else "create_instance and delete_instance are switched off on this server: use plan_instance and give the person the command it returns.")
        return ("labagent rents GPU instances with JupyterLab on them. Use list_clouds and list_offers to find a machine, then plan_instance. "
                + gated + " Secrets (notebook tokens, passwords, keys) are never returned by these tools.")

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
            except Exception as e:                  # never let one bad call end the server; the class name only, like the step engine does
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

    def tool_list_instance_kinds(self, args: Dict[str, Any]) -> Any:
        want = _word(args, "kind", KIND_RE)
        kinds = self._json(["instance", "kinds", "--json"]).get("kinds", [])
        if want:
            hit = [k for k in kinds if k.get("id") == want]
            if not hit:
                raise ToolError(f"no instance kind '{want}'. Known: " + ", ".join(k.get("id", "") for k in kinds))
            return hit[0]
        return {"kinds": [{k: x.get(k) for k in ("id", "title", "summary", "platforms", "cost_tier")} for x in kinds]}

    def tool_list_clouds(self, args: Dict[str, Any]) -> Any:
        return self._json(["cloud", "list", "--json"])

    def tool_list_offers(self, args: Dict[str, Any]) -> Any:
        argv = ["offer", "list", "--json", "--limit", _number(args, "limit", 1, 50, whole=True) or "10"]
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
        return self._json(["ssh-key", "list", "--json", "--cloud", _word(args, "cloud", required=True) or ""])

    def tool_list_instances(self, args: Dict[str, Any]) -> Any:
        return self._json(["instance", "list", "--json"])

    def tool_show_instance(self, args: Dict[str, Any]) -> Any:
        return self._json(["instance", "show", _word(args, "name", NAME_RE, required=True) or "", "--json"])

    def tool_plan_instance(self, args: Dict[str, Any]) -> Any:
        argv = instance_argv("create", args)
        plan = self._json(argv + ["--dry-run", "--json"])
        return {"plan": plan, "command": shown(argv), "note": "Nothing was created. " + ("To run it, call create_instance after the person agrees." if "create" in self.allow
                else "This server cannot create instances: give the person the command to run themselves.")}

    def tool_create_instance(self, args: Dict[str, Any]) -> Any:
        return self._start("create", instance_argv("create", args))

    def tool_delete_instance(self, args: Dict[str, Any]) -> Any:
        if args.get("confirm_name") != args.get("name"):
            raise ToolError("confirm_name must repeat the instance name exactly")
        return self._start("delete", instance_argv("delete", {"name": args.get("name")}))

    def _spawn(self, argv: List[str], out: Path) -> Any:
        log = open(out.with_suffix(".log"), "w", encoding="utf-8")
        return subprocess.Popen(cli_command(argv + ["--output", str(out), "--color", "never"]), stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)

    def _start(self, verb: str, argv: List[str]) -> Any:
        d = jobs_dir()
        d.mkdir(parents=True, exist_ok=True)
        os.chmod(d, 0o700)
        job = uuid.uuid4().hex[:12]
        (d / f"{job}.meta.json").write_text(json.dumps({"verb": verb, "command": shown(argv), "started_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}), encoding="utf-8")
        self.jobs[job] = self.spawn(argv, d / f"{job}.json")
        return {"job_id": job, "state": "running", "command": shown(argv),
                "note": "Started in the background. Call job_result with this job_id in a minute or two; do not start it again."}

    def tool_job_result(self, args: Dict[str, Any]) -> Any:
        job = _word(args, "job_id", JOB_RE, required=True) or ""
        d = jobs_dir()
        meta_file, out, log = d / f"{job}.meta.json", d / f"{job}.json", d / f"{job}.log"
        if not meta_file.is_file():
            raise ToolError("no such job")
        meta = json.loads(meta_file.read_text(encoding="utf-8"))
        proc = self.jobs.get(job)
        code = proc.poll() if proc is not None else None
        if out.is_file() and (proc is None or code is not None):
            try:
                return dict(meta, job_id=job, state="finished", result=clean_envelope(json.loads(out.read_text(encoding="utf-8"))))
            except ValueError:
                pass                                # still being written, or not JSON: fall through
        if proc is not None and code is None:
            return dict(meta, job_id=job, state="running")
        if proc is None and not out.is_file():
            return dict(meta, job_id=job, state="unknown", note="This server did not start that job (it may have been restarted) and no result was written. Check with list_instances.")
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
                   help="Comma-separated tools to switch on beyond the read-only ones: create (rents machines, costs money), delete. Or LABAGENT_MCP_ALLOW")


def run(args) -> int:
    allow = tuple(a.strip() for a in (args.allow or "").split(",") if a.strip())
    bad = [a for a in allow if a not in GATED]
    if bad:
        renamed = {"launch": "create", "destroy": "delete"}
        hint = "; ".join(f"{b} is now {renamed[b]}" for b in bad if b in renamed)
        print(f"error: --allow takes {', '.join(GATED)}; not: {', '.join(bad)}" + (f" ({hint})" if hint else ""), file=sys.stderr)
        return 2
    if sys.stdin.isatty():
        print("labagent mcp speaks a protocol on stdin/stdout and is started by an AI client, not typed into. See docs/mcp.md.", file=sys.stderr)
    return serve(Server(allow=allow), sys.stdin, sys.stdout)
