"""The MCP server: protocol replies, argument checks, the launch/destroy gate, and what is kept away from the model. No cloud, no real launch."""
import io
import json
import subprocess
import sys

import pytest

from labagent import mcp_server as m

PACKS = {"packs": [{"id": "gpu-notebooks", "title": "GPU notebooks", "summary": "JupyterLab per slice", "aliases": ["gpu"], "platforms": ["shadeform"],
                    "cost_tier": "paid", "params": [{"name": "hours", "default": "2"}]},
                   {"id": "aml", "title": "AML", "summary": "s", "aliases": [], "platforms": ["local"], "cost_tier": "free", "params": []}]}


class Fake:
    """Stands in for the labagent CLI: records each command and answers with canned JSON."""
    def __init__(self, out=None, code=0, err=""):
        self.calls, self.out, self.code, self.err = [], out, code, err

    def __call__(self, argv, timeout):
        self.calls.append(argv)
        out = self.out if self.out is not None else (PACKS if argv[0] == "packs" else {"status": "ok", "secrets": ["sealed"], "argv": argv})
        return self.code, out if isinstance(out, str) else json.dumps(out), self.err


def call(server, name, args=None, mid=1):
    r = server.handle({"jsonrpc": "2.0", "id": mid, "method": "tools/call", "params": {"name": name, "arguments": args or {}}})
    body = r["result"]
    return json.loads(body["content"][0]["text"]), body["isError"]


def test_initialize_echoes_a_known_version_and_offers_the_newest_for_an_unknown_one():
    s = m.Server(runner=Fake())
    r = s.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}}})["result"]
    assert r["protocolVersion"] == "2024-11-05" and r["serverInfo"]["name"] == "labagent" and "tools" in r["capabilities"]
    r = s.handle({"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {"protocolVersion": "1999-01-01"}})["result"]
    assert r["protocolVersion"] == m.PROTOCOL_VERSIONS[0]


def test_notifications_get_no_reply_and_unknown_methods_get_an_error():
    s = m.Server(runner=Fake())
    assert s.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None
    assert s.handle({"jsonrpc": "2.0", "id": 1, "method": "ping"})["result"] == {}
    assert s.handle({"jsonrpc": "2.0", "id": 1, "method": "resources/list"})["error"]["code"] == -32601
    assert s.handle({"id": 1, "method": "ping"})["error"]["code"] == -32600
    assert s.handle({"jsonrpc": "2.0", "id": 9, "result": {}}) is None


def test_launch_and_destroy_are_not_listed_or_callable_unless_allowed():
    names = lambda s: [t["name"] for t in s.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})["result"]["tools"]]
    ro = m.Server(runner=Fake())
    assert "launch" not in names(ro) and "destroy" not in names(ro) and "plan_launch" in names(ro)
    r = ro.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "launch", "arguments": {"pack": "aml", "name": "x"}}})
    assert r["error"]["code"] == -32602
    assert names(m.Server(allow=("launch",), runner=Fake()))[-1] == "launch"
    assert set(names(m.Server(allow=("destroy", "launch"), runner=Fake()))) >= {"launch", "destroy"}
    for t in m.TOOLS:
        assert t["inputSchema"]["additionalProperties"] is False
        assert t["annotations"]["readOnlyHint"] is (t["name"] not in m.GATED)


def test_list_packs_is_short_and_one_pack_gives_its_parameters():
    s = m.Server(runner=Fake())
    doc, err = call(s, "list_packs")
    assert not err and doc["packs"][0] == {"id": "gpu-notebooks", "title": "GPU notebooks", "summary": "JupyterLab per slice", "platforms": ["shadeform"], "cost_tier": "paid"}
    doc, err = call(s, "list_packs", {"pack": "gpu"})
    assert doc["params"][0]["name"] == "hours"
    doc, err = call(s, "list_packs", {"pack": "nope"})
    assert err and "gpu-notebooks" in doc["error"]


