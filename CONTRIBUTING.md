# Contributing

- Fork, branch, open a PR. CI runs unit tests against fake cloud APIs. It has no secrets and never touches a real cloud.
- Add a cloud: a `Provider` subclass in `labagent/compute/` plus an entry in `PROVIDERS`, with a test that drives it through a fake API (`http=`).
- Add a kind of instance: a `Kind` subclass in `labagent/kinds/` with its own `id` and `store`, one entry in `kinds.all_kinds()`, and a test file.
- Do not add organisation-specific values (account IDs, names, domains) to code or examples. Use `example.com`.
- Run `python scripts/check_no_pii.py` and `pytest` before pushing.
- Changes under `labagent/`, `scripts/` and `.github/` need a maintainer review (see CODEOWNERS).

## Releasing (maintainers)

1. Bump `__version__` in `labagent/__init__.py` and update the changelog notes in the PR.
2. Merge, then tag `vX.Y.Z` on `main`. The `release` workflow builds, runs `twine check --strict`, verifies the tag matches
   the version and publishes to PyPI via Trusted Publishing (no tokens). Use the manual run with `testpypi` first for a dry run.
3. One-time: on pypi.org add a (pending) publisher for `labagent-dev/labagent`, workflow `release.yml`, environment `pypi`.
