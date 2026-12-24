"""A rerun of `instance create NAME` resumes the same machine; it never turns it into another one.

The bug this pins down: a VM made with --app jupyter --mode whole --ttl 2h, then `create NAME` again with fewer flags, was reused as
if it were a plain VM ("nothing installed" while JupyterLab still ran), and the record lost its TTL. No network, no cloud."""
import pytest

from labagent import cli, instances
from labagent import kinds as registry
from labagent.engine import Kind, Param, Step, load_state

RAN = []


def _host(c):
    RAN.append(("host", c.params["app"], c.params["mode"]))
    return {"host_id": "h-1", "ip": "1.2.3.4"}


def _built(c):
    RAN.append(("built", c.params["app"], c.params["mode"]))
    if c.params["app"] == "jupyter":
        return {"app": "jupyter", "mode": c.params["mode"], "labs": ["lab-01"]}
    return {"app": "none"}


class Vm(Kind):
    id, store, title, summary, platforms = "vm", "vm-store", "Vm", "a fake GPU VM", ("shadeform", "lambda")
    params = [Param("cloud", "shadeform"), Param("instance_type", "H100"), Param("hours", 4), Param("app", "none"),
              Param("mode", "mig"), Param("labs", None), Param("vendor", None), Param("region", None)]

    def deploy_steps(self, ctx):
        return [Step("host", "host", _host, check=lambda c: bool(c.state.get("host_id"))),
                Step("built", "built", _built)]

    def destroy_steps(self, ctx):
        return [Step("rm", "rm", lambda c: RAN.append(("rm",)) or {})]


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    monkeypatch.setattr(registry, "all_kinds", lambda: {"vm": Vm()})
    RAN.clear()
    return tmp_path


def create(*argv):
    return cli.main(["instance", "create", "rtx", "--cloud", "shadeform", "--gpu", "RTX4090", *argv, "--output", "-"])


def made_jupyter_whole():
    assert create("--app", "jupyter", "--mode", "whole", "--ttl", "2h", "--param", "vendor=ex", "--param", "region=oslo") == 0
    RAN.clear()


def test_a_bare_rerun_resumes_with_the_saved_settings_and_keeps_the_ttl():
    made_jupyter_whole()
    assert create() == 0
    assert ("host", "jupyter", "whole") not in RAN                    # the host was not made again
    assert ("built", "jupyter", "whole") in RAN                       # resumed as what it is, not as a plain VM
    e = instances.get("rtx")
    assert e["ttl_minutes"] == 120 and e["params"]["app"] == "jupyter" and e["params"]["vendor"] == "ex"
    assert load_state("vm-store", "rtx")["app"] == "jupyter"


@pytest.mark.parametrize("argv, what", [
    (["--app", "none"], "app=jupyter (this run: none)"),
    (["--mode", "mig"], "mode=whole (this run: mig)"),
    (["--ttl", "3h"], "ttl=2h (this run: 3h)"),
    (["--param", "region=paris"], "region=oslo (this run: paris)"),
])
def test_a_rerun_that_changes_the_machine_is_refused_before_anything_runs(capsys, argv, what):
    made_jupyter_whole()
    capsys.readouterr()
    assert create(*argv) == 2
    err = capsys.readouterr().err
    assert "instance rtx already exists with" in err and what in err and "labagent instance delete rtx" in err
    assert RAN == []
    assert instances.get("rtx")["ttl_minutes"] == 120                 # the record is untouched


def test_a_changed_gpu_is_refused():
    made_jupyter_whole()
    assert cli.main(["instance", "create", "rtx", "--cloud", "shadeform", "--gpu", "H100", "--output", "-"]) == 2 and RAN == []


def test_the_same_ttl_written_differently_is_not_a_change():
    made_jupyter_whole()
    assert create("--ttl", "120m") == 0


def test_a_record_that_lost_its_settings_is_still_checked_against_the_state():
    """What an earlier release left behind: the record says only cloud and gpu, the state says JupyterLab runs there."""
    made_jupyter_whole()
    entry = instances.get("rtx")
    instances.record("rtx", "vm", "vm-store", {"cloud": "shadeform", "gpu": "RTX4090"}, None, cohort=entry.get("cohort"))
    assert create() == 2 and RAN == []                                # not "nothing installed" on a VM with JupyterLab on it


def test_before_anything_was_rented_the_new_settings_simply_apply(home):
    instances.record("rtx", "vm", "vm-store", {"cloud": "shadeform", "gpu": "RTX4090", "app": "jupyter"}, None)
    assert create("--app", "none") == 0                               # no host_id in the state: nothing to protect
    assert ("host", "none", "mig") in RAN


def test_a_plain_vm_reruns_as_a_plain_vm():
    assert create("--ttl", "1h") == 0
    RAN.clear()
    assert create() == 0 and ("built", "none", "mig") in RAN and instances.get("rtx")["ttl_minutes"] == 60
