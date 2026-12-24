"""`labagent instance create|delete|list|show|kinds`: the flags, the local instance record, and the commands that were replaced. No network, no cloud."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from labagent import cli, instances
from labagent import kinds as registry
from labagent.engine import Kind, Param, Step, save_state

SEEN = []


class Box(Kind):
    id, store, title, summary, platforms = "vm", "box-store", "Box", "a fake rented box", ("shadeform", "runpod", "lambda")
    params = [Param("cloud", "shadeform"), Param("instance_type", "H100"), Param("hours", 4), Param("mode", "x"), Param("labs", None)]

    def deploy_steps(self, ctx):
        return [Step("go", "go", lambda c: SEEN.append(("create", dict(c.params))) or {"host": "1.2.3.4"})]

    def destroy_steps(self, ctx):
        return [Step("rm", "rm", lambda c: SEEN.append(("delete", dict(c.params))) or {})]

    def outputs(self, state):
        return {"host": state.get("host")}


class Pod(Kind):
    id, store, title, summary, platforms = "pod", "pod-store", "Pod", "no gpu setting", ("podcloud",)
    params = [Param("cloud", "podcloud"), Param("fail", False)]

    def deploy_steps(self, ctx):
        return [Step("go", "go", lambda c: {})]

    def destroy_steps(self, ctx):
        return [Step("rm", "rm", lambda c: SEEN.append(("delete-pod", dict(c.params))) or {})]


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    monkeypatch.setattr(registry, "all_kinds", lambda: {"vm": Box(), "pod": Pod()})
    SEEN.clear()
    return tmp_path


def run(*argv):
    return cli.main(list(argv) + ["--output", "-"])


# ---- 1. flags map to the kind's settings ----

def test_cloud_gpu_ttl_and_notebooks_become_the_kind_settings():
    assert run("instance", "create", "a", "--cloud", "runpod", "--gpu", "H100x8", "--ttl", "90m", "--notebooks", "3") == 0
    _, p = SEEN[0]
    assert (p["cloud"], p["instance_type"], p["hours"], p["labs"]) == ("runpod", "H100x8", 2, "3")     # 90 minutes rounds up to 2 hours


def test_the_flags_win_over_param_and_param_still_works():
    assert run("instance", "create", "a", "--param", "cloud=lambda", "--param", "mode=y", "--cloud", "runpod", "--param", "instance_type=A100", "--gpu", "H100") == 0
    _, p = SEEN[0]
    assert (p["cloud"], p["instance_type"], p["mode"]) == ("runpod", "H100", "y")
    saved = instances.get("a")["params"]
    assert saved["cloud"] == "runpod" and saved["gpu"] == "H100"


def test_the_cloud_picks_the_kind_and_a_kind_that_does_not_run_there_is_refused(capsys):
    assert run("instance", "create", "p", "--cloud", "podcloud") == 0
    assert instances.get("p")["kind"] == "pod" and instances.get("p")["pack"] == "pod-store"
    assert run("instance", "create", "q", "--cloud", "nowhere") == 2
    assert "no instance kind runs on 'nowhere'" in capsys.readouterr().err


def test_a_kind_without_the_setting_is_refused_by_name(capsys):
    assert run("instance", "create", "a", "--kind", "pod", "--gpu", "H100") == 2
    assert "has no gpu setting" in capsys.readouterr().err and instances.get("a") is None


def test_a_bad_ttl_is_refused_before_anything_runs(capsys):
    assert run("instance", "create", "a", "--ttl", "90") == 2
    assert "ttl" in capsys.readouterr().err and SEEN == []


@pytest.mark.parametrize("text, minutes", [("90m", 90), ("2h", 120), ("1d", 1440), ("1.5h", 90), ("30s", 1)])
def test_ttl_parsing(text, minutes):
    assert instances.parse_ttl(text) == minutes


# ---- 2. the record, and delete by name ----

def test_create_saves_the_instance_and_delete_by_name_needs_no_kind_or_cloud(home):
    assert run("instance", "create", "demo2", "--cloud", "runpod", "--gpu", "H100", "--ttl", "2h") == 0
    f = home / "instances.json"
    e = json.loads(f.read_text())["demo2"]
    assert e["kind"] == "vm" and e["pack"] == "box-store" and e["ttl_minutes"] == 120 and e["name"] == "demo2"
    assert e["params"]["cloud"] == "runpod" and datetime.fromisoformat(e["created_at"]).tzinfo is not None
    assert oct(f.stat().st_mode & 0o777) == "0o600"
    assert run("instance", "delete", "demo2") == 0
    action, p = SEEN[-1]
    assert action == "delete" and p["cloud"] == "runpod" and p["instance_type"] == "H100"      # recalled, not re-typed
    assert instances.get("demo2") is None


def test_delete_merges_the_saved_settings_and_explicit_ones_win():
    run("instance", "create", "a", "--cloud", "runpod", "--param", "mode=saved")
    assert run("instance", "delete", "a", "--param", "mode=mine") == 0
    _, p = SEEN[-1]
    assert (p["cloud"], p["mode"]) == ("runpod", "mine")


def test_an_entry_from_an_earlier_release_is_found_by_its_pack(home):
    (home / "instances.json").write_text(json.dumps({"old": {"name": "old", "pack": "pod-store", "params": {"cloud": "podcloud"},
                                                             "created_at": "2026-12-01T10:00:00+00:00", "ttl_minutes": None, "class": "Fall group"}}))
    assert instances.kind_of(instances.get("old")) == "pod"
    assert [r["cohort"] for r in instances.rows()] == ["Fall group"]
    assert run("instance", "delete", "old") == 0 and SEEN[-1][0] == "delete-pod"


def test_a_state_file_with_no_record_is_still_deletable(home):
    save_state("pod-store", "orphan", {"host": "x"})
    assert run("instance", "delete", "orphan") == 0 and SEEN[-1][0] == "delete-pod"


def test_delete_of_an_unknown_name_says_how_to_name_the_kind(capsys):
    assert run("instance", "delete", "never") == 2
    assert "--kind vm --cloud CLOUD" in capsys.readouterr().err and SEEN == []
    assert run("instance", "delete", "never", "--kind", "vm") == 0 and SEEN[-1][1]["cloud"] == "shadeform"     # the kind's defaults


def test_a_dry_run_and_a_dry_delete_leave_the_record_alone():
    assert run("instance", "create", "d", "--dry-run") == 0 and instances.get("d") is None
    run("instance", "create", "k")
    run("instance", "delete", "k", "--dry-run")
    assert instances.get("k") is not None


def test_a_rerun_keeps_the_first_created_at():
    run("instance", "create", "r")
    first = instances.get("r")["created_at"]
    run("instance", "create", "r", "--ttl", "1h")
    e = instances.get("r")
    assert e["created_at"] == first and e["ttl_minutes"] == 60


def test_a_corrupt_record_never_breaks_a_create(home, capsys):
    (home / "instances.json").write_text("{nope")
    assert run("instance", "create", "c") == 0
    assert "instances.json" in capsys.readouterr().err


# ---- 3. list, show, kinds ----

def test_list_prints_a_table(capsys):
    now = datetime.now(timezone.utc)
    instances.record("demo2", "vm", "box-store", {"cloud": "runpod", "gpu": "H100"}, 120, now=now - timedelta(minutes=30))
    instances.record("old", "vm", "box-store", {"cloud": "lambda", "instance_type": "H100"}, 60, now=now - timedelta(minutes=90))
    instances.record("free", "pod", "pod-store", {}, None, now=now - timedelta(hours=3, minutes=5))
    capsys.readouterr()
    assert cli.main(["instance", "list"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert lines[0].split() == ["NAME", "KIND", "CLOUD", "GPU", "ELAPSED", "TTL", "REMAINING"]
    row = {l.split()[0]: l.split() for l in lines[1:]}
    assert row["demo2"][:4] == ["demo2", "vm", "runpod", "H100"] and row["demo2"][4] == "30m" and row["demo2"][5] == "1h30m"
    assert row["old"][3] == "H100" and row["old"][-1] == "expired"
    assert row["free"][4] == "3h05m" and row["free"][-1] == "-"


def test_list_shows_the_kind_defaults_when_the_create_did_not_set_them(capsys):
    run("instance", "create", "d")
    capsys.readouterr()
    cli.main(["instance", "list"])
    assert capsys.readouterr().out.splitlines()[1].split()[:4] == ["d", "vm", "shadeform", "H100"]


def test_list_empty_and_json(capsys):
    assert cli.main(["instance", "list"]) == 0 and "instance create NAME" in capsys.readouterr().out
    run("instance", "create", "j", "--cloud", "runpod", "--ttl", "1h")
    capsys.readouterr()
    assert cli.main(["instance", "list", "--json"]) == 0
    items = json.loads(capsys.readouterr().out)["instances"]
    assert items[0]["name"] == "j" and items[0]["kind"] == "vm" and items[0]["cloud"] == "runpod" and items[0]["ttl_minutes"] == 60


def test_show_gives_the_record_and_the_kind_outputs(capsys):
    run("instance", "create", "s", "--cloud", "runpod", "--gpu", "H100")
    capsys.readouterr()
    assert cli.main(["instance", "show", "s", "--json"]) == 0
    doc = json.loads(capsys.readouterr().out)
    assert doc["name"] == "s" and doc["kind"] == "vm" and doc["cloud"] == "runpod" and doc["outputs"] == {"host": "1.2.3.4"}
    assert cli.main(["instance", "show", "nope"]) == 2 and "instance list" in capsys.readouterr().err


def test_kinds_lists_each_kind_and_its_clouds(capsys):
    assert cli.main(["instance", "kinds"]) == 0
    out = capsys.readouterr().out
    assert any(l.startswith("vm") and "shadeform" in l for l in out.splitlines())
    assert cli.main(["instance", "kinds", "--json"]) == 0
    assert [k["id"] for k in json.loads(capsys.readouterr().out)["kinds"]] == ["pod", "vm"]


# ---- 4. cohort ----

def test_a_cohort_is_recorded_from_the_flag_or_the_file_and_kept_when_a_rerun_does_not_say(home):
    f = home / "lab.yaml"
    f.write_text('kind: vm\nname: demo3\ncohort: "Fall workshop: day 1"\n', encoding="utf-8")
    assert run("instance", "create", "-f", str(f)) == 0
    assert instances.get("demo3")["cohort"] == "Fall workshop: day 1"
    assert run("instance", "create", "demo3") == 0                                          # a rerun that names no cohort keeps it
    assert instances.get("demo3")["cohort"] == "Fall workshop: day 1"
    assert run("instance", "create", "-f", str(f), "--cohort", "Evening group") == 0        # the flag wins over the file
    assert instances.get("demo3")["cohort"] == "Evening group" and instances.get("demo3")["class"] == "Evening group"
    assert [r["cohort"] for r in instances.rows() if r["name"] == "demo3"] == ["Evening group"]
    assert run("instance", "create", "plain") == 0
    assert "cohort" not in instances.get("plain")                                          # nothing is written when there is none
    assert SEEN[0][1].get("cohort") is None                                                # it never becomes a kind setting
    assert run("instance", "delete", "demo3") == 0 and instances.get("demo3") is None


@pytest.mark.parametrize("text", ["x" * 81, "two\nlines"])
def test_a_cohort_that_is_too_long_or_not_one_line_is_refused(home, capsys, text):
    f = home / "lab.yaml"
    f.write_text("kind: vm\nname: demo4\ncohort: " + json.dumps(text) + "\n", encoding="utf-8")
    assert run("instance", "create", "-f", str(f)) == 2 and "cohort" in capsys.readouterr().err
    assert instances.get("demo4") is None
    assert run("instance", "create", "demo4", "--cohort", "y" * 81) == 2


# ---- 5. the commands that were replaced ----

@pytest.mark.parametrize("old, new", [
    ("launch", "instance create"), ("destroy", "instance delete"), ("status", "instance list"), ("packs", "instance kinds"),
    ("compute", "offer list"), ("run", "create --job"), ("rag", "GPU instances only"), ("ask", "GPU instances only"),
])
def test_a_replaced_command_names_what_to_use_instead(capsys, old, new):
    assert cli.main([old, "x"]) == 2
    err = capsys.readouterr().err
    assert f"`labagent {old}` was removed" in err and new in err


def test_help_lists_only_the_resource_nouns(capsys):
    with pytest.raises(SystemExit):
        cli.main(["--help"])
    assert "{instance,offer,cloud,ssh-key,mcp}" in capsys.readouterr().out


def test_app_flag_is_passed_on_and_app_none_refuses_jupyter_flags():
    def ns(**kw):
        base = {"param": [], "cloud": None, "gpu": None, "ttl": None, "mode": None, "notebooks": None, "app": None}
        return type("A", (), {**base, **kw})()
    assert cli._flags(ns(cloud="shadeform", gpu="L4")) == {"cloud": "shadeform", "gpu": "L4"}          # no app: the kind's default, a plain VM
    assert cli._flags(ns(app="jupyter", mode="whole")) == {"mode": "whole", "app": "jupyter"}
    for k, v in (("mode", "whole"), ("notebooks", 2)):
        with pytest.raises(ValueError, match=f"--{k} is about JupyterLab"):
            cli._flags(ns(app="none", **{k: v}))
