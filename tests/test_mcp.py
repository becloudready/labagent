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
    only_launch = names(m.Server(allow=("launch",), runner=Fake()))
    assert "launch" in only_launch and "stop_job" in only_launch and "destroy" not in only_launch and "run_job" not in only_launch
    assert "stop_job" not in names(ro)                                    # nothing can be started read-only, so there is nothing to stop
    assert set(names(m.Server(allow=("destroy", "launch"), runner=Fake()))) >= {"launch", "destroy"}
    everything = names(m.Server(allow=("all",), runner=Fake()))
    assert len(everything) == len(m.TOOLS) and set(m.TOOL_GROUP.values()) == set(m.GROUPS)
    for t in m.TOOLS:
        assert t["inputSchema"]["additionalProperties"] is False and hasattr(m.Server, "tool_" + t["name"])
        assert t["annotations"]["readOnlyHint"] is (t["name"] not in m.GATED + ("stop_job",))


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

    def spawn(argv, log):
        started.append((argv, __import__("pathlib").Path(argv[argv.index("--output") + 1])))          # the full command, and where it writes its result
        return Proc()

    s = m.Server(allow=("launch", "destroy"), runner=Fake(), spawn=spawn)
    doc, err = call(s, "launch", {"pack": "gpu-notebooks", "name": "class-1", "params": {"hours": 2}})
    assert not err and doc["state"] == "running" and started[0][0][:6] == ["launch", "gpu-notebooks", "--name", "class-1", "--param", "hours=2"]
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
    assert started[1][0][:4] == ["destroy", "gpu-notebooks", "--name", "class-1"]
    s.jobs[doc["job_id"]].code = 2
    assert call(s, "job_result", {"job_id": doc["job_id"]})[0]["state"] == "failed"
    listed = call(s, "list_jobs")[0]["jobs"]
    assert {j["job_id"]: j["state"] for j in listed} == {job: "finished", doc["job_id"]: "failed"} and all(j["command"].startswith("labagent ") for j in listed)
    # another server (a restart) knows the finished job from its file, and says "unknown" for one with no result
    assert call(m.Server(runner=Fake()), "job_result", {"job_id": job})[0]["state"] == "finished"
    assert call(m.Server(runner=Fake()), "job_result", {"job_id": doc["job_id"]})[0]["state"] == "unknown"


def test_destroy_needs_the_name_twice(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    started = []
    s = m.Server(allow=("destroy",), runner=Fake(), spawn=lambda argv, out: started.append(argv) or Proc())
    doc, err = call(s, "destroy", {"pack": "gpu-notebooks", "name": "class-1", "confirm_name": "class-2"})
    assert err and started == []
    assert call(s, "destroy", {"name": "class-1"})[1] and started == []                       # no confirmation at all
    doc, err = call(s, "destroy", {"name": "class-1", "confirm_name": "class-1"})             # by name alone: labagent remembers the pack
    assert not err and started[0][:2] == ["destroy", "class-1"] and doc["command"] == "labagent destroy class-1"
    f = tmp_path / "lab.yaml"
    f.write_text("pack: gpu-notebooks\nname: from-file\n", encoding="utf-8")
    assert call(s, "destroy", {"file": str(f), "confirm_name": "something-else"})[1] and len(started) == 1
    doc, err = call(s, "destroy", {"file": str(f), "confirm_name": "from-file"})              # with a file, the name to repeat is the one inside it
    assert not err and started[1][:3] == ["destroy", "-f", str(f.resolve())]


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
    assert p.returncode == 2 and "launch, destroy, keys, jobs, local or all" in p.stderr


# ---- the rest of the command line: a cohort, launch files, keys, job documents, the local lab, datasets ----
def test_a_launch_can_name_a_cohort_or_come_from_a_file(tmp_path):
    f = Fake()
    doc, err = call(m.Server(runner=f), "plan_launch", {"pack": "gpu-notebooks", "name": "c1", "cohort": "Fall workshop: day 1"})
    assert not err and f.calls[0] == ["launch", "gpu-notebooks", "--name", "c1", "--cohort", "Fall workshop: day 1", "--dry-run", "--json"]
    assert "--cohort 'Fall workshop: day 1'" in doc["command"]
    lab = tmp_path / "lab.yaml"
    lab.write_text("pack: gpu-notebooks\nname: from-file\n", encoding="utf-8")
    call(m.Server(runner=f), "plan_launch", {"file": str(lab), "ttl": "2h"})
    assert f.calls[1] == ["launch", "-f", str(lab.resolve()), "--ttl", "2h", "--dry-run", "--json"]
    for bad in ({"file": "-f"}, {"file": str(tmp_path / "x.txt")}, {"pack": "gpu-notebooks", "name": "c1", "cohort": "--name=x"}, {"name": "c1"}, {}):
        assert call(m.Server(runner=f), "plan_launch", bad)[1]
    assert len(f.calls) == 2


def test_ssh_key_add_needs_its_group_and_never_takes_a_file():
    f = Fake()
    assert m.Server(runner=f).handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "ssh_key_add", "arguments": {"cloud": "all", "name": "labagent"}}})["error"]
    s = m.Server(allow=("keys",), runner=f)
    assert not call(s, "ssh_key_add", {"cloud": "all", "name": "labagent console"})[1]
    assert f.calls == [["compute", "ssh-key-add", "--json", "--cloud", "all", "--name", "labagent console"]]
    assert call(s, "ssh_key_add", {"cloud": "all", "name": "x", "file": "/tmp/k"})[1] and call(s, "ssh_key_add", {"cloud": "all", "name": "--file"})[1]


