"""`labagent instance delete --all | --expired`: which instances are picked, the dry run, the confirmation, and a failure that does not stop the rest.
No network, no cloud: fake kinds and the local instance record."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from labagent import cli, instances
from labagent import kinds as registry
from labagent.engine import Kind, Param, Step

DELETED = []
BROKEN = set()


def _rm(c):
    if c.name in BROKEN:
        raise RuntimeError("cloud said no")
    DELETED.append(c.name)
    return {}


class Box(Kind):
    id, store, title, summary, platforms = "vm", "box-store", "Box", "a fake rented box", ("shadeform", "lambda")
    params = [Param("cloud", "shadeform"), Param("instance_type", "H100"), Param("hours", 4)]

    def deploy_steps(self, ctx):
        return [Step("go", "go", lambda c: {})]

    def destroy_steps(self, ctx):
        return [Step("rm", "rm", _rm)]


class Pod(Kind):
    id, store, title, summary, platforms = "pod", "pod-store", "Pod", "a fake pod", ("podcloud",)
    params = [Param("cloud", "podcloud")]

    def deploy_steps(self, ctx):
        return [Step("go", "go", lambda c: {})]

    def destroy_steps(self, ctx):
        return [Step("rm", "rm", _rm)]


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    monkeypatch.setattr(registry, "all_kinds", lambda: {"vm": Box(), "pod": Pod()})
    DELETED.clear()
    BROKEN.clear()
    now = datetime.now(timezone.utc)
    #          name       kind   cloud        ttl   age        cohort
    for name, kind, cloud, ttl, age, cohort in (
            ("old-lambda", "vm", "lambda", 60, 180, "ws-jan"),       # 2 h past its TTL
            ("fresh", "vm", "lambda", 60, 65, "ws-jan"),             # 5 min past: inside the 10 min grace
            ("no-ttl", "vm", "shadeform", None, 600, None),          # never expires
            ("old-pod", "pod", "podcloud", 30, 120, "ws-feb")):      # 90 min past
        store = "box-store" if kind == "vm" else "pod-store"
        instances.record(name, kind, store, {"cloud": cloud}, ttl, now=now - timedelta(minutes=age), cohort=cohort)
    return tmp_path


def run(*argv):
    return cli.main(["instance", "delete"] + list(argv) + ["--output", "-"])


def doc(capsys):
    return json.loads(capsys.readouterr().out)


# ---- which instances are picked ----

def test_all_is_a_dry_run_that_lists_every_instance_and_deletes_nothing(capsys):
    assert run("--all") == 0
    out = doc(capsys)
    assert sorted(out["selected"]) == ["fresh", "no-ttl", "old-lambda", "old-pod"] and out["apply"] is False
    assert DELETED == [] and len(instances.load()) == 4


def test_expired_skips_no_ttl_and_the_grace_period(capsys):
    assert run("--expired") == 0
    assert sorted(doc(capsys)["selected"]) == ["old-lambda", "old-pod"]
    assert run("--expired", "--grace", "1m") == 0
    assert sorted(doc(capsys)["selected"]) == ["fresh", "old-lambda", "old-pod"]


def test_cloud_and_cohort_narrow_the_selection(capsys):
    assert run("--all", "--cloud", "lambda") == 0
    assert sorted(doc(capsys)["selected"]) == ["fresh", "old-lambda"]
    assert run("--all", "--cohort", "ws-feb") == 0
    assert doc(capsys)["selected"] == ["old-pod"]
    assert run("--expired", "--cloud", "lambda", "--cohort", "ws-jan") == 0
    assert doc(capsys)["selected"] == ["old-lambda"]


def test_nothing_matching_is_not_an_error(capsys):
    assert run("--all", "--cloud", "nowhere") == 0
    assert doc(capsys)["selected"] == []


def test_select_never_expires_an_unreadable_created_time():
    rows = [{"name": "x", "cloud": "c", "cohort": None, "ttl_minutes": 10, "elapsed_minutes": None}]
    assert instances.select(rows, expired=True) == []


# ---- deleting ----

def test_apply_with_yes_deletes_them_and_forgets_them(capsys):
    assert run("--expired", "--apply", "--yes") == 0
    out = doc(capsys)
    assert sorted(out["deleted"]) == ["old-lambda", "old-pod"] and out["failed"] == [] and out["apply"] is True
    assert sorted(DELETED) == ["old-lambda", "old-pod"]
    assert sorted(instances.load()) == ["fresh", "no-ttl"]


def test_a_failure_does_not_stop_the_rest_and_exits_1(capsys):
    BROKEN.add("fresh")
    assert run("--all", "--cloud", "lambda", "--apply", "--yes") == 1
    out = doc(capsys)
    assert out["deleted"] == ["old-lambda"] and out["failed"][0]["name"] == "fresh" and "step 'rm' failed" in out["failed"][0]["error"]
    assert "fresh" in instances.load() and "old-lambda" not in instances.load()      # the failed one is kept, so a rerun retries it


def test_apply_without_a_terminal_needs_yes(capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin.isatty", lambda: False)
    assert run("--all", "--apply") == 2
    assert "needs --yes" in capsys.readouterr().err and DELETED == []


def test_apply_on_a_terminal_asks_and_only_yes_deletes(capsys, monkeypatch):
    monkeypatch.setattr("sys.stdin.isatty", lambda: True)
    monkeypatch.setattr("builtins.input", lambda prompt: "no")
    assert run("--all", "--apply") == 1 and DELETED == []
    capsys.readouterr()
    monkeypatch.setattr("builtins.input", lambda prompt: "yes")
    assert run("--all", "--cohort", "ws-feb", "--apply") == 0 and DELETED == ["old-pod"]


def test_dry_run_flag_wins_over_apply(capsys):
    assert run("--all", "--apply", "--yes", "--dry-run") == 0
    assert doc(capsys)["apply"] is False and DELETED == []


def test_a_running_bulk_delete_blocks_a_second_one(capsys, home):
    with cli._BulkLock(home / "bulk-delete.lock"):
        assert run("--all", "--apply", "--yes") == 2
    assert "another labagent bulk delete is running" in capsys.readouterr().err and DELETED == []


# ---- refused combinations ----

@pytest.mark.parametrize("argv, msg", [
    (["x", "--all"], "not both"),
    (["--all", "--expired"], "not allowed with"),
    (["--all", "--kind", "vm"], "for one instance"),
    (["--all", "--param", "a=b"], "for one instance"),
    (["old-pod", "--apply"], "only work with --all or --expired"),
    (["old-pod", "--cohort", "ws-feb"], "only work with --all or --expired"),
    (["--expired", "--grace", "10"], "not a duration"),
])
def test_refused_combinations(capsys, argv, msg):
    with pytest.raises(SystemExit) if msg == "not allowed with" else _nothing():
        assert run(*argv) == 2
    assert msg in capsys.readouterr().err and DELETED == []


class _nothing:
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def test_delete_by_name_still_works(capsys):
    assert cli.main(["instance", "delete", "old-pod", "--output", "-"]) == 0
    assert DELETED == ["old-pod"] and "old-pod" not in instances.load()
