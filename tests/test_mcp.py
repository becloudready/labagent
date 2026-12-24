"""The MCP server: protocol replies, argument checks, the create/delete gate, and what is kept away from the model. No cloud, no real create."""
import io
import json
import subprocess
import sys

import pytest

from labagent import mcp_server as m

KINDS = {"kinds": [{"id": "vm", "title": "GPU VM", "summary": "JupyterLab per slice", "platforms": ["shadeform"], "cost_tier": "metered",
                    "params": [{"name": "hours", "default": "2"}]},
                   {"id": "container", "title": "GPU pod", "summary": "s", "platforms": ["runpod"], "cost_tier": "metered", "params": []}]}


class Fake:
    """Stands in for the labagent CLI: records each command and answers with canned JSON."""
    def __init__(self, out=None, code=0, err=""):
        self.calls, self.out, self.code, self.err = [], out, code, err

    def __call__(self, argv, timeout):
        self.calls.append(argv)
        out = self.out if self.out is not None else (KINDS if argv[:2] == ["instance", "kinds"] else {"status": "ok", "secrets": ["sealed"], "argv": argv})
        return self.code, out if isinstance(out, str) else json.dumps(out), self.err


def call(server, name, args=None, mid=1):
    r = server.handle({"jsonrpc": "2.0", "id": mid, "method": "tools/call", "params": {"name": name, "arguments": args or {}}})
    body = r["result"]
    return json.loads(body["content"][0]["text"]), body["isError"]


def names(s):
    return [t["name"] for t in s.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})["result"]["tools"]]


def test_initialize_echoes_a_known_version_and_offers_the_newest_for_an_unknown_one():
    s = m.Server(runner=Fake())
    r = s.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2024-11-05", "capabilities": {}}})["result"]
    assert r["protocolVersion"] == "2024-11-05" and r["serverInfo"]["name"] == "labagent" and "tools" in r["capabilities"]
    assert "plan_instance" in r["instructions"] and "switched off" in r["instructions"]
    r = s.handle({"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {"protocolVersion": "1999-01-01"}})["result"]
    assert r["protocolVersion"] == m.PROTOCOL_VERSIONS[0]


def test_notifications_get_no_reply_and_unknown_methods_get_an_error():
    s = m.Server(runner=Fake())
    assert s.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}) is None
    assert s.handle({"jsonrpc": "2.0", "id": 1, "method": "ping"})["result"] == {}
    assert s.handle({"jsonrpc": "2.0", "id": 1, "method": "resources/list"})["error"]["code"] == -32601
    assert s.handle({"id": 1, "method": "ping"})["error"]["code"] == -32600
    assert s.handle({"jsonrpc": "2.0", "id": 9, "result": {}}) is None


def test_the_read_only_tools_are_all_about_instances_and_their_resources():
    assert names(m.Server(runner=Fake())) == ["list_instance_kinds", "list_clouds", "list_offers", "list_ssh_keys", "list_instances", "show_instance",
                                              "plan_instance", "job_result"]


def test_create_and_delete_are_not_listed_or_callable_unless_allowed():
    ro = m.Server(runner=Fake())
    assert "create_instance" not in names(ro) and "delete_instance" not in names(ro)
    r = ro.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "create_instance", "arguments": {"name": "x"}}})
    assert r["error"]["code"] == -32602
    assert names(m.Server(allow=("create",), runner=Fake()))[-1] == "create_instance"
    assert "delete_instance" not in names(m.Server(allow=("create",), runner=Fake()))
    assert set(names(m.Server(allow=("delete", "create"), runner=Fake()))) >= {"create_instance", "delete_instance"}
    for t in m.TOOLS:
        assert t["inputSchema"]["additionalProperties"] is False
        assert t["annotations"]["readOnlyHint"] is (t["name"] not in m.GATED_TOOL)


def test_list_instance_kinds_is_short_and_one_kind_gives_its_settings():
    s = m.Server(runner=Fake())
    doc, err = call(s, "list_instance_kinds")
    assert not err and doc["kinds"][0] == {"id": "vm", "title": "GPU VM", "summary": "JupyterLab per slice", "platforms": ["shadeform"], "cost_tier": "metered"}
    doc, err = call(s, "list_instance_kinds", {"kind": "vm"})
    assert doc["params"][0]["name"] == "hours"
    doc, err = call(s, "list_instance_kinds", {"kind": "nope"})
    assert err and "vm" in doc["error"]


