"""The step engine every instance kind runs on, and the kind catalog the console seeds itself from. Each kind has its own test file."""
import json

import pytest

from labagent.cli import main
from labagent import engine as base, kinds as registry
from labagent.engine import Kind, Param, Step, run_steps


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    return tmp_path


class Hello(Kind):
    id, store, title, summary = "hello", "hello-store", "Hello", "demo"
    params = [Param("who", "world")]

    def deploy_steps(self, ctx):
        return [Step("greet", "say hi", lambda c: {"greeting": f"hi {c.params['who']}"})]


def test_adding_a_kind_needs_no_engine_change_and_state_goes_under_its_store(home):
    env = run_steps(Hello(), "create", "x", {"who": "lab"}, services={})
    assert env.status == "ok" and env.command == "create:hello"
    assert base.load_state("hello-store", "x")["greeting"] == "hi lab" and (home / "packs" / "hello-store" / "x.json").exists()


def test_unknown_param_is_rejected(home):
    env = run_steps(Hello(), "create", "demo", {"nope": 1}, services={})
    assert env.status == "failed" and "unknown setting(s) for a hello instance: nope" in env.error


def test_dry_run_touches_nothing(home):
    ran = []

    class Probe(Kind):
        id = store = "probe"

        def deploy_steps(self, ctx):
            return [Step("a", "first", lambda c: ran.append("a")), Step("b", "second", lambda c: ran.append("b"))]

    env = run_steps(Probe(), "create", "demo", {}, services={}, dry_run=True)
    assert env.mode == "dry-run" and len(env.items) == 2 and ran == [] and not (home / "packs").exists()


def test_steps_with_a_check_are_skipped_on_the_second_run(home):
    ran = []

    class Once(Kind):
        id = store = "once"

        def deploy_steps(self, ctx):
            return [Step("make", "make it", lambda c: ran.append(1) or {"made": True}, check=lambda c: bool(c.state.get("made")))]

    run_steps(Once(), "create", "x", {}, services={})
    again = run_steps(Once(), "create", "x", {}, services={})
    assert ran == [1] and again.summary["skipped"] == 1


def test_unexpected_exception_reports_class_only(home):
    class Boom(Kind):
        id = store = "boom"

        def deploy_steps(self, ctx):
            def go(c):
                raise RuntimeError("token=abc123")
            return [Step("go", "explode", go)]

    env = run_steps(Boom(), "create", "x", {}, services={})
    assert "abc123" not in json.dumps(env.to_dict()) and "RuntimeError" in env.error


# ---- the catalog -----------------------------------------------------------------------------------------------------------------

def test_there_are_two_kinds_and_their_stores_are_the_folders_of_earlier_releases():
    found = registry.all_kinds()
    assert sorted(found) == ["container", "vm"]
    assert (found["vm"].store, found["container"].store) == ("gpu-notebooks", "gpu-notebooks-container")
    assert registry.by_store("gpu-notebooks").id == "vm" and registry.by_store("rag-ide") is None
    with pytest.raises(KeyError, match="Kinds: container, vm"):
        registry.get("gpu-notebooks")


def test_kinds_json_describes_every_kind_with_platforms_and_params(capsys, home):
    assert main(["instance", "kinds", "--json"]) == 0
    cat = {k["id"]: k for k in json.loads(capsys.readouterr().out)["kinds"]}
    assert sorted(cat) == ["container", "vm"]
    assert cat["vm"]["platforms"][0] == "shadeform" and "runpod" in cat["container"]["platforms"]
    assert all(k["title"] and k["summary"] and k["platforms"] and k["cost_tier"] and k["params"] for k in cat.values())
    assert "aliases" not in cat["vm"]


def test_kinds_json_never_contains_a_credential(capsys, home, monkeypatch):
    monkeypatch.setenv("SHADEFORM_API_KEY", "sf_" + "a" * 40)
    main(["instance", "kinds", "--json"])
    assert "sf_aaaa" not in capsys.readouterr().out


def test_no_test_or_module_reaches_for_a_removed_module():
    """The packs, the AWS sandbox engine and the plain-English front end were removed. An editable install of an older checkout could
    still satisfy `import labagent.packs`, which would hide a stale import: none may remain."""
    import pathlib
    import re
    root = pathlib.Path(__file__).resolve().parent.parent
    gone = re.compile(r"labagent\.(packs|run|nl|ai|sweep|audit|cleanup|terraform|datasets|iam_ops|discovery|deleters|rules|plan|tf|config|context)\b"
                      r"|from \.(packs|run|nl|ai|sweep|audit|cleanup|terraform|datasets|iam_ops|discovery|deleters|rules|plan|tf|config|context) import")
    hits = [f"{p.relative_to(root)}:{i}" for d in ("labagent", "tests") for p in (root / d).rglob("*.py") if p.name != "test_engine.py"
            for i, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1) if gone.search(line)]
    assert hits == []
