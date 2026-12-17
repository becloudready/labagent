"""The step engine behind `labagent instance create` and `delete`: an instance kind declares ordered steps, the runner executes them
idempotently and returns an Envelope.

Rules that keep it safe to re-run:
- Every step may declare `check`: a cheap read-only test that says "already done", so re-running resumes.
- Steps return plain, non-secret outputs. Tokens and passwords live only in memory, never in state or the envelope.
- State is a small 0600 JSON file per instance, used by `delete` and `show`. It lives under ~/.labagent/packs/<store>/<name>.json:
  that folder name is the on-disk layout of earlier releases, kept so that machines launched with them can still be found and deleted.
"""
from __future__ import annotations

import json
import os
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from .envelope import Envelope


class StepError(Exception):
    """A step failed in a way the person can act on. The message is shown as-is: keep it free of secrets."""


@dataclass
class Param:
    name: str
    default: Any = None
    help: str = ""
    required: bool = False


@dataclass
class Context:
    store: str                 # the kind's folder under ~/.labagent/packs (see Kind.store)
    name: str
    params: Dict[str, Any]
    state: Dict[str, Any] = field(default_factory=dict)      # persisted, non-secret
    mem: Dict[str, Any] = field(default_factory=dict)        # in-memory only (tokens, connections)
    services: Dict[str, Any] = field(default_factory=dict)   # injected: dbx, pg_connect, ... (tests swap these)
    log: Callable[[str], None] = lambda m: print(m, file=sys.stderr)
    ui: Any = None            # a labagent.console.Console when a person is watching a terminal, else None: print plain text


@dataclass
class Step:
    id: str
    title: str
    run: Callable[[Context], Optional[Dict[str, Any]]]
    check: Optional[Callable[[Context], bool]] = None


class Kind:
    """A kind of instance: what `labagent instance create --kind ID` builds. `store` names its state folder and its tag in the cloud, and never
    changes: an instance launched by an earlier release is found by it."""
    id: str = ""
    store: str = ""
    title: str = ""
    summary: str = ""
    default_name: str = ""       # instance name used when none is given
    platforms: tuple = ()        # the clouds it runs on, first is the default
    cost_tier: str = ""          # free | low | metered. A hint for dashboards, not a price
    params: List[Param] = []

    def deploy_steps(self, ctx: Context) -> List[Step]:
        raise NotImplementedError

    def destroy_steps(self, ctx: Context) -> List[Step]:
        raise NotImplementedError

    def on_failure(self, ctx: "Context", failed_step: str) -> Optional[Dict[str, Any]]:
        """Called once when a create stops at a failed step, before the result is returned. A kind that rents something billable overrides this
        to release it. Return a short non-secret note ({"action": "deleted" | "kept" | "nothing" | "failed", ...}) or None. Never raise."""
        return None

    def describe(self) -> Dict[str, Any]:
        """Machine-readable description for `labagent instance kinds --json`. No secrets: defaults are literals from the code."""
        return {"id": self.id, "store": self.store, "title": self.title, "summary": self.summary, "default_name": self.default_name,
                "platforms": list(self.platforms), "cost_tier": self.cost_tier,
                "params": [{"name": q.name, "default": q.default, "help": q.help, "required": q.required} for q in self.params]}

    def outputs(self, state: Dict[str, Any]) -> Dict[str, Any]:
        """Non-secret facts from state that go in the envelope (URLs, ids). Override when state has nested or mixed content."""
        return {k: v for k, v in state.items() if k in getattr(self, "output_keys", ())}

    def services(self, profile: Optional[str]) -> Dict[str, Any]:
        """Real service objects for this kind. Tests bypass this by passing their own services."""
        return {}

    def resolve(self, given: Dict[str, Any]) -> Dict[str, Any]:
        known = {p.name for p in self.params}
        unknown = set(given) - known
        if unknown:
            raise StepError(f"unknown setting(s) for a {self.id} instance: {', '.join(sorted(unknown))}")
        out = {p.name: given.get(p.name, p.default) for p in self.params}
        missing = [p.name for p in self.params if p.required and out[p.name] in (None, "")]
        if missing:
            raise StepError(f"missing required setting(s): {', '.join(missing)}")
        return out


def state_dir() -> Path:
    return Path(os.environ.get("LABAGENT_HOME") or Path.home() / ".labagent") / "packs"


def state_path(store: str, name: str) -> Path:
    return state_dir() / store / f"{name}.json"


def load_state(store: str, name: str) -> Dict[str, Any]:
    p = state_path(store, name)
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}


def save_state(store: str, name: str, state: Dict[str, Any]) -> None:
    p = state_path(store, name)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(state, indent=2, sort_keys=True), encoding="utf-8")
    p.chmod(0o600)