def test_each_read_tool_runs_its_resource_command():
    f = Fake()
    s = m.Server(runner=f)
    call(s, "list_clouds")
    call(s, "list_ssh_keys", {"cloud": "lambda"})
    call(s, "list_instances")
    call(s, "show_instance", {"name": "class-1"})
    assert f.calls == [["cloud", "list", "--json"], ["ssh-key", "list", "--json", "--cloud", "lambda"], ["instance", "list", "--json"],
                       ["instance", "show", "class-1", "--json"]]


def test_offers_builds_a_fixed_command_with_a_default_limit():
    f = Fake()
    call(m.Server(runner=f), "list_offers", {"gpu": "H100", "cloud": "shadeform", "max_price": 4.5, "gpus": 1, "location": "europe"})
    assert f.calls[0] == ["offer", "list", "--json", "--limit", "10", "--cloud", "shadeform", "--gpu", "H100", "--location", "europe", "--gpus", "1", "--max-price", "4.5"]


@pytest.mark.parametrize("tool,args", [
    ("list_offers", {"gpu": "--all"}),                                  # a value can never be a flag
    ("list_offers", {"cloud": "-f/etc/passwd"}),
    ("list_offers", {"limit": 500}),
    ("list_offers", {"gpus": True}),
    ("list_offers", {"kind": "anything"}),
    ("list_offers", {"surprise": 1}),                                   # unknown argument
    ("show_instance", {"name": "--json"}),
    ("show_instance", {}),
    ("plan_instance", {"name": "Demo Name"}),
    ("plan_instance", {}),
    ("plan_instance", {"name": "demo", "kind": "--file=/tmp/x"}),
    ("plan_instance", {"name": "demo", "notebooks": 0}),
    ("plan_instance", {"name": "demo", "params": {"profile": "prod"}}),          # what a remote job may not set
    ("plan_instance", {"name": "demo", "params": {"ssh_key_file": "/tmp/k"}}),
    ("plan_instance", {"name": "demo", "params": {"--bad": "x"}}),
    ("plan_instance", {"name": "demo", "params": {"a": "x\ny"}}),
    ("plan_instance", {"name": "demo", "ttl": "forever"}),
    ("plan_instance", {"name": "demo", "mode": "other"}),
    ("list_ssh_keys", {}),
])
def test_bad_arguments_are_refused_before_anything_runs(tool, args):
    f = Fake()
    doc, err = call(m.Server(runner=f), tool, args)
    assert err and doc["error"] and f.calls == []


def test_plan_instance_is_a_dry_run_and_gives_the_command_without_secrets():
    f = Fake()
    doc, err = call(m.Server(runner=f), "plan_instance", {"name": "class-1", "kind": "vm", "cloud": "shadeform", "gpu": "H100", "notebooks": 7, "ttl": "2h",
                                                          "mode": "mig", "params": {"max_price": 4, "region": "paris; rm -rf /"}})
    assert not err
    assert f.calls[0] == ["instance", "create", "class-1", "--kind", "vm", "--notebooks", "7", "--cloud", "shadeform", "--gpu", "H100", "--mode", "mig",
                          "--ttl", "2h", "--param", "max_price=4", "--param", "region=paris; rm -rf /", "--dry-run", "--json"]
    assert doc["command"].startswith("labagent instance create class-1 --kind vm") and "'region=paris; rm -rf /'" in doc["command"]     # quoted for a shell
    assert doc["plan"]["secrets"] == "1 sealed item(s), not shown here" and "cannot create" in doc["note"]


def test_a_failed_command_reports_its_error_without_login_lines():
    f = Fake(out="not json", code=2, err="step one\nlab-01 token=abc123\npassword: hunter2\nerror: no such cloud\n")
    doc, err = call(m.Server(runner=f), "list_instances")
    assert err and "no such cloud" in doc["error"] and "abc123" not in doc["error"] and "hunter2" not in doc["error"]


class Proc:
    def __init__(self, code=None):
        self.code = code

    def poll(self):
        return self.code


