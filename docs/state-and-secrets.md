# State and secrets

Everything labagent keeps is under `~/.labagent` (`LABAGENT_HOME` overrides it). Files that hold anything sensitive are created 0600.

| What | Where | Holds secrets? |
|---|---|---|
| The instance record behind `instance list` and `delete NAME` | `instances.json` | No: name, kind, cloud, settings, created time, TTL, cohort |
| Each instance's state: cloud, host id, address, URLs, price, planned end | `packs/<store>/<name>.json` | No |
| Notebook logins (token or password per notebook) | `packs/<store>/<name>-credentials.csv` | **Yes**, 0600 |
| Cloud API keys | environment, `credentials` (`[cloud]` sections), or for some clouds `keys/<cloud>_api_key` | **Yes**: keep them 0600 |
| The shared SSH key (`ssh-key add --cloud all`) | `keys/labagent_ed25519` | **Yes**, 0600 |
| MCP background jobs | `mcp/jobs/` | No (results without secrets), folder 0700 |

`<store>` is `gpu-notebooks` for a `vm` instance and `gpu-notebooks-container` for a `container`: the folder names of earlier releases, kept so that
an instance created by an earlier release can still be listed and deleted.

## What never holds a secret

- State files, `instances.json`, the result envelope, logs (stderr) and error messages. Unexpected errors are reported by class name only, because
  their text could carry a token.
- The cloud tag on a machine: `labagent:<store>:<name>`.

## Notebook passwords for a console

When a console runs labagent, it passes its RSA public key in the job (`secrets_pubkey_pem`). Each notebook password comes back only as RSA-OAEP
(SHA-256) ciphertext in `secrets[]` (see [job-contract.md](job-contract.md)). Plaintext exists only inside the labagent process and in the 0600
credentials file on the machine that ran it. `instance delete` removes the credentials file with the machine.
