# Changelog

## Unreleased

- **Changed default:** `labagent instance create` on a VM cloud now rents the GPU VM and prints its ssh command, with nothing installed.
  JupyterLab is opt-in with `--app jupyter` (`app: jupyter` in an instance file or job). `--mode` and `--notebooks` apply only with it.
  Instance files and scripts that expect JupyterLab must add `app: jupyter`; the web console now sends it. Container clouds (RunPod,
  Nebius Devlab) are unchanged: they are always the cloud's own JupyterLab.
- New cloud: JarvisLabs (`--cloud jarvislabs`, key `JL_API_KEY`). Offers for VMs and containers in India, SSH keys, and VM launch with the `vm` kind.
  Not yet verified on a live account; `--cloud auto` does not pick it. Accounts billed in INR are refused (labagent shows US dollars only).

## 0.4.6

- Docs and metadata: new homepage labagent.dev, repo moved to labagent-dev.
