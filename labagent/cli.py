"""labagent: rent GPU instances with JupyterLab on them, from several clouds. Every verb belongs to the resource it acts on.

    labagent instance create NAME --cloud shadeform --gpu H100 --ttl 2h                              (a GPU VM and its ssh command)
    labagent instance create NAME --cloud shadeform --gpu H100 --app jupyter --notebooks 7 --ttl 2h  (and 7 JupyterLabs)
    labagent instance list | show NAME | delete NAME | kinds
    labagent instance delete --all | --expired [--cloud CLOUD] [--cohort NAME] [--apply]       (a dry run without --apply)
    labagent offer list --gpu H100 --gpus 8
    labagent cloud list
    labagent ssh-key list --cloud lambda | add --cloud all --name labagent
    labagent mcp

stdout carries only the result (a table, or JSON with --json or when piped); progress and errors go to stderr.
"""
from __future__ import annotations

import argparse
import json
import sys
import textwrap
from pathlib import Path
from typing import Any, Dict, Optional

from . import __version__
from .envelope import Envelope

# Commands of earlier releases, and what replaced them. Running one says so instead of a bare "invalid choice".
REPLACED = {
    "launch": "labagent instance create NAME ...", "destroy": "labagent instance delete NAME", "status": "labagent instance list",
    "packs": "labagent instance kinds", "compute": "labagent offer list, labagent cloud list, labagent ssh-key list | add",
    "run": "labagent instance create --job FILE (or delete --job FILE)", "commands": "labagent --help",
    "rag": None, "dataset": None, "bootstrap-path": None, "ask": None,
}


def _emit(env: Envelope, output: str) -> None:
    text = json.dumps(env.to_dict(), indent=2)
    if output == "-":
        print(text)
    else:
        Path(output).write_text(text, encoding="utf-8")
        Path(output).chmod(0o600)