def test_offers_builds_a_fixed_command_with_a_default_limit():
    f = Fake()
    call(m.Server(runner=f), "gpu_offers", {"gpu": "H100", "cloud": "shadeform", "max_price": 4.5, "gpus": 1, "location": "europe"})
    assert f.calls[0] == ["compute", "offers", "--json", "--limit", "10", "--cloud", "shadeform", "--gpu", "H100", "--location", "europe", "--gpus", "1", "--max-price", "4.5"]


@pytest.mark.parametrize("tool,args", [
    ("gpu_offers", {"gpu": "--all"}),                                   # a value can never be a flag
    ("gpu_offers", {"cloud": "-f/etc/passwd"}),
    ("gpu_offers", {"limit": 500}),
    ("gpu_offers", {"gpus": True}),
    ("gpu_offers", {"kind": "anything"}),
    ("gpu_offers", {"surprise": 1}),                                    # unknown argument
    ("plan_launch", {"pack": "--file=/tmp/x", "name": "demo"}),
    ("plan_launch", {"pack": "aml", "name": "Demo Name"}),
    ("plan_launch", {"pack": "aml"}),
    ("plan_launch", {"pack": "aml", "name": "demo", "params": {"profile": "prod"}}),          # what a remote job may not set
    ("plan_launch", {"pack": "aml", "name": "demo", "params": {"ssh_key_file": "/tmp/k"}}),
    ("plan_launch", {"pack": "aml", "name": "demo", "params": {"--bad": "x"}}),
    ("plan_launch", {"pack": "aml", "name": "demo", "params": {"a": "x\ny"}}),
    ("plan_launch", {"pack": "aml", "name": "demo", "ttl": "forever"}),
    ("plan_launch", {"pack": "aml", "name": "demo", "mode": "other"}),
    ("list_ssh_keys", {}),
])
def test_bad_arguments_are_refused_before_anything_runs(tool, args):
    f = Fake()
    doc, err = call(m.Server(runner=f), tool, args)
    assert err and doc["error"] and f.calls == []


def test_plan_launch_is_a_dry_run_and_gives_the_command_without_secrets():
    f = Fake()
    doc, err = call(m.Server(runner=f), "plan_launch", {"pack": "gpu-notebooks", "name": "class-1", "cloud": "shadeform", "gpu": "H100", "ttl": "2h", "mode": "mig",
                                                       "params": {"max_price": 4, "region": "paris; rm -rf /"}})
    assert not err
    assert f.calls[0] == ["launch", "gpu-notebooks", "--name", "class-1", "--cloud", "shadeform", "--gpu", "H100", "--mode", "mig", "--ttl", "2h",
                          "--param", "max_price=4", "--param", "region=paris; rm -rf /", "--dry-run", "--json"]
    assert doc["command"].startswith("labagent launch gpu-notebooks --name class-1") and "'region=paris; rm -rf /'" in doc["command"]     # quoted for a shell
    assert doc["plan"]["secrets"] == "1 sealed item(s), not shown here" and "cannot launch" in doc["note"]


def test_a_failed_command_reports_its_error_without_login_lines():
    f = Fake(out="not json", code=2, err="step one\nlab-01 token=abc123\npassword: hunter2\nerror: no such cloud\n")
    doc, err = call(m.Server(runner=f), "status")
    assert err and "no such cloud" in doc["error"] and "abc123" not in doc["error"] and "hunter2" not in doc["error"]


class Proc:
    def __init__(self, code=None):
        self.code = code

    def poll(self):
        return self.code