def test_job_documents_only_look_unless_jobs_are_allowed(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    started = []

    def spawn(argv, log):
        started.append(argv)
        return Proc()

    ro = m.Server(runner=Fake(), spawn=spawn)
    assert set(call(ro, "list_job_commands")[0]["commands"]) >= {"audit", "sweep", "provision", "cleanup"}
    roster = [{"learner_id": "u1", "username": "student-one"}]
    doc, err = call(ro, "plan_job", {"job": {"command": "sweep", "mode": "plan", "cohort": {"id": "c1", "created_date": "01-jan-2026"}, "learners": roster}})
    assert not err and doc["command"] == "labagent run --job '<sweep, mode plan>'" and "student-one" not in json.dumps(doc)       # nothing from the roster in what is shown
    job_file = tmp_path / "mcp" / "jobs" / f"{doc['job_id']}.job.json"
    assert started[0] == ["run", "--job", str(job_file), "--output", str(job_file.with_name(doc["job_id"] + ".json"))]
    assert json.loads(job_file.read_text())["learners"] == roster and oct(job_file.stat().st_mode & 0o777) == "0o600"
    # everything that changes an account is refused by plan_job, and run_job does not exist without --allow jobs
    for job in ({"command": "sweep", "mode": "apply"}, {"command": "sweep"}, {"command": "provision"}, {"command": "reset"}, {"command": "offboard"},
                {"command": "cleanup", "mode": "apply"}, {"command": "launch", "pack": "aml", "name": "x"}, {"command": "rm -rf"}, {"mode": "plan"}):
        assert call(ro, "plan_job", {"job": job})[1]
    assert len(started) == 1
    assert ro.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "run_job", "arguments": {"job": {"command": "reset"}}}})["error"]

    rw = m.Server(allow=("jobs",), runner=Fake(), spawn=spawn)
    assert call(rw, "run_job", {"job": {"command": "sweep", "mode": "apply"}, "plan_from_job": doc["job_id"]})[1]      # the plan job has not finished: no plan yet
    job_file.with_name(doc["job_id"] + ".json").write_text(json.dumps({"status": "ok", "plan": {"id": "p1", "hash": "abc", "items": [{"id": "i-1"}]}}))
    applied, err = call(rw, "run_job", {"job": {"command": "sweep", "mode": "apply"}, "plan_from_job": doc["job_id"]})
    assert not err
    sent = json.loads((tmp_path / "mcp" / "jobs" / f"{applied['job_id']}.job.json").read_text())
    assert sent["plan"]["id"] == "p1" and sent["approved_hash"] == "abc"                       # exactly the plan that was shown, by its hash
    assert call(rw, "run_job", {"job": {"command": "destroy", "pack": "aml", "name": "x"}})[1]                          # packs go through their own tools
    # the roster file is removed once the run has ended
    rw.jobs[applied["job_id"]].code = 0
    (tmp_path / "mcp" / "jobs" / f"{applied['job_id']}.json").write_text(json.dumps({"status": "ok", "secrets": [{"ciphertext": "x"}]}))
    done = call(rw, "job_result", {"job_id": applied["job_id"]})[0]
    assert done["state"] == "finished" and done["result"]["secrets"] == "1 sealed item(s), not shown here" and done["result_file"].endswith(".json")
    assert not (tmp_path / "mcp" / "jobs" / f"{applied['job_id']}.job.json").exists()


