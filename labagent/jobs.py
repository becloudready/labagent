"""Job documents: how a console asks for an instance without building a command line.

    labagent instance create --job job.json --output result.json
    labagent instance delete --job job.json --output result.json

    {"run_id": "...", "kind": "vm", "name": "lab-1a2b3c", "params": {"cloud": "shadeform", "instance_type": "H100", ...},
     "mode": "dry-run" (optional), "secrets_pubkey_pem": "-----BEGIN PUBLIC KEY-----..." (optional), "meta": {...} (ignored here)}

`kind` may be left out: the cloud in `params` decides (runpod rents containers, the rest VMs). The result is the same Envelope the command
line prints. A job may not set the settings that choose what runs on the machine or which local file is read (`JOB_PARAM_DENY`).
"""
from __future__ import annotations

import re
from typing import Any, Dict

from .envelope import Envelope

JOB_PARAM_DENY = {"image", "profile", "ssh_key_file", "keep_on_failure"}
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,30}$")


def run_job(action: str, job: Dict[str, Any]) -> Envelope:
    """action is create or delete: the verb the job was given to. Needs no cloud login of its own beyond the kind's."""
    from . import kinds
    from .engine import run_steps
    run_id = job.get("run_id")
    env = Envelope(command=action, run_id=run_id)
    name, params = str(job.get("name") or ""), job.get("params") or {}
    if not NAME_RE.match(name):
        return env.fail("name must be lowercase letters, digits and hyphens (1 to 31 characters)")
    if not isinstance(params, dict) or JOB_PARAM_DENY & set(params):
        return env.fail("params must be an object and may not set: " + ", ".join(sorted(JOB_PARAM_DENY)))
    if "pack" in job or "command" in job:
        return env.fail("this job is in the old format (pack, command): give kind instead of pack, and run it with "
                        "`labagent instance create --job` or `labagent instance delete --job`")
    try:
        kind = kinds.get(str(job["kind"])) if job.get("kind") else kinds.for_cloud(params.get("cloud"))
    except (KeyError, ValueError) as e:
        return env.fail(str(e.args[0] if e.args else e)[:200])
    out = run_steps(kind, action, name, params, dry_run=job.get("mode") == "dry-run", pubkey_pem=job.get("secrets_pubkey_pem"))
    out.run_id = run_id
    return out