def test_launch_runs_in_the_background_and_job_result_reads_the_envelope(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    started = []

    def spawn(argv, out):
        started.append((argv, out))
        return Proc()

    s = m.Server(allow=("launch", "destroy"), runner=Fake(), spawn=spawn)
    doc, err = call(s, "launch", {"pack": "gpu-notebooks", "name": "class-1", "params": {"hours": 2}})
    assert not err and doc["state"] == "running" and started[0][0] == ["launch", "gpu-notebooks", "--name", "class-1", "--param", "hours=2"]
    job = doc["job_id"]
    assert call(s, "job_result", {"job_id": job})[0]["state"] == "running"
    started[0][1].write_text(json.dumps({"status": "ok", "summary": {"labs": 7}, "secrets": [{"sealed": "x"}]}))
    assert call(s, "job_result", {"job_id": job})[0]["state"] == "running"            # the file is there but the process has not ended: not final yet
    s.jobs[job].code = 0
    done = call(s, "job_result", {"job_id": job})[0]
    assert done["state"] == "finished" and done["result"]["summary"] == {"labs": 7} and "sealed" not in json.dumps(done["result"]["secrets"]).replace("sealed item", "")
    assert call(s, "job_result", {"job_id": "../../etc"})[1] and call(s, "job_result", {"job_id": "0" * 12})[1]
    # a job that ended without a result
    doc, _ = call(s, "destroy", {"pack": "gpu-notebooks", "name": "class-1", "confirm_name": "class-1"})
    assert started[1][0] == ["destroy", "gpu-notebooks", "--name", "class-1"]
    s.jobs[doc["job_id"]].code = 2
    assert call(s, "job_result", {"job_id": doc["job_id"]})[0]["state"] == "failed"
    # another server (a restart) knows the finished job from its file, and says "unknown" for one with no result
    assert call(m.Server(runner=Fake()), "job_result", {"job_id": job})[0]["state"] == "finished"
    assert call(m.Server(runner=Fake()), "job_result", {"job_id": doc["job_id"]})[0]["state"] == "unknown"


def test_destroy_needs_the_name_twice(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    started = []
    s = m.Server(allow=("destroy",), runner=Fake(), spawn=lambda argv, out: started.append(argv) or Proc())
    doc, err = call(s, "destroy", {"pack": "gpu-notebooks", "name": "class-1", "confirm_name": "class-2"})
    assert err and started == []


def test_serve_speaks_one_json_message_per_line_and_survives_garbage():
    lines = [json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
             json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}), "this is not json", "",
             json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "status", "arguments": {}}})]
    out = io.StringIO()
    assert m.serve(m.Server(runner=Fake()), io.StringIO("\n".join(lines) + "\n"), out) == 0
    replies = [json.loads(x) for x in out.getvalue().splitlines()]
    assert len(replies) == 3 and {r["id"] for r in replies} == {1, 2, None}
    assert next(r for r in replies if r["id"] is None)["error"]["code"] == -32700
    assert all("\n" not in x for x in out.getvalue().splitlines())


def test_the_real_command_answers_over_stdio_and_keeps_stdout_clean():
    msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_packs", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "plan_launch", "arguments": {"pack": "aml", "name": "mcp-test"}}}]
    p = subprocess.run([sys.executable, "-m", "labagent.cli", "mcp"], input="\n".join(json.dumps(x) for x in msgs) + "\n", capture_output=True, text=True, encoding="utf-8", timeout=120)
    assert p.returncode == 0
    replies = {r["id"]: r for r in (json.loads(x) for x in p.stdout.splitlines())}          # every stdout line is a protocol message
    assert set(replies) == {1, 2, 3, 4}
    assert "launch" not in [t["name"] for t in replies[2]["result"]["tools"]]
    packs = json.loads(replies[3]["result"]["content"][0]["text"])["packs"]
    assert any(x["id"] == "gpu-notebooks" for x in packs)
    plan = json.loads(replies[4]["result"]["content"][0]["text"])
    assert replies[4]["result"]["isError"] is False and plan["plan"]["mode"] == "dry-run" and plan["command"] == "labagent launch aml --name mcp-test"


def test_allow_rejects_an_unknown_tool_name():
    p = subprocess.run([sys.executable, "-m", "labagent.cli", "mcp", "--allow", "everything"], input="", capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert p.returncode == 2 and "launch, destroy" in p.stderr
