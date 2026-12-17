# Job and result contract

A console (or any system that runs labagent for someone else) creates and deletes instances through two JSON documents:

```bash
labagent instance create --job job.json --output result.json
labagent instance delete --job job.json --output result.json
```

The verb comes from the command, not from the job. The job may also be YAML when its name ends in `.yaml` or `.yml`: it reads exactly as the same JSON
would (a number stays a number, nothing is expanded), with three guards: no aliases (`*name`), no repeated keys, and `007` or `0x10` stay text. The
result is always JSON.

## Job (console to labagent)

| Field | Type | Notes |
|---|---|---|
| `run_id` | string | Echoed back in the result |
| `kind` | `vm` or `container` | Optional: without it, `params.cloud` decides (`runpod` and `nebius-devlab` are containers, the rest VMs) |
| `name` | string | The instance name: `[a-z0-9-]`, 31 characters at most, not starting with a dash |
| `params` | object | The kind's settings (`labagent instance kinds --json` lists them). `image`, `profile`, `ssh_key_file` and `keep_on_failure` are refused: `ssh_key_file` would point labagent at a file on the machine that runs the job, `keep_on_failure` would leave a billed VM running. The runner's owner sets the key file with `LABAGENT_SSH_KEY_FILE` |
| `mode` | `dry-run` | Optional: list the steps, rent nothing |
| `secrets_pubkey_pem` | PEM | Optional RSA public key. Notebook passwords are returned only encrypted to it (RSA-OAEP, SHA-256) |
| `meta` | object | Optional, ignored by labagent: for the console's own bookkeeping |

A job written for an earlier release (with `pack` or `command`) is refused with a message that says what to change.

## Result (labagent to console)

```json
{
  "run_id": "...", "command": "create:vm", "mode": "apply", "cohort": "class-1",
  "status": "ok | partial | failed",
  "summary": {"outputs": {}, "cleanup": {}}, "items": [{"step": "host", "title": "...", "state": "done | skipped | planned | failed"}],
  "pending": [], "unattributed": [], "warnings": [], "plan": null,
  "secrets": [{"user": "lab-01", "kind": "ide_password", "ciphertext": "base64"}],
  "error": null
}
```

`command` is `create:<kind>` or `delete:<kind>`. `secrets[]` holds one entry per notebook, encrypted to `secrets_pubkey_pem` (also when the create
fails part way, so passwords already handed out are not lost). `summary.outputs` carries URLs, the host, the price and the planned end only. When a
create fails, `summary.outputs` still carries what was learned before it failed (which SSH key was used and whether it matched, and `auto_delete`:
`false` when the cloud, such as Lambda or Nebius, will not delete the VM by itself, so only `delete` stops the billing), and `summary.cleanup` says
what was done about anything billable the create had rented: `{"action": "deleted" | "kept" | "nothing" | "failed", "host_id": "...", "detail": "..."}`.
A caller treats `failed` as an alarm: a VM may still be running.

Exit code: 0 ok, 1 partial (something is `pending` or `failed`: re-run), 2 failed (nothing was done or the input was refused).

## Rules the engine enforces

- `delete` removes only what `create` made: the machine is found by its id and its labagent tag, never by name alone.
- Passwords exist in plaintext only inside the process and in the 0600 credentials file on the machine that ran it, and leave it only as ciphertext.
- Logs (stderr) carry ids and counts only.
