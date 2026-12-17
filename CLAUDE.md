# labagent

Python CLI (Apache-2.0, published on PyPI, maintained by BeCloudReady) that rents GPU instances from several clouds and runs JupyterLab on them. Every command is `labagent <resource> <verb>`: `instance create|list|show|delete|kinds`, `offer list`, `cloud list`, `ssh-key list|add`, plus `mcp`. An instance has a **kind** (`vm` or `container`), and each kind is ordered, idempotent steps run by `labagent/engine.py`. Earlier releases had packs (Databricks, RAG, AML, Azure, Redis), an AWS sandbox engine and a plain-English front end: all removed in 0.4.4; the old top-level commands print what replaced them (`cli.REPLACED`).

Public repo, untrusted PRs. Treat everything committed as public.

## Commands

```bash
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"                 # pytest, build, twine
pytest -q                               # all tests, with fake cloud APIs, no real cloud calls
pytest tests/test_gpu_notebooks.py -q   # one kind
python scripts/check_no_pii.py          # must pass before every push (also run as a test and in CI)
labagent instance kinds [--json]        # vm and container, with their clouds and settings
labagent instance create demo --cloud shadeform --gpu H100 --dry-run
labagent offer list --gpu H100          # GPU machines you can rent now, every cloud with an API key, cheapest first (read only)
labagent instance list                  # instances created from this computer (~/.labagent/instances.json)
```

CI (`.github/workflows/ci.yml`): Python 3.9 and 3.12, `check_no_pii.py`, `pytest -q`. Code must stay Python 3.9 compatible (use `from __future__ import annotations`, `Optional[...]`, `Dict[...]`, no `match`, no `X | Y` at runtime).

## Layout

