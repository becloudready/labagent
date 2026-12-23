# labagent as an MCP server

`labagent mcp` lets an AI client (Claude Code, Claude Desktop, or anything else that speaks the
[Model Context Protocol](https://modelcontextprotocol.io)) use labagent as a set of tools: it can look up GPU prices, plan an instance, and, only if
you switch that on, create and delete instances. The AI client is the agent; labagent stays the thing that does the work.
Used this way, labagent gives an agent a GPU sandbox: a whole GPU machine in your own cloud account that it can start, use and delete.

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
| `list_instance_kinds` | `vm` and `container`; with a kind, its settings | no |
| `list_clouds` | GPU clouds and whether each API key is set (never the key) | no |
| `list_offers` | Machines for rent right now, cheapest first, with hourly price | no (asks the clouds' price lists) |
| `list_ssh_keys` | Key ids, names and fingerprints in one cloud account | no |
| `list_instances` | What this computer created and has not deleted | no |
| `show_instance` | One instance: kind, cloud, address, URLs, price, planned end (no passwords) | no |
| `plan_instance` | A dry run: checks the request, lists the steps, returns the command to run by hand | no |
| `job_result` | Whether a create or delete started here is still running, and its result | no |
| `create_instance` | Creates an instance. **Rents a machine and costs money** | yes, off by default |
| `delete_instance` | Deletes an instance and everything on it. Cannot be undone | yes, off by default |

Each tool runs one command: `instance kinds`, `cloud list`, `offer list`, `ssh-key list`, `instance list`, `instance show`, `instance create --dry-run`,
`instance create`, `instance delete`.

## Turning on create and delete

```bash
labagent mcp --allow create            # or LABAGENT_MCP_ALLOW=create
labagent mcp --allow create,delete
```

Without `--allow` those two tools are not offered at all: the model plans, and you run the command it shows. With it, a create starts in the
background and returns a job id (a GPU instance takes 10 to 20 minutes); `job_result` reads the result when it is ready.

Keep your client's "ask before running this tool" prompt on for `create_instance` and `delete_instance`. Both are marked destructive so a client knows to ask, but the
client decides whether it does. A cloud with no auto-delete bills until `delete_instance` (or `labagent instance delete`) runs, whoever started the machine.

The names of earlier releases (`--allow launch,destroy`) are refused with the new ones named.

## What the model can and cannot do

- It never writes a command line. Each tool is one fixed labagent command, and every argument is checked first (a value can never become a flag).
- It cannot set `image`, `profile`, `ssh_key_file` or `keep_on_failure`: the same settings a remote job may not set.
- It does not see secrets. Notebook tokens and passwords are not in the result envelope, the envelope's `secrets` list is dropped, and lines that look
  like a login are removed from error text. The logins stay in the files `create` writes on your computer.
- `delete_instance` needs the name twice (`name` and `confirm_name`).

Background jobs write their result and log to `~/.labagent/mcp/jobs/` (only you can read the folder).

## Checked, and not checked

Checked on a real install with 0.4.3 (tool names of that release): the protocol handshake, the tool list, the pack list, `list_clouds`, live offers, and a
planned launch for a VM. With 0.4.4 only the tests and a scripted client have run the renamed tools.
Not checked: a real create or delete started through the server (the job handling is covered by tests with a stand-in process), and clients other
than a scripted one.
