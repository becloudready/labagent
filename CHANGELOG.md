# Changelog

## Unreleased

- Fix: a rerun of `labagent instance create NAME` could turn an existing machine into another one. A VM made with `--app jupyter --mode whole
  --ttl 2h`, created again with fewer flags, was resumed as a plain VM (it reported "nothing installed" while JupyterLab still ran on it) and
  its record lost the TTL. Now a rerun reuses the settings the first create saved, and one that changes the cloud, GPU, vendor, region, os, app,
  mode, notebooks or TTL of a machine that was already rented is refused before anything runs, with the delete command to use instead. Before
  anything is rented, new settings still simply apply.
- `labagent instance delete --all` and `--expired`: delete every instance created from this machine, or only those whose `--ttl` has run out
  (by at least `--grace`, default 10m), on any cloud. `--cloud` and `--cohort` narrow the selection. Without `--apply` it only lists what it
  would delete; `--apply` asks first on a terminal and needs `--yes` without one (cron). Each instance goes through the same delete as
  `delete NAME`; one failure does not stop the rest, and the exit code is 1 if any failed. Not offered over MCP: an agent still deletes one
  named instance at a time. It sees only `~/.labagent/instances.json`, not instances made on another machine or in the console.
- **Changed default:** `labagent instance create` on a VM cloud now rents the GPU VM and prints its ssh command, with nothing installed.
  JupyterLab is opt-in with `--app jupyter` (`app: jupyter` in an instance file or job). `--mode` and `--notebooks` apply only with it.
  Instance files and scripts that expect JupyterLab must add `app: jupyter`; the web console now sends it. Container clouds (RunPod,
  Nebius Devlab) are unchanged: they are always the cloud's own JupyterLab.
- New cloud: JarvisLabs (`--cloud jarvislabs`, key `JL_API_KEY`). Offers for VMs and containers in India, SSH keys, and VM launch with the `vm` kind.
  Not yet verified on a live account; `--cloud auto` does not pick it. Accounts billed in INR are refused (labagent shows US dollars only).

## 0.4.6

- Docs and metadata: new homepage labagent.dev, repo moved to labagent-dev.
