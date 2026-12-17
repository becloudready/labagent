"""Instance files: `labagent instance create -f file.yaml` must behave exactly like the same --param flags."""
import json

import pytest

from labagent import cli, spec
from labagent import kinds as registry
from labagent.engine import Kind, Param, Step
from labagent.spec import SpecError

SEEN = []


class Hello(Kind):
    id, store, title, summary, default_name = "hello", "hello-store", "Hello", "demo", "dflt"
    params = [Param("who", "world"), Param("hours", "1"), Param("apply", "no"), Param("vms", "")]

    def deploy_steps(self, ctx):
        return [Step("greet", "say hi", lambda c: SEEN.append((c.name, dict(c.params))) or {})]

    def destroy_steps(self, ctx):
        return [Step("bye", "say bye", lambda c: SEEN.append(("delete:" + c.name, dict(c.params))) or {})]


class Other(Hello):
    id, store = "other", "other-store"


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(registry, "all_kinds", lambda: {"hello": Hello(), "other": Other()})
    SEEN.clear()
    return tmp_path


def write(tmp, text, name="labs.yaml"):
    f = tmp / name
    f.write_text(text, encoding="utf-8")
    return str(f)


# ---- the loader ----

def test_values_become_the_strings_the_command_line_would_give(tmp_path):
    f = write(tmp_path, "kind: hello\nname: demo\nparams:\n  hours: 6\n  who: lab\n  apply: true\n  vms: [a, b, 3]\n  skipped:\n  day: 2026-11-13\n")
    s = spec.load(f)
    assert s == {"kind": "hello", "name": "demo", "cohort": None, "params": {"hours": "6", "who": "lab", "apply": "true", "vms": "a,b,3", "day": "2026-11-13"}}


def test_yes_and_no_stay_text_so_apply_yes_means_what_the_flag_means(tmp_path):
    s = spec.load(write(tmp_path, "kind: hello\nparams:\n  a: yes\n  b: no\n  c: on\n  d: off\n  e: false\n  f: 'true'\n"))
    assert s["params"] == {"a": "yes", "b": "no", "c": "on", "d": "off", "e": "false", "f": "true"}


def test_environment_variables_fill_in_and_missing_ones_are_named(tmp_path):
    f = write(tmp_path, "kind: hello\nparams:\n  who: ${KEY_ID}\n  hours: ${HOURS:-4}\n  vms: 'pre-${KEY_ID}-post'\n")
    assert spec.load(f, env={"KEY_ID": "k1"})["params"] == {"who": "k1", "hours": "4", "vms": "pre-k1-post"}
    assert spec.load(f, env={"KEY_ID": "k1", "HOURS": "9"})["params"]["hours"] == "9"
    assert spec.load(f, env={"KEY_ID": "k1", "HOURS": ""})["params"]["hours"] == "4"          # empty counts as unset
    with pytest.raises(SpecError, match=r"params.who: \$\{KEY_ID\} is not set"):
        spec.load(f, env={})


@pytest.mark.parametrize("text,why", [
    ("", "empty"), ("- a\n- b\n", "must be a mapping"), ("kind: hello\nparam:\n  a: 1\n", "unknown key.*param.*Allowed"),
    ("kind: hello\nparams: [a, b]\n", "params must be a mapping"), ("kind: hello\nparams:\n  a: {b: 1}\n", "plain value"),
    ("kind: hello\nparams:\n  a: [[1], 2]\n", "plain value"), ("kind: 'hello world'\n", "kind must be"), ("kind: hello\n  bad: indent\n: x\n", "invalid YAML at line"),
    ("kind: !!python/object/apply:os.system ['echo hacked']\n", "invalid YAML"),
    ("pack: gpu-notebooks\n", "`pack:` is no longer used. Write kind: vm or kind: container"), ("class: Fall\n", "`class:` is no longer used. Write cohort"),
])
def test_unusable_files_say_what_to_change(tmp_path, text, why):
    with pytest.raises(SpecError, match=why):
        spec.load(write(tmp_path, text))


def test_missing_and_huge_files(tmp_path):
    with pytest.raises(SpecError, match="cannot read"):
        spec.load(str(tmp_path / "nope.yaml"))
    with pytest.raises(SpecError, match="not an instance file"):
        spec.load(write(tmp_path, "kind: hello\n# " + "x" * 1_100_000))


# ---- the command line ----

def run_cli(capsys, *argv):
    code = cli.main(list(argv))
    cap = capsys.readouterr()
    return code, cap


def test_create_uses_the_kind_name_and_params_from_the_file(home, capsys):
    f = write(home, "kind: hello\nname: spring-workshop\nparams:\n  who: students\n  hours: 6\n")
    code, cap = run_cli(capsys, "instance", "create", "-f", f)
    assert code == 0 and json.loads(cap.out)["status"] == "ok"
    assert SEEN == [("spring-workshop", {"who": "students", "hours": "6", "apply": "no", "vms": ""})]


def test_flags_win_over_the_file(home, capsys):
    f = write(home, "kind: hello\nname: from-file\nparams:\n  who: file\n  hours: 6\n")
    run_cli(capsys, "instance", "create", "from-flag", "-f", f, "--param", "hours=2")
    name, params = SEEN[0]
    assert name == "from-flag" and params["hours"] == "2" and params["who"] == "file"


