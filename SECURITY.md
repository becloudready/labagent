# Security

`labagent` rents and deletes cloud machines and handles cloud API keys and notebook passwords. Please report vulnerabilities privately through
GitHub's "Report a vulnerability" (Secu## Design guarantees (and how they are tested)

- `delete` removes only what `create` made: the machine is found by its id and its `labagent:<kind store>:<name>` tag, never by a name alone (`tests/test_gpu_notebooks.py`).
- Notebook tokens and passwords never enter state files, the result envelope, logs or error messages; a console gets them only RSA-OAEP encrypted to its own key (`tests/test_jobs.py`, `tests/test_gpu_notebooks.py`).
- A remote job cannot point labagent at a file on the runner or at another identity (`JOB_PARAM_DENY`, `tests/test_jobs.py`).
- The MCP server is read-only unless started with `--allow create,delete`; every tool runs one fixed command and no argument can become a flag (`tests/test_mcp.py`).
- The repo contains no PII or secrets (`scripts/check_no_pii.py`).

## Operating it safely

- Use cloud API keys made for labs, with spending limits. Never commit credentials, state files or job/result files: `.gitignore` blocks the common names.
- Some clouds never delete a machine for you: it bills until `labagent instance delete`. Check `labagent instance list` after every session.

tignore` blocks the common names.

## The web console (console/)

- One machine holds the console, labagent and every cloud key you give it. Use keys made for labs, with spending limits.
- The container runs as an unprivileged user with a read-only root filesystem, no capabilities and `no-new-privileges`. Its port is bound to
  `127.0.0.1`; reach it through HTTPS (Caddy profile or a tunnel) and set `PUBLIC_URL` to that address.
- labagent runs with an allow-listed environment: cloud logins and `LABAGENT_*` only. The console's session key, the private key that opens stored
  logins and the admin password are never passed to it (`console/tests/worker.test.ts`).
- Stored logins are RSA-OAEP ciphertext; the key pair is made on first start in `/data/keys` (0600). Back up the volume: losing the private key
  loses every stored login. `./labagent-console backup DIR` writes a tar that is as sensitive as the keys themselves.
- Stop with `./labagent-console down`: it deletes every instance first. Deleting the machine or the volume first leaves rented machines billing.