def test_the_local_lab_and_datasets_need_the_local_group_and_safe_paths(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    f, started = Fake(out="created 12 files"), []
    s = m.Server(allow=("local",), runner=f, spawn=lambda argv, log: started.append(argv) or Proc())
    lab = str(tmp_path / "lab")
    assert not call(s, "rag_init", {"dir": lab, "solutions": True})[1] and f.calls[0] == ["rag", "init", "--dir", str((tmp_path / "lab").resolve()), "--solutions"]
    assert call(s, "rag_destroy", {"dir": lab, "confirm_dir": lab + "x"})[1] and call(s, "rag_destroy", {"dir": lab})[1] and len(f.calls) == 1
    assert not call(s, "rag_destroy", {"dir": lab, "confirm_dir": lab})[1] and f.calls[1][:2] == ["rag", "destroy"] and f.calls[1][-1] == "--yes"
    for bad in ({"dir": "--force"}, {"dir": "a\nb"}, {"dir": lab, "force": "yes"}, {}):
        assert call(s, "rag_init", bad)[1]
    doc, err = call(s, "rag_serve", {"what": "playground", "dir": lab, "port": 8600})
    assert not err and started[0] == ["rag", "playground", "--dir", str((tmp_path / "lab").resolve()), "--port", "8600"]
    assert call(s, "rag_serve", {"what": "ide", "dir": lab, "port": 80})[1] and call(s, "rag_serve", {"what": "shell", "dir": lab})[1]
    f.out = {"file": "x.tar", "chunks": 3}
    assert not call(s, "dataset_build", {"chunks": str(tmp_path / "c.jsonl"), "name": "sec", "version": "2026.12", "out": str(tmp_path / "out")})[1]
    assert f.calls[-1][:2] == ["dataset", "--chunks"] and f.calls[-1][-2:] == ["--out", str((tmp_path / "out").resolve())]
    assert call(s, "dataset_build", {"name": "sec", "version": "1", "out": str(tmp_path)})[1]                           # neither chunks nor tables
    assert call(s, "dataset_build", {"chunks": "a", "tables": "b", "name": "sec", "version": "1", "out": str(tmp_path)})[1]


def test_stop_job_interrupts_only_what_this_server_started(tmp_path, monkeypatch):
    monkeypatch.setenv("LABAGENT_HOME", str(tmp_path))
    sent = []

    class Live(Proc):
        pid = 999999

        def send_signal(self, sig):
            sent.append(sig)

    monkeypatch.setattr(m.os, "killpg", lambda pid, sig: sent.append((pid, sig)))
    s = m.Server(allow=("launch",), runner=Fake(), spawn=lambda argv, log: Live())
    job = call(s, "launch", {"pack": "gpu-notebooks", "name": "c1"})[0]["job_id"]
    assert call(s, "job_result", {"job_id": job})[0]["state"] == "running"
    assert call(s, "stop_job", {"job_id": job})[0]["state"] == "stopping" and sent == [(999999, m.signal.SIGINT)]         # Ctrl-C, so the launch cleans up
    s.jobs[job].code = 130
    assert "already ended" in call(s, "stop_job", {"job_id": job})[0]["note"] and len(sent) == 1
    assert call(m.Server(allow=("launch",), runner=Fake()), "stop_job", {"job_id": job})[1]                              # another server did not start it


def test_the_real_command_runs_a_local_only_tool_end_to_end(tmp_path):
    lab = tmp_path / "lab"
    msgs = [{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "rag_init", "arguments": {"dir": str(lab)}}},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "list_job_commands", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "terraform_state_backend_path", "arguments": {}}}]
    p = subprocess.run([sys.executable, "-m", "labagent.cli", "mcp", "--allow", "local"], input="\n".join(json.dumps(x) for x in msgs) + "\n",
                       capture_output=True, text=True, encoding="utf-8", timeout=120)
    replies = {r["id"]: r for r in (json.loads(x) for x in p.stdout.splitlines())}
    assert replies[2]["result"]["isError"] is False and (lab / "README.md").is_file() and (lab / ".env").is_file()
    assert "sweep" in json.loads(replies[3]["result"]["content"][0]["text"])["commands"]
    assert json.loads(replies[4]["result"]["content"][0]["text"])["path"].endswith("state_backend")