def test_create_runs_in_the_background_and_job_result_reads_the_envelope(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    started = []

    def spawn(argv, out):
        started.append((argv, out))
        return Proc()

    s = m.Server(allow=("create", "delete"), runner=Fake(), spawn=spawn)
    doc, err = call(s, "create_instance", {"name": "class-1", "cloud": "shadeform", "params": {"hours": 2}})
    assert not err and doc["state"] == "running" and started[0][0] == ["instance", "create", "class-1", "--cloud", "shadeform", "--param", "hours=2"]
    job = doc["job_id"]
    assert call(s, "job_result", {"job_id": job})[0]["state"] == "running"
    started[0][1].write_text(json.dumps({"status": "ok", "summary": {"labs": 7}, "secrets": [{"sealed": "x"}]}))
    assert call(s, "job_result", {"job_id": job})[0]["state"] == "running"            # the file is there but the process has not ended: not final yet
    s.jobs[job].code = 0
    done = call(s, "job_result", {"job_id": job})[0]
    assert done["state"] == "finished" and done["verb"] == "create" and done["result"]["summary"] == {"labs": 7}
    assert "sealed" not in json.dumps(done["result"]["secrets"]).replace("sealed item", "")
    assert call(s, "job_result", {"job_id": "../../etc"})[1] and call(s, "job_result", {"job_id": "0" * 12})[1]
    # a job that ended without a result
    doc, _ = call(s, "delete_instance", {"name": "class-1", "confirm_name": "class-1"})
    assert started[1][0] == ["instance", "delete", "class-1"]
    s.jobs[doc["job_id"]].code = 2
    assert call(s, "job_result", {"job_id": doc["job_id"]})[0]["state"] == "failed"
    # another server (a restart) knows the finished job from its file, and says "unknown" for one with no result
    assert call(m.Server(runner=Fake()), "job_result", {"job_id": job})[0]["state"] == "finished"
    assert call(m.Server(runner=Fake()), "job_result", {"job_id": doc["job_id"]})[0]["state"] == "unknown"


def test_delete_needs_the_name_twice(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    started = []
    s = m.Server(allow=("delete",), runner=Fake(), spawn=lambda argv, out: started.append(argv) or Proc())
    doc, err = call(s, "delete_instance", {"name": "class-1", "confirm_name": "class-2"})
    assert err and started == []


def test_serve_speaks_one_json_message_per_line_and_survives_garbage():
    lines = [json.dumps({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
             json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}), "this is not json", "",
             json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "list_instances", "arguments": {}}})]
    out = io.StringIO()
    assert m.serve(m.Server(runner=Fake()), io.StringIO("\n".join(lines) + "\n"), out) == 0
    replies = [json.loads(x) for x in out.getvalue().splitlines()]
    assert len(replies) == 3 and {r["id"] for r in replies} == {1, 2, None}
    assert next(r for r in replies if r["id"] is None)["error"]["code"] == -32700
    assert all("\n" not in x for x in out.getvalue().splitlines())


def test_the_real_command_answers_over_stdio_and_keeps_stdout_clean(tmp_path):
    msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_instance_kinds", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "plan_instance", "arguments": {"name": "mcp-test", "cloud": "runpod", "gpu": "H100"}}}]
    env = {**__import__("os").environ, "LABAGENT_HOME": str(tmp_path)}
    p = subprocess.run([sys.executable, "-m", "labagent.cli", "mcp"], input="\n".join(json.dumps(x) for x in msgs) + "\n", capture_output=True, text=True,
                       encoding="utf-8", timeout=120, env=env)
    assert p.returncode == 0
    replies = {r["id"]: r for r in (json.loads(x) for x in p.stdout.splitlines())}          # every stdout line is a protocol message
    assert set(replies) == {1, 2, 3, 4}
    assert "create_instance" not in [t["name"] for t in replies[2]["result"]["tools"]]
    kinds = json.loads(replies[3]["result"]["content"][0]["text"])["kinds"]
    assert sorted(x["id"] for x in kinds) == ["container", "vm"]
    plan = json.loads(replies[4]["result"]["content"][0]["text"])
    assert replies[4]["result"]["isError"] is False and plan["plan"]["mode"] == "dry-run" and plan["plan"]["command"] == "create:container"
    assert plan["command"] == "labagent instance create mcp-test --cloud runpod --gpu H100"


def test_allow_rejects_an_unknown_tool_name_and_names_the_renamed_ones():
    p = subprocess.run([sys.executable, "-m", "labagent.cli", "mcp", "--allow", "everything"], input="", capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert p.returncode == 2 and "create, delete" in p.stderr
    p = subprocess.run([sys.executable, "-m", "labagent.cli", "mcp", "--allow", "launch"], input="", capture_output=True, text=True, encoding="utf-8", timeout=60)
    assert p.returncode == 2 and "launch is now create" in p.stderr


def test_app_maps_to_the_app_flag_and_is_checked():
    argv = m.instance_argv("create", {"name": "box", "cloud": "shadeform", "gpu": "L4", "app": "jupyter", "mode": "whole"})
    assert argv[argv.index("--app") + 1] == "jupyter" and "--mode" in argv
    assert "--app" not in m.instance_argv("create", {"name": "box"})
    with pytest.raises(m.ToolError, match="none or jupyter"):
        m.instance_argv("create", {"name": "box", "app": "vscode"})
    with pytest.raises(m.ToolError, match="mig, whole or shared"):
        m.instance_argv("create", {"name": "box", "mode": "ssh"})