def _seal_passwords(env: Envelope, ctx: Context, pubkey_pem: Optional[str]) -> None:
    """Kinds that mint per-user credentials leave {user: secret} in ctx.mem['passwords']. With a public key they leave only as ciphertext."""
    secrets_in = ctx.mem.get("passwords") or {}
    if not pubkey_pem or not secrets_in:
        return
    from .secrets_box import encrypt, load_public_key
    key = load_public_key(pubkey_pem)
    env.secrets = [{"user": user, "kind": "ide_password", "ciphertext": encrypt(key, pw)} for user, pw in sorted(secrets_in.items())
                   if not str(pw).startswith("(")]


def _clean_up_after_failure(kind: Kind, ctx: Context, env: Envelope, step_id: str) -> None:
    """A create that did not finish must not leave something billable running. The kind decides what to release (`on_failure`)."""
    try:
        note = kind.on_failure(ctx, step_id)
    except KeyboardInterrupt:
        note = {"action": "failed", "detail": "interrupted while cleaning up: check the cloud console for a VM still running"}
    except Exception as e:  # the cleanup must never hide the real error
        note = {"action": "failed", "detail": f"cleanup raised {type(e).__name__}: check the cloud console for a VM still running"}
    if note and note.get("action") in ("deleted", "nothing"):
        state_path(kind.store, ctx.name).unlink(missing_ok=True)    # nothing is running any more: a rerun starts clean
    try:
        outs = kind.outputs(ctx.state)
    except Exception:  # noqa: BLE001 (outputs are a convenience on failure)
        outs = {}
    if note:
        env.summary["cleanup"] = note
    if outs:
        env.summary["outputs"] = outs


def run_steps(kind: Kind, action: str, name: str, given: Dict[str, Any], services: Optional[Dict[str, Any]] = None,
             dry_run: bool = False, log: Optional[Callable[[str], None]] = None, pubkey_pem: Optional[str] = None,
             ui: Any = None) -> Envelope:
    env = Envelope(command=f"{action}:{kind.id}", mode="dry-run" if dry_run else "apply", cohort=name)      # action: create | delete
    if action not in ("create", "delete"):          # never fall through to the delete steps on a word that is not "create"
        return env.fail(f"unknown action {action!r}: create or delete")
    try:
        params = kind.resolve(given)
    except StepError as e:
        return env.fail(str(e))
    ctx = Context(kind.store, name, params, state=load_state(kind.store, name),
                      services=services if services is not None else kind.services(params.get("profile")))
    if log:
        ctx.log = log
    ctx.ui = ui
    steps = kind.deploy_steps(ctx) if action == "create" else kind.destroy_steps(ctx)
    for n, step in enumerate(steps, 1):
        item = {"step": step.id, "title": step.title, "state": "planned"}
        env.items.append(item)
        if dry_run:
            if ui:
                ui.step_planned(n, len(steps), step.id, step.title)
            continue
        started = time.monotonic()
        try:
            if step.check and step.check(ctx):
                item["state"] = "skipped"
                if ui:
                    ui.step_skipped(n, len(steps), step.id, step.title)
                continue
            if ui:
                ui.step_start(n, len(steps), step.id, step.title)
            else:
                ctx.log(f"[{step.id}] {step.title}")
            out = step.run(ctx) or {}
            ctx.state.update(out)
            save_state(kind.store, name, ctx.state)
            item["state"] = "done"
            if ui:
                ui.step_done(time.monotonic() - started)
        except StepError as e:
            item.update(state="failed", error=str(e)[:600])
            if ui:
                ui.step_failed(time.monotonic() - started)
            break
        except Exception as e:  # unexpected: class name only, never the message (could carry a token)
            item.update(state="failed", error=type(e).__name__)
            if ui:
                ui.step_failed(time.monotonic() - started)
            break
        except KeyboardInterrupt:                    # Ctrl-C, or a CI cancel: still release what was rented below
            item.update(state="failed", error="interrupted")
            if ui:
                ui.step_failed(time.monotonic() - started)
            break
    if dry_run:
        env.summary = {"steps": len(env.items)}
        return env
    env.summary = {s: sum(1 for i in env.items if i["state"] == s) for s in ("done", "skipped", "failed")}
    _seal_passwords(env, ctx, pubkey_pem)     # also on failure: a half-built lab must not lose the passwords it already handed out
    failed = [i for i in env.items if i["state"] == "failed"]
    if failed:
        if action == "create":
            _clean_up_after_failure(kind, ctx, env, failed[0]["step"])
        env.fail(f"step '{failed[0]['step']}' failed: {failed[0].get('error', '')}")
    else:
        env.summary["outputs"] = kind.outputs(ctx.state)
        if action == "delete":
            state_path(kind.store, name).unlink(missing_ok=True)
    return env