def _kind_params(kind, given: Dict[str, Any]) -> Dict[str, Any]:
    """The command's user-level settings (gpu, ttl, notebooks) as the kind's own settings: gpu is instance_type, ttl is hours (rounded up),
    notebooks is labs. A kind without the target setting refuses the flag by name rather than ignoring a flag that costs money."""
    from . import instances
    known = {p.name for p in kind.params}
    out = dict(given)
    for flag, target in (("gpu", "instance_type"), ("ttl", "hours"), ("notebooks", "labs")):
        if flag in out and flag not in known:
            value = out.pop(flag)
            if target not in known:
                raise ValueError(f"a {kind.id} instance has no {flag} setting")
            out[target] = -(-instances.parse_ttl(value) // 60) if flag == "ttl" else value
    return out


def _flags(args) -> Dict[str, Any]:
    """--param key=value pairs, then the first-class flags, which win."""
    given: Dict[str, Any] = {}
    for kv in args.param:
        if "=" not in kv:
            raise ValueError(f"--param {kv!r} must be KEY=VALUE")
        k, v = kv.split("=", 1)
        given[k] = v
    for k in ("cloud", "gpu", "ttl", "mode", "notebooks"):
        v = getattr(args, k, None)
        if v not in (None, ""):
            given[k] = str(v)
    if getattr(args, "app", None):
        given["app"] = args.app
    if getattr(args, "app", None) == "none":
        for k in ("mode", "notebooks"):
            if k in given:
                raise ValueError(f"--{k} is about JupyterLab, so it needs --app jupyter")
    return given


def _stored(name: str):
    """(kind, saved params) for an instance created from this machine: from instances.json, else from a state file. (None, {}) when unknown."""
    from . import instances, kinds
    from .engine import state_path
    entry = instances.get(name)
    if entry and instances.kind_of(entry):
        return kinds.get(instances.kind_of(entry)), dict(entry.get("params") or {})
    for k in kinds.all_kinds().values():
        if state_path(k.store, name).exists():
            return k, {}
    return None, {}


def _delete_target(name: str, given: Dict[str, Any], kind_id: Optional[str] = None):
    """(kind, settings) for deleting `name`: what create saved, with anything given now on top. Raises ValueError for an unknown instance."""
    from . import kinds
    kind, saved = _stored(name)
    if kind_id:
        kind = kinds.get(kind_id)
    if kind is None:
        raise ValueError(f"no instance named {name!r} was created from this machine. If it was made elsewhere, say what it is: "
                         f"labagent instance delete {name} --kind vm --cloud CLOUD")
    if "instance_type" in given or "gpu" in given:
        saved.pop("gpu", None)
    if "hours" in given or "ttl" in given:
        saved.pop("ttl", None)
    return kind, {**saved, **given}


def _stored_for_create(name: str):
    """_stored, but a record that cannot be read never stops a create: the state file alone still says what was built."""
    from . import instances, kinds
    from .engine import state_path
    try:
        return _stored(name)
    except instances.InstanceError:
        for k in kinds.all_kinds().values():
            if state_path(k.store, name).exists():
                return k, {}
        return None, {}


# The settings that decide what machine an instance is. A rerun of create may resume it, never turn it into another one.
IDENTITY = ("cloud", "gpu", "instance_type", "vendor", "region", "location", "os", "app", "mode", "notebooks", "labs", "ttl", "hours")


def _same_machine(kind, old_kind, name: str, saved: Dict[str, Any], now: Dict[str, Any]) -> None:
    """Refuse a rerun of `create NAME` whose settings differ from the machine NAME already is. Before anything was rented, any change is
    fine (the create starts over). Raises ValueError naming what differs and how to get the new machine."""
    from . import instances
    from .engine import load_state
    built_kind = old_kind or kind
    st = load_state(built_kind.store, name)
    if not st.get("host_id"):
        return                                              # nothing rented yet: the new settings simply apply
    if old_kind and old_kind.id != kind.id:
        raise ValueError(f"instance {name} already exists as a {old_kind.id} instance, not {kind.id}. "
                         f"To replace it, delete it first: labagent instance delete {name}, or use another name")

    def same(k: str, a: Any, b: Any) -> bool:
        if k == "ttl":
            try:
                return instances.parse_ttl(a) == instances.parse_ttl(b)
            except instances.InstanceError:
                return False
        return str(a).strip().lower() == str(b).strip().lower()

    changed = {k: (saved[k], now[k]) for k in IDENTITY if k in now and k in saved and not same(k, saved[k], now[k])}
    defaults = {p.name: p.default for p in kind.params}
    if "app" in defaults:                                   # what the machine has on it, from its state: JupyterLab once labs were started
        built_app = "jupyter" if st.get("labs") else st.get("app")
        want_app = now.get("app", saved.get("app", defaults["app"]))
        if built_app and str(want_app) != str(built_app):
            changed["app"] = (built_app, want_app)
        if built_app == "jupyter" and st.get("mode") and "mode" in defaults:
            want_mode = now.get("mode", saved.get("mode", st["mode"]))
            if str(want_mode) != str(st["mode"]):
                changed["mode"] = (st["mode"], want_mode)
    if changed:
        what = ", ".join(f"{k}={old} (this run: {new})" for k, (old, new) in changed.items())
        raise ValueError(f"instance {name} already exists with {what}. A rerun resumes the same machine and cannot change it. "
                         f"To get the new one, delete it first: labagent instance delete {name}, or use another name")


def _instance_run(args) -> int:
    """create and delete: one instance, by name, through the step engine."""
    from . import instances, kinds, spec as spec_mod
    from .engine import state_path, run_steps
    action = args.verb
    try:
        if action == "create":
            spec = spec_mod.load(args.file) if args.file else {"kind": None, "name": None, "cohort": None, "params": {}}
            now = {**spec["params"], **_flags(args)}
            if args.kind and spec["kind"] and args.kind != spec["kind"]:
                raise ValueError(f"{args.file} is for a {spec['kind']} instance, not {args.kind}")
            name = args.name or spec["name"]
            old_kind, saved = _stored_for_create(name) if name else (None, {})
            kind_id = args.kind or spec["kind"] or (old_kind.id if old_kind and "cloud" not in now else None)
            kind = kinds.get(kind_id) if kind_id else kinds.for_cloud(now.get("cloud") or saved.get("cloud"))
            if not name:
                name = kind.default_name
                old_kind, saved = _stored_for_create(name)
            _same_machine(kind, old_kind, name, saved, now)
            given = {**saved, **now}                           # a rerun keeps what the first create set (ttl, app, vendor ...)
            cohort = spec_mod.cohort_name(args.cohort, "--cohort") or spec["cohort"]
        else:
            name = args.name
            kind, given = _delete_target(name, _flags(args), args.kind)
            cohort = None
        ttl_minutes = instances.parse_ttl(given["ttl"]) if "ttl" in given else None
        params = _kind_params(kind, given)
    except (spec_mod.SpecError, instances.InstanceError, KeyError, ValueError) as e:
        print(f"error: {e.args[0] if e.args else e}", file=sys.stderr)
        return 2
    from .console import Console
    console = Console(color=args.color, verbose=args.verbose)          # progress goes to stderr; styled only for a person at a terminal
    pretty = console.color
    if pretty:
        console.banner(f"{kind.id} instance", action, name, args.dry_run)
    try:
        env = run_steps(kind, action, name, params, dry_run=args.dry_run, log=console.log if pretty else None, ui=console if pretty else None)
    finally:
        console.close()
    if not args.dry_run:
        try:
            if action == "create" and (env.status == "ok" or state_path(kind.store, name).exists()):
                instances.record(name, kind.id, kind.store, given, ttl_minutes, cohort=cohort)
            elif action == "delete" and env.status == "ok":
                instances.forget(name)
        except (OSError, instances.InstanceError) as e:
            print(f"warning: could not update {instances.path()}: {e}", file=sys.stderr)
    output = args.output
    if output is None and (args.json or not (pretty and sys.stdout.isatty())):
        output = "-"                    # a pipe, a file or --json gets the result document
    if output is not None:
        _emit(env, output)
    if pretty:
        _finish(console, env, kind.id, action, name, args.dry_run, shown_json=output is not None)
    return env.exit_code


def _instance_job(args) -> int:
    """create --job / delete --job: the console's entry point. The result document always goes to --output (default stdout)."""
    from .jobs import run_job
    from .spec import SpecError, load_document
    try:
        job = load_document(args.job, "a job file")
        env = run_job(args.verb, job)
    except SpecError as e:
        env = Envelope(command=args.verb).fail(str(e))
    except Exception as e:  # never a traceback with data in it: the class and a short message
        env = Envelope(command=args.verb).fail(f"{type(e).__name__}: {str(e)[:200]}")
    _emit(env, args.output or "-")
    return env.exit_code


class _BulkLock:
    """One `delete --all | --expired` at a time on this machine (two scheduled runs must not race on the same instances). No-op where fcntl is missing."""

    def __init__(self, path: Path):
        self.path, self.fh = path, None

    def __enter__(self):
        try:
            import fcntl
        except ImportError:                                 # Windows: no lock
            return self
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.fh = open(self.path, "w", encoding="utf-8")
        try:
            fcntl.flock(self.fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.fh.close()
            self.fh = None
            raise RuntimeError(f"another labagent bulk delete is running (lock: {self.path}). Wait for it to finish")
        return self

    def __exit__(self, *exc):
        if self.fh:
            self.fh.close()                                 # closing the file releases the lock


def _instance_delete_many(args) -> int:
    """delete --all | --expired: every matching instance in instances.json, each through the same delete as `delete NAME`.
    A dry run (a list, nothing deleted) unless --apply; --apply asks first on a terminal and needs --yes without one. A failure does not stop the rest."""
    from . import instances
    from .engine import run_steps
    if args.name:
        print("error: give an instance name or --all / --expired, not both", file=sys.stderr)
        return 2
    if args.param or args.kind:
        print("error: --param and --kind are for one instance (delete NAME), not --all / --expired", file=sys.stderr)
        return 2
    try:
        grace = instances.parse_ttl(args.grace) if args.expired else 0
        chosen = instances.select(instances.rows(defaults=_defaults()), expired=args.expired, cloud=args.cloud, cohort=args.cohort,
                                  grace_minutes=grace)
    except instances.InstanceError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    names = [r["name"] for r in chosen]
    doc: Dict[str, Any] = {"apply": bool(args.apply and not args.dry_run), "selected": names, "deleted": [], "failed": []}
    as_doc = args.json or args.output is not None or not sys.stdout.isatty()

    def done(code: int) -> int:
        if as_doc:
            _write(doc, args.output)
        return code

    narrowed = "".join(f" {k}={v}" for k, v in (("cloud", args.cloud), ("cohort", args.cohort)) if v)
    what = ("expired instances (TTL over by at least " + args.grace + ")" if args.expired else "instances") + narrowed
    if not chosen:
        print(f"No {what} recorded on this machine. Nothing to delete.", file=sys.stderr)
        return done(0)
    print(f"{len(names)} {what}:", file=sys.stderr)
    print(instances.table(chosen), file=sys.stderr)
    if not args.apply or args.dry_run:
        print(f"\nDry run: nothing was deleted. Delete these {len(names)}: run the same command with --apply", file=sys.stderr)
        return done(0)
    if not args.yes:
        if not sys.stdin.isatty():
            print("error: --apply with no terminal to ask on needs --yes as well", file=sys.stderr)
            return done(2)
        answer = input(f"\nDelete {len(names)} instance(s) and everything on them? This cannot be undone. Type yes: ")
        if answer.strip().lower() != "yes":
            print("Nothing was deleted.", file=sys.stderr)
            return done(1)
    log = (lambda m: print(f"  {m}", file=sys.stderr)) if args.verbose else None
    try:
        with _BulkLock(instances.path().parent / "bulk-delete.lock"):
            for name in names:
                try:
                    kind, given = _delete_target(name, {})
                    params = _kind_params(kind, given)
                    print(f"deleting {name} ({kind.id}) ...", file=sys.stderr)
                    env = run_steps(kind, "delete", name, params, log=log)
                except Exception as e:  # one instance must not stop the rest; the class and a short message, never a traceback
                    doc["failed"].append({"name": name, "error": f"{type(e).__name__}: {str(e)[:200]}"})
                    print(f"  failed: {doc['failed'][-1]['error']}", file=sys.stderr)
                    continue
                if env.status == "ok":
                    doc["deleted"].append(name)
                    try:
                        instances.forget(name)
                    except (OSError, instances.InstanceError) as e:
                        print(f"  warning: could not update {instances.path()}: {e}", file=sys.stderr)
                    print("  deleted", file=sys.stderr)
                else:
                    doc["failed"].append({"name": name, "error": env.error or "failed"})
                    print(f"  failed: {doc['failed'][-1]['error']}", file=sys.stderr)
    except RuntimeError as e:
        print(f"error: {e}", file=sys.stderr)
        return done(2)
    print(f"\n{len(doc['deleted'])} deleted, {len(doc['failed'])} failed." +
          (" Run the same command again to retry the failed ones." if doc["failed"] else ""), file=sys.stderr)
    return done(1 if doc["failed"] else 0)


def _defaults() -> Dict[str, Dict[str, Any]]:
    from . import kinds
    out = {}
    for kid, k in kinds.all_kinds().items():
        d = {p.name: p.default for p in k.params}
        out[kid] = {"cloud": d.get("cloud"), "gpu": d.get("instance_type")}
    return out


def _write(doc: Any, output: Optional[str]) -> None:
    text = json.dumps(doc, indent=2)
    if output in (None, "-"):
        print(text)
    else:
        Path(output).write_text(text, encoding="utf-8")
        Path(output).chmod(0o600)


def _instance_list(args) -> int:
    from . import instances
    try:
        items = instances.rows(defaults=_defaults())
    except instances.InstanceError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    if args.json or args.output:
        _write({"instances": items}, args.output)
    else:
        print(instances.table(items))
    return 0


def _instance_show(args) -> int:
    """What one instance is: the local record and the non-secret facts its state holds (address, URL, cloud, price, end time)."""
    from . import instances
    from .engine import load_state
    try:
        kind, _ = _stored(args.name)
        entry = instances.get(args.name)
    except instances.InstanceError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    if kind is None:
        print(f"error: no instance named {args.name!r} was created from this machine. See them: labagent instance list", file=sys.stderr)
        return 2
    row = next((r for r in instances.rows(defaults=_defaults()) if r["name"] == args.name), None) if entry else None
    facts = kind.outputs(load_state(kind.store, args.name))
    doc = {"name": args.name, "kind": kind.id, **({k: v for k, v in row.items() if k not in ("name", "kind")} if row else {}), "outputs": facts}
    if args.json:
        _write(doc, None)
        return 0
    lines = [f"{'name':16} {args.name}", f"{'kind':16} {kind.id}"]
    lines += [f"{k:16} {v}" for k, v in (row or {}).items() if k not in ("name", "kind") and v not in (None, "")]
    lines += [f"{k:16} {v}" for k, v in facts.items() if v not in (None, "", [], {})]
    print("\n".join(lines))
    return 0


def _instance_kinds(args) -> int:
    from . import kinds
    found = sorted(kinds.all_kinds().items())
    if args.json:
        _write({"kinds": [k.describe() for _, k in found]}, None)
        return 0
    for kid, k in found:
        print(f"{kid:10} {k.summary}  (clouds: {', '.join(k.platforms)})")
    return 0


def _finish(console, env, kind_id: str, action: str, name: str, dry_run: bool, shown_json: bool) -> None:
    """The closing lines of a styled run: what to do next, and how to get the result document."""
    s = console.s
    if env.status != "ok":
        failed = next((i for i in env.items if i.get("state") == "failed"), {})
        text = (env.error or "failed")
        head = f"step {failed['step']} failed" if failed.get("step") else f"{action} stopped before any step ran"
        lines = [s(head, "red", "bold")] + [s(t, "red") for t in textwrap.wrap(text, max(console.width - 6, 30))]
        lines += ["", s("Run the same command again to resume where it stopped, or remove what was created:", "gray"),
                  s(f"labagent instance delete {name}", "cyan")]
        console.card("Failed", lines, "red")
    elif dry_run:
        console.line()
        console.line(" " + s("Nothing was created. Run it for real: leave out --dry-run.", "gray"))
    elif action == "delete":
        console.line()
        console.line(" " + s(console.sym["ok"], "green", "bold") + " " + s(f"{kind_id} instance {name} deleted", "bold"))
    if not shown_json:
        console.line(" " + s("The result as JSON: add --json, or --output FILE.", "gray"))


def _add_run_flags(p, verb: str) -> None:
    p.add_argument("--param", action="append", default=[], metavar="KEY=VALUE",
                   help="Any other setting of the kind, repeatable (see: labagent instance kinds --json)")
    p.add_argument("--dry-run", action="store_true", help="Show the steps without running them")
    p.add_argument("--job", metavar="FILE", help=f"Read the instance from a job document (JSON or YAML) and {verb} it: the entry point for a console")
    p.add_argument("--output", default=None, help="Result document path, or - for stdout (default: stdout, unless it is a terminal)")
    p.add_argument("--json", action="store_true", help="Print the result document even on a terminal (the default when stdout is a pipe or a file)")
    p.add_argument("--color", choices=("auto", "always", "never"), default="auto", help="Colour and live progress: auto = only on a terminal, never with NO_COLOR set")
    p.add_argument("-v", "--verbose", action="store_true", help="Show every detail line while the steps run. Quiet by default on a terminal")


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="labagent", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--version", action="version", version=__version__)
    sub = p.add_subparsers(dest="noun", required=True, metavar="{instance,offer,cloud,ssh-key,mcp}")

    inst = sub.add_parser("instance", help="GPU instances: create, list, show, delete")
    iv = inst.add_subparsers(dest="verb", required=True, metavar="{create,list,show,delete,kinds}")
    c = iv.add_parser("create", help="Rent a GPU machine with an ssh login; --app jupyter also starts JupyterLab (idempotent: run it again to resume)")
    c.add_argument("name", nargs="?", help="Instance name: lower-case letters, digits and dashes. Default: the kind's default (gpu)")
    c.add_argument("-f", "--file", metavar="FILE", help="YAML instance file with kind, name, cohort and params. Flags win over it")
    c.add_argument("--kind", help="vm (one JupyterLab per GPU slice, on a VM) or container (the cloud's own JupyterLab). Default: the cloud decides")
    c.add_argument("--cloud", metavar="CLOUD", help="shadeform, lambda, nebius, jarvislabs, aws, azure, gcp (vm); runpod, nebius-devlab (container); auto = cheapest with a key (never aws, azure or gcp)")
    c.add_argument("--gpu", metavar="SHAPE", help="GPU shape, e.g. H100 or H100x8 (see: labagent offer list)")
    c.add_argument("--notebooks", type=int, metavar="N", help="How many JupyterLabs (vm: default one per MIG slice)")
    c.add_argument("--mode", choices=("mig", "whole", "shared"), help="vm only: how JupyterLab gets the GPU. mig = one JupyterLab per MIG slice (default); whole = one on the whole VM; "
                                                                      "shared = several share a GPU with no isolation")
    c.add_argument("--app", choices=("none", "jupyter"), help="What to install. vm: none (default) = the GPU VM and an ssh login only; jupyter = JupyterLab "
                                                         "(then --mode and --notebooks apply). container: always the cloud's own jupyter")
    c.add_argument("--ttl", metavar="DURATION", help="Planned lifetime, e.g. 90m, 2h, 1d. Only shadeform deletes the machine itself at that time: "
                                                     "elsewhere it is a planned end and you must run delete")
    c.add_argument("--cohort", metavar="NAME", help="The group this machine is for. Only recorded (instance list --json), for a console")
    _add_run_flags(c, "create")
    d = iv.add_parser("delete", help="Delete an instance and everything on it. Cannot be undone")
    d.add_argument("name", nargs="?", help="The instance name (see: labagent instance list)")
    d.add_argument("--kind", help="Only for an instance not created from this machine: vm or container")
    d.add_argument("--cloud", metavar="CLOUD", help="With NAME: only for an instance not created from this machine, where it runs. "
                                                    "With --all or --expired: only the instances on this cloud")
    many = d.add_mutually_exclusive_group()
    many.add_argument("--all", action="store_true", help="Every instance created from this machine (see: labagent instance list). A dry run unless --apply")
    many.add_argument("--expired", action="store_true", help="Every instance created from this machine whose --ttl has run out (on any cloud). A dry run unless --apply")
    d.add_argument("--cohort", metavar="NAME", help="With --all or --expired: only the instances created with this --cohort")
    d.add_argument("--grace", metavar="DURATION", default="10m", help="With --expired: how long past its TTL an instance must be (default 10m)")
    d.add_argument("--apply", action="store_true", help="With --all or --expired: really delete them (asks first on a terminal)")
    d.add_argument("--yes", action="store_true", help="With --apply: do not ask. Needed when there is no terminal, e.g. from cron")
    _add_run_flags(d, "delete")
    ls = iv.add_parser("list", help="The instances created from this machine and not yet deleted (from ~/.labagent/instances.json)")
    ls.add_argument("--json", action="store_true", help="JSON instead of the table")
    ls.add_argument("--output", metavar="FILE", help="Write the JSON to FILE")
    sh = iv.add_parser("show", help="One instance: where it runs, its address and URL, its price and end time (no passwords)")
    sh.add_argument("name")
    sh.add_argument("--json", action="store_true", help="JSON instead of text")
    k = iv.add_parser("kinds", help="The kinds of instance, the clouds each runs on, and their settings (--json)")
    k.add_argument("--json", action="store_true", help="The full description, with every setting: what a console reads")

    from .compute import cli as compute_cli
    compute_cli.add_parsers(sub)
    from . import mcp_server
    mcp_server.add_parser(sub)
    return p


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    if argv and argv[0] in REPLACED:
        new = REPLACED[argv[0]]
        print(f"error: `labagent {argv[0]}` was removed. " + (f"Use: {new}" if new else "labagent now manages GPU instances only: see labagent --help"),
              file=sys.stderr)
        return 2
    args = parser().parse_args(argv)
    if args.noun == "mcp":
        from . import mcp_server
        return mcp_server.run(args)
    if args.noun in ("offer", "cloud", "ssh-key"):
        from .compute import cli as compute_cli
        return compute_cli.run(args)
    if args.verb == "list":
        return _instance_list(args)
    if args.verb == "show":
        return _instance_show(args)
    if args.verb == "kinds":
        return _instance_kinds(args)
    if args.verb == "delete" and not args.job:
        if args.all or args.expired:
            return _instance_delete_many(args)
        unused = [f"--{k}" for k in ("cohort", "apply", "yes") if getattr(args, k)]
        if unused:
            print(f"error: {', '.join(unused)} only work with --all or --expired", file=sys.stderr)
            return 2
    if args.job:
        if args.name or getattr(args, "file", None):
            print("error: --job carries the whole instance: give no name or -f with it", file=sys.stderr)
            return 2
        return _instance_job(args)
    if args.verb == "delete" and not args.name:
        print("error: which instance? labagent instance delete NAME, or --all / --expired (see: labagent instance list)", file=sys.stderr)
        return 2
    return _instance_run(args)


if __name__ == "__main__":
    sys.exit(main())
