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

| Tool | What it does | Changes anything? |
| --- | --- | --- |
| `list_packs` | The packs; with a pack id, that pack's parameters | no |
| `list_clouds` | GPU clouds and whether each API key is set (never the key) | no |
| `gpu_offers` | Machines for rent right now, cheapest first, with hourly price | no (asks the clouds' price lists) |
| `list_ssh_keys` | Key ids, names and fingerprints in one cloud account | no |
| `status` | What this computer launched and has not destroyed | no |
| `plan_launch` | A dry run: checks the request, lists the steps, returns the command to run by hand | no |
| `job_result` | Whether a launch or destroy started here is still running, and its result | no |
| `launch` | Launches a pack. **Can rent machines and cost money** | yes, off by default |
| `destroy` | Removes what an instance created. Cannot be undone | yes, off by default |

## Turning on launch and destroy

```bash
labagent mcp --allow launch            # or LABAGENT_MCP_ALLOW=launch
labagent mcp --allow launch,destroy
```

Without `--allow` those two tools are not offered at all: the model plans, and you run the command it shows. With it, a launch starts in the
background and returns a job id (a GPU launch takes 10 to 20 minutes); `job_result` reads the result when it is ready.

Keep your client's "ask before running this tool" prompt on for `launch` and `destroy`. Both are marked destructive so a client knows to ask, but the
client decides whether it does. A cloud with no auto-delete bills until `destroy` runs, whoever started the machine.

## What the model can and cannot do

- It never writes a command line. Each tool is one fixed labagent command, and every argument is checked first (a value can never become a flag).
- It cannot set `image`, `profile`, `ssh_key_file` or `keep_on_failure`: the same parameters a remote job may not set.
- It does not see secrets. Lab tokens and passwords are not in the result envelope, the envelope's `secrets` list is dropped, and lines that look like
  a login are removed from error text. Students' logins stay in the files `launch` writes on your computer.
- The safety gates still apply (`LABAGENT_ALLOWED_ACCOUNTS` and the others): the server cannot set them.

Background jobs write their result and log to `~/.labagent/mcp/jobs/` (only you can read the folder).

## Checked, and not checked

Checked on a real install: the protocol handshake, the tool list, `list_packs`, `list_clouds`, live `gpu_offers`, and `plan_launch` for `gpu-notebooks`.
Not checked: a real `launch` or `destroy` started through the server (the job handling is covered by tests with a stand-in process), and clients other
than a scripted one.