- `labagent/cli.py`: argparse entry, one subparser per resource. `REPLACED` maps removed commands to their replacements. `labagent/jobs.py`: job documents for a console (`instance create|delete --job FILE`): `JOB_PARAM_DENY`, the name regex, and the refusal of old-format jobs (`pack`, `command`). `labagent/mcp_server.py`: `labagent mcp`, a dependency-free MCP server (stdio) whose tools each run one fixed CLI command as a child process; `create_instance` and `delete_instance` exist only with `--allow create,delete` (`docs/mcp.md`).
- `labagent/envelope.py`: the result contract. One JSON envelope on stdout/`--output`, `status` ok | partial | failed, exit code 0 | 1 | 2, `command` is `create:<kind>` or `delete:<kind>`. Do not change its shape casually: the console consumes it.
- `labagent/engine.py`: `Kind`, `Param`, `Step`, `Context`, `StepError`, `run_steps`, state files. `labagent/kinds/`: `__init__.py` (`all_kinds`, `get`, `for_cloud`, `by_store`), `vm.py` (a VM or bare metal, one JupyterLab per MIG slice), `container.py` (a container cloud such as RunPod or a Nebius Devlab, ONE JupyterLab on the cloud's own URL, nothing installed, never SSHes), `remote.py`, `setup.sh` (the installer run on a VM).
- A kind's `store` (`gpu-notebooks`, `gpu-notebooks-container`) names its state folder `~/.labagent/packs/<store>/` and the cloud tag `labagent:<store>:<name>`. It must never change: instances created by earlier releases are found and deleted by it. `instances.json` keeps writing `pack` (the store) and `class` beside `kind` and `cohort` for older readers.
- `labagent/compute/`: the cloud layer. `providers.py` has `Provider`, `Offer`, `HostSpec`, `Host` and the `PROVIDERS` registry (`shadeform`, `lambda`, `nebius`, `nebius-devlab`, `runpod`); one module per cloud. An `Offer.kind` is `vm`, `baremetal` or `container`. Provider flags decide what a kind may do: `container_only`, `has_ssh`, `builtin_jupyter`, `auto_delete`, `key_registry`. `cli.py` is `cloud list`, `offer list` and `ssh-key list|add`; `keys.py` makes the one shared SSH key.
- `labagent/instances.py`: `~/.labagent/instances.json` (0600, written by `create`, removed by `delete`) behind `instance list|show`, `delete NAME` and the `--cloud/--gpu/--ttl/--notebooks` flags. `labagent/console.py`: terminal colour, step progress and the quiet-by-default output (`-v` shows every detail line); pipes, files and CI always get the full plain output.
- `labagent/spec.py`: instance files (`-f file.yaml`: `kind`, `name`, `cohort`, `params`, `description`). `pack:` and `class:` are refused with the new key named.
- `console/`: the web console (Next.js 16, TypeScript, SQLite), its own project with its own `package.json`, tests (`npm test`, `npm run test:e2e`) and
  CI (`.github/workflows/console.yml`). It runs labagent as a child process on the same machine (`console/lib/worker/`) and ships as one Docker image
  (`console/Dockerfile`, built from the repo root). It is excluded from the PyPI package (`prune console` in `MANIFEST.in`, guarded by `tests/test_packaging.py`).
- `docs/`: `gpu-notebooks.md`, `compute.md`, `launch-files.md`, `job-contract.md`, `state-and-secrets.md`, `mcp.md`. `README.md` is public and SEO-sensitive: keep edits deliberate and short.
- `tests/`: roughly one file per kind, cloud or module. Every test passes fake services or a fake HTTP API: never a real cloud, never a real key.
- If you add a non-Python file that must ship, add its glob to `[tool.setuptools.package-data]` or it will be missing from the wheel (`tests/test_packaging.py` guards this).

## Kind rules (from `engine.py`, enforce on every new or changed kind)

1. Every `Step` that can be re-run safely should have a `check`: cheap, read-only, returns True for "already done". Re-running `create` resumes after failure.
2. Step `run` returns plain, **non-secret** outputs. They go into `ctx.state` and a 0600 JSON file at `~/.labagent/packs/<store>/<name>.json` (`LABAGENT_HOME` overrides). Tokens and passwords live only in `ctx.mem` and the 0600 credentials file.
3. `delete` removes only what `create` made (tags or state). Never widen it to "everything that looks similar".
4. Failure messages from `StepError` are shown as-is, so keep them free of secrets. Unexpected exceptions are reported by class name only on purpose.
5. Tests pass fake `services` into `run_steps`, so new external calls must go through `ctx.services` to stay testable without a cloud.
6. A new kind (a CPU instance, an inference endpoint) is a `Kind` subclass with a new `id` and `store`, one entry in `kinds.all_kinds()`, and `tests/test_<kind>.py`. It needs no new command.
7. `JOB_PARAM_DENY` (`image`, `profile`, `ssh_key_file`, `keep_on_failure`) blocks remote jobs from pointing at the runner's disk or identity. Keep sensitive settings out of job-settable input.

## GPU compute layer

- A new cloud is a `Provider` subclass plus an entry in `PROVIDERS`. Tests drive it with a fake API object passed as `http=` (see `FakeRunpod`, `FakeNebius`, `FakeDevlabs` in `tests/test_runpod.py`, `tests/test_gpu_nebius.py`, `tests/test_nebius_devlab.py`): never a real cloud, never a real key.
- One JupyterLab per container, many (MIG slices) only on a VM or bare metal. Never install a second JupyterLab inside a container: use the cloud's own URL and password.
- A failed create deletes the machine it rented. A cloud with no auto-delete (`auto_delete` False) bills until `labagent instance delete`: say so in what the kind prints.
- API keys: environment variable, then `[cloud]` in `~/.labagent/credentials`, then for some clouds a file in `~/.labagent/keys/` (`docs/compute.md`). One SSH key serves every cloud: `labagent ssh-key add --cloud all --name labagent`.
- Creating an instance rents a real machine and costs money. Do not run a real `instance create` unless the owner asks; use `--dry-run`. Cloud facts in docs are dated: say what was verified on a real machine and what was not (`docs/gpu-notebooks.md` lists the unverified items).

## Safety

Never run `instance create` or `instance delete` against a real cloud account unless the user asks; default to `--dry-run` and fakes. Do not set cloud API keys on the user's behalf.

## Public-repo hygiene

- No organisation-specific values in code, tests, examples or docs: use `example.com`. `scripts/check_no_pii.py` fails on real emails, 12-digit account IDs, UUIDs and key material in tracked or untracked-not-ignored files.
- `tests/test_repo_hygiene.py` asserts `.gitignore` blocks state, tfvars, `.env`, key and credentials filenames and still lets the `*.example.json`, lock files and `secrets_box.py` be tracked. Update its lists when adding such files.
- Notebook passwords returned to a console are sealed to its public key (`secrets_box.py`) and never appear in the envelope in clear.
- Logs go to stderr and contain ids and counts only.

## Releasing

- Bump `__version__` in `labagent/__init__.py` (check the current value and `git tag` first). **Patch bumps only** (0.4.2, 0.4.3, ...), no minor jumps unless the owner says so.
- Merge to `main`, then tag `vX.Y.Z`. The `release` workflow builds, runs `twine check --strict`, checks the tag equals the version, and publishes with PyPI Trusted Publishing (no tokens). Use the manual `testpypi` run first for a dry run. Never publish by hand.
- `labagent/`, `scripts/` and `.github/` changes need maintainer review (CODEOWNERS).

## Working conventions

- Make a backup or work on a branch before large edits. Commits and PRs only when asked. Features land through PRs referencing issues.
- Ask before changing the envelope schema, kind ids, a kind's `store`, or `REPLACED`: they are public interfaces.

## Known gaps (check the README and docs for the current state)

GPU layer: Shadeform VMs were launched for real; RunPod pod creation and SSH were verified, but RunPod's Jupyter login with labagent's password, a Lambda launch and a Nebius Devlab reaching RUNNING are not.
