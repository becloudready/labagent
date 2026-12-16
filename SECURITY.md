# Security

`labagent` deletes cloud resources and handles credentials. Please report vulnerabilities privately through
GitHub's "Report a vulnerability" (Security tab), not in a public issue.

## Design guarantees (and how they are tested)

- Destructive actions are plan-then-apply with an integrity hash (`tests/test_plan.py`, `tests/test_sweep_moto.py`).
- Account allow-list is mandatory (`test_account_guard`, `test_empty_allowlist_refuses`).
- Passwords are only emitted RSA-OAEP encrypted (`tests/test_iam_ops.py`) and never enter Terraform state (the module declares no login profile; `tests/test_tf_wrapper.py`).
- State lives in a private, versioned, KMS-encrypted S3 bucket created by the packaged `state_backend` module (`labagent bootstrap-path`); no backend values are committed.
- Logs contain no emails (`test_logs_contain_no_emails`). The repo contains no PII or secrets (`scripts/check_no_pii.py`).

## Operating it safely

- Run it from a private repo using GitHub OIDC (see `examples/aws-runner/`). Never from a public repo: run logs are public.
- Pin the commit you run (`LABAGENT_SHA`) and move the pin by reviewed PR.
- Use a dedicated AWS account for labs. Use separate read-only and write roles.
- Never commit rosters, credentials, Terraform state or job/result files. `.gitignore` blocks the common names.

## The web console (console/)

- One machine holds the console, labagent and every cloud key you give it. Use keys made for labs, with spending limits, and the account allow-lists above.
- The container runs as an unprivileged user with a read-only root filesystem, no capabilities and `no-new-privileges`. Its port is bound to
  `127.0.0.1`; reach it through HTTPS (Caddy profile or a tunnel) and set `PUBLIC_URL` to that address.
- labagent runs with an allow-listed environment: cloud logins and `LABAGENT_*` only. The console's session key, the private key that opens stored
  logins and the admin password are never passed to it (`console/tests/worker.test.ts`).
- Stored logins are RSA-OAEP ciphertext; the key pair is made on first start in `/data/keys` (0600). Back up the volume: losing the private key
  loses every stored login. `./labagent-console backup DIR` writes a tar that is as sensitive as the keys themselves.
- Stop with `./labagent-console down`: it destroys every lab first. Deleting the machine or the volume first leaves rented machines billing.
