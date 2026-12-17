"""Job documents: what a console sends to `labagent instance create --job` / `delete --job`, and what comes back."""
import base64
import json

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from labagent.cli import main
from labagent import kinds as registry
from labagent.engine import Kind, StepError, Param, Step, run_steps
from labagent.jobs import run_job


@pytest.fixture
def keys():
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = priv.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return priv, pem


def decrypt(priv, b64):
    return priv.decrypt(base64.b64decode(b64), padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None)).decode()


class Fake(Kind):
    id, store, title, summary, platforms = "fake", "fake-store", "Fake", "test", ("fakecloud",)
    params = [Param("fail", False), Param("image", "auto"), Param("profile", None), Param("cloud", "fakecloud")]

    def deploy_steps(self, ctx):
        def make(c):
            c.mem["passwords"] = {"lab-01": "pw-one-1", "lab-02": "pw-two-2", "lost": "(lost: relaunch)"}
            c.state["labs"] = {"lab-01": {"url": "https://x/lab-01", "token_ref": "t-1"}}
            if c.params["fail"]:
                raise StepError("boom after minting passwords")
            return {"host": "h.example"}
        return [Step("make", "make", make)]

    def destroy_steps(self, ctx):
        return [Step("rm", "remove", lambda c: {})]

    def outputs(self, state):
        return {"labs": {n: {"url": i["url"]} for n, i in state.get("labs", {}).items()}}


@pytest.fixture(autouse=True)
def fake_kind(monkeypatch, tmp_path):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    monkeypatch.setattr(registry, "all_kinds", lambda: {"fake": Fake()})


def job(**kw):
    return {"run_id": "r1", "kind": "fake", "name": "demo", "params": {}, **kw}


def test_create_returns_encrypted_passwords_and_urls_only(keys):
    priv, pem = keys
    env = run_job("create", job(secrets_pubkey_pem=pem))
    assert env.status == "ok" and env.run_id == "r1"
    assert {s["user"]: decrypt(priv, s["ciphertext"]) for s in env.secrets} == {"lab-01": "pw-one-1", "lab-02": "pw-two-2"}   # '(lost...)' is not a secret
    text = json.dumps(env.to_dict())
    assert "pw-one-1" not in text and "t-1" not in text and "https://x/lab-01" in text


def test_without_a_public_key_nothing_secret_is_returned():
    env = run_job("create", job())
    assert env.secrets == [] and "pw-one" not in json.dumps(env.to_dict())


def test_a_failed_create_still_returns_the_passwords_it_already_minted(keys):
    priv, pem = keys
    env = run_job("create", job(params={"fail": True}, secrets_pubkey_pem=pem))
    assert env.status == "failed" and "boom" in env.error
    assert decrypt(priv, env.secrets[0]["ciphertext"]) == "pw-one-1"


def test_delete_and_dry_run():
    assert run_job("delete", job()).status == "ok"
    dry = run_job("create", job(mode="dry-run"))
    assert dry.mode == "dry-run" and dry.items[0]["state"] == "planned"


def test_the_kind_can_come_from_the_cloud():
    env = run_job("create", job(kind=None, params={"cloud": "fakecloud"}))
    assert env.status == "ok" and env.command == "create:fake"


@pytest.mark.parametrize("bad", [
    {"name": "Has Space"}, {"name": ""}, {"name": "x" * 40}, {"name": "-lead"},
    {"params": {"image": "/etc"}}, {"params": {"profile": "prod"}}, {"params": ["a"]},
    {"kind": "nope"}, {"params": {"unknown": 1}},
])
def test_bad_jobs_are_refused_without_running(bad):
    env = run_job("create", job(**bad))
    assert env.status == "failed" and env.error and env.secrets == []


def test_a_job_in_the_old_format_is_refused_with_what_to_change():
    env = run_job("create", {"run_id": "r1", "command": "launch", "pack": "gpu-notebooks", "name": "demo", "params": {}})
    assert env.status == "failed" and "kind" in env.error and "instance create --job" in env.error


def test_an_unknown_action_never_runs_the_delete_steps():
    seen = []

    class Watch(Fake):
        def destroy_steps(self, ctx):
            return [Step("rm", "remove", lambda c: seen.append("deleted") or {})]
    env = run_steps(Watch(), "launch", "demo", {})
    assert env.status == "failed" and seen == []


def test_the_cli_runs_jobs_for_create_and_delete(tmp_path, keys):
    _, pem = keys
    f = tmp_path / "job.json"
    f.write_text(json.dumps(job(secrets_pubkey_pem=pem)))
    out = tmp_path / "result.json"
    assert main(["instance", "create", "--job", str(f), "--output", str(out)]) == 0
    res = json.loads(out.read_text())
    assert res["status"] == "ok" and len(res["secrets"]) == 2 and res["command"] == "create:fake"
    assert main(["instance", "delete", "--job", str(f), "--output", str(out)]) == 0
    assert json.loads(out.read_text())["command"] == "delete:fake"
    f.write_text(json.dumps(job(params={"fail": True})))
    assert main(["instance", "create", "--job", str(f), "--output", str(out)]) == 2


def test_a_job_with_a_name_as_well_is_refused(tmp_path, capsys):
    f = tmp_path / "job.json"
    f.write_text(json.dumps(job()))
    assert main(["instance", "create", "other", "--job", str(f)]) == 2
    assert "--job carries the whole instance" in capsys.readouterr().err
