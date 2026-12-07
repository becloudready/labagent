# labagent as an MCP server

`labagent mcp` lets an AI client (Claude Code, Claude Desktop, or anything else that speaks the
[Model Context Protocol](https://modelcontextprotocol.io)) use labagent as a set of tools: it can look up packs and GPU prices, plan a launch, and, only if
you switch that on, launch and destroy. The AI client is the agent; labagent stays the thing that does the work.

It is different from the plain-English front end (`labagent "deploy rag-tutorial"`), which turns one sentence into one command with a small local model.
An MCP client can take several steps, read each result and decide the next one.

## Start it

You do not run it by hand: the client starts it. It needs no extra package.

```bash
# Claude Code
claude mcp add labagent -- labagent mcp
```

For a client configured with a JSON file:

```json
{ "mcpServers": { "labagent": { "command": "labagent", "args": ["mcp"] } } }
```

If `labagent` is not on the client's PATH, give the full path to it (for example the one inside your virtual environment).
API keys are read the usual way (`docs/compute.md`): the server holds none of its own.

## Tools

Always there (they only look):

| Tool | What it does |
| --- | --- |
| `list_packs` | The packs; with a pack id, that pack's parameters |
| `list_clouds` | GPU clouds and whether each API key is set (never the key) |
| `gpu_offers` | Machines for rent right now, cheapest first, with hourly price (asks the clouds' price lists) |
| `list_ssh_keys` | Key ids, names and fingerprints in one cloud account |
| `status` | What this computer launched and has not destroyed |
| `plan_launch` | A dry run: checks the request, lists the steps, returns the command to run by hand |
| `list_job_commands` | The commands a job document can carry (the AWS cohort engine) |
| `plan_job` | A job document that only looks: `inventory`, `audit`, `sweep` or `cleanup` with mode `plan`, `provision` with mode `dry-run` |
| `job_result`, `list_jobs` | Progress and result of what was started in the background |
| `terraform_state_backend_path` | Where the packaged state-backend module is |

Off until you allow their group:

| Group | Tools | What they can do |
| --- | --- | --- |
| `launch` | `launch` | Launch a pack. **Can rent machines and cost money** |
| `destroy` | `destroy` | Remove what an instance created. Cannot be undone |
| `keys` | `ssh_key_add` | Make labagent's SSH key if missing and add its public half to a cloud account |
| `jobs` | `run_job` | Job documents that **change an AWS account**: `provision`, `reset`, `offboard`, and `sweep` or `cleanup` with mode `apply` (deletes what the plan lists) |
| `local` | `rag_init`, `rag_destroy`, `rag_serve`, `dataset_build` | The local RAG lab and dataset snapshots: write, delete and serve folders on this computer |

`stop_job` appears as soon as any group is on: it interrupts a background job the way Ctrl-C would (an interrupted launch deletes what it rented).

`launch`, `plan_launch` and `destroy` take a pack and a name, or a launch file (`file`, see [launch-files.md](launch-files.md)); `destroy` also takes
a name alone. `cohort` names the cohort a machine is for.

## Turning groups on

```bash
labagent mcp --allow launch                 # or LABAGENT_MCP_ALLOW=launch
labagent mcp --allow launch,destroy
labagent mcp --allow all                    # launch, destroy, keys, jobs, local
```

A tool whose group is off is not offered at all: the model plans, and you run the command it shows. Anything that takes minutes starts in the
background and returns a job id (a GPU launch takes 10 to 20 minutes); `job_result` reads the result when it is ready.

Keep your client's "ask before running this tool" prompt on for these tools. They are marked destructive so a client knows to ask, but the client
decides whether it does. A cloud with no auto-delete bills until `destroy` runs, whoever started the machine.

To apply a plan, `run_job` takes `plan_from_job`: the id of the `plan_job` whose plan the person was shown. Exactly that plan is applied, by its hash.

Not here, on purpose: the plain-English front end (`labagent "..."`), because the client is already the model.

## What the model can and cannot do

- It never writes a command line. Each tool is one fixed labagent command, and every argument is checked first (a value can never become a flag).
- It cannot set `image`, `profile`, `ssh_key_file` or `keep_on_failure`: the same parameters a remote job may not set. A launch file on your disk may set them, as it can on the command line, so only point the model at launch files you wrote.
- A job document's roster is written to a file only you can read, is never echoed back, and is deleted when the run ends. Passwords in a result stay encrypted in the result file.
- It does not see secrets. Lab tokens and passwords are not in the result envelope, the envelope's `secrets` list is dropped, and lines that look like
  a login are removed from error text. Students' logins stay in the files `launch` writes on your computer.
- The safety gates still apply (`LABAGENT_ALLOWED_ACCOUNTS` and the others): the server cannot set them.

Background jobs write their result and log to `~/.labagent/mcp/jobs/` (only you can read the folder).

## Checked, and not checked

Checked on a real install: the protocol handshake, the tool list, `list_packs`, `list_clouds`, live `gpu_offers`, `plan_launch` for `gpu-notebooks`
(by pack and from a launch file), `rag_init`, `list_job_commands` and `terraform_state_backend_path`.
Not checked: a real `launch`, `destroy`, `ssh_key_add` or `run_job` started through the server, `plan_job` against a real AWS account, and
`rag_serve` (their handling is covered by tests with a stand-in process). Clients other than a scripted one and Claude Code are untested.