def test_delete_needs_only_the_name_after_a_create_from_a_file(home, capsys):
    f = write(home, "kind: other\nname: spring-workshop\nparams:\n  who: students\n")
    assert run_cli(capsys, "instance", "create", "-f", f)[0] == 0
    code, _ = run_cli(capsys, "instance", "delete", "spring-workshop")
    assert code == 0 and SEEN[-1][0] == "delete:spring-workshop" and SEEN[-1][1]["who"] == "students"


def test_dry_run_with_a_file_runs_nothing(home, capsys):
    f = write(home, "kind: hello\nname: x\n")
    code, cap = run_cli(capsys, "instance", "create", "-f", f, "--dry-run")
    assert code == 0 and SEEN == [] and json.loads(cap.out)["mode"] == "dry-run"


def test_a_typo_in_a_param_name_is_caught_like_on_the_command_line(home, capsys):
    f = write(home, "kind: hello\nparams:\n  hourz: 6\n")
    code, cap = run_cli(capsys, "instance", "create", "-f", f)
    assert code == 2 and "hourz" in json.loads(cap.out)["error"] and SEEN == []


def test_kind_on_the_command_line_must_match_the_file(home, capsys):
    f = write(home, "kind: other\n")
    code, cap = run_cli(capsys, "instance", "create", "--kind", "hello", "-f", f)
    assert code == 2 and "is for a other instance, not hello" in cap.err and SEEN == []
    f = write(home, "kind: hello\n", "ok.yaml")
    assert run_cli(capsys, "instance", "create", "--kind", "hello", "-f", f)[0] == 0


def test_bad_files_are_exit_2_with_a_message_and_nothing_on_stdout(home, capsys):
    code, cap = run_cli(capsys, "instance", "create", "-f", write(home, "param: 1\n"))
    assert code == 2 and "unknown key(s) param" in cap.err and cap.out == ""
    code, cap = run_cli(capsys, "instance", "create", "-f", write(home, "pack: hello\n", "old.yaml"))
    assert code == 2 and "kind: vm" in cap.err


def test_the_plain_command_line_still_works(home, capsys):
    assert run_cli(capsys, "instance", "create", "x", "--kind", "hello", "--param", "who=cli")[0] == 0 and SEEN[0][1]["who"] == "cli"


# ---- a typical vm file ----

TYPICAL = """
description: JupyterLab per H100 slice for a two-hour workshop
kind: vm
name: nvidia-h100-workshop
params:
  cloud: shadeform
  vendor: scaleway
  region: paris-france-1
  os: ubuntu24.04_cuda13.0_shade_os
  ssh_key_id: ${SHADEFORM_SSH_KEY_ID}
  hours: 4
  mode: mig
  mig_profile: auto
  login_user: labagent
  login_sudo: false
"""


def test_a_typical_file_only_uses_settings_the_real_vm_kind_has(monkeypatch, tmp_path):
    monkeypatch.setenv("SHADEFORM_SSH_KEY_ID", "key-1")
    from labagent.kinds.vm import GpuNotebooks
    f = tmp_path / "workshop.yaml"
    f.write_text(TYPICAL, encoding="utf-8")
    s = spec.load(str(f))
    assert s["kind"] == "vm" and s["name"] == "nvidia-h100-workshop"
    assert s["params"]["ssh_key_id"] == "key-1"
    assert set(s["params"]) <= {p.name for p in GpuNotebooks().params}
    assert GpuNotebooks().resolve(s["params"])["login_sudo"] == "false"


# ---- every real kind reads an instance file like its flags ----

def test_every_real_kind_reads_an_instance_file_exactly_like_its_flags(tmp_path):
    import yaml
    for kid, kind in registry.all_kinds().items():
        params = {p.name: (p.default if p.default is not None else "sample") for p in kind.params}
        flags = {k: ("true" if v is True else "false" if v is False else str(v)) for k, v in params.items()}
        f = tmp_path / f"{kid}.yaml"
        f.write_text(yaml.safe_dump({"kind": kid, "name": "t", "params": params}), encoding="utf-8")
        loaded = spec.load(str(f))
        assert loaded["params"] == flags, kid
        assert kind.resolve(loaded["params"]) == kind.resolve(flags), kid


def test_setting_names_are_unique_within_a_kind():
    for kid, kind in registry.all_kinds().items():
        names = [p.name for p in kind.params]
        assert len(names) == len(set(names)), kid


def test_a_remote_job_can_set_the_slice_size_but_not_the_frameworks_profile(monkeypatch, tmp_path):
    """`profile` is a cloud identity, which a remote job may not choose. The vm kind once used the same word for the MIG
    slice size, which made the slice size impossible to set from a job."""
    from labagent.jobs import run_job
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path / "home"))
    job = {"run_id": "r1", "kind": "vm", "name": "demo", "mode": "dry-run"}
    assert run_job("create", {**job, "params": {"mig_profile": "2g.20gb"}}).status == "ok"
    refused = run_job("create", {**job, "params": {"profile": "prod"}})
    assert refused.status == "failed" and "may not set" in refused.error
