# labagent

Open-source CLI to launch GPU sandbox on any cloud.

[![PyPI](https://img.shields.io/pypi/v/labagent)](https://pypi.org/project/labagent/)
[![Python](https://img.shields.io/pypi/pyversions/labagent)](https://pypi.org/project/labagent/)
[![CI](https://github.com/labagent-dev/labagent/actions/workflows/ci.yml/badge.svg)](https://github.com/labagent-dev/labagent/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Your compute. Your clouds. One command.**

labagent launches GPUs in your own cloud accounts, with your keys, and deletes them when you're done. Move to another cloud by changing one flag. No platform to run, no lock-in.

**GPU clouds:** [plug in your API](https://labagent.dev/providers) and labagent developers can launch on you with the same command.

labagent finds the GPUs you can launch right now across clouds, rents the cheapest one that fits, and gives you JupyterLab or SSH. When you're done, one command deletes everything it created, so billing stops.

- One CLI for RunPod, Lambda, Nebius, Shadeform, JarvisLabs, AWS, Azure and Google Cloud
- Live GPU availability and prices from every cloud you have a key for, cheapest first
- One SSH key for every cloud
- Auto-delete timer (`--ttl`) on Shadeform, AWS and Google Cloud, so a forgotten GPU doesn't run all weekend. On RunPod, Lambda, Nebius and Azure it sets a planned end and you run `labagent instance delete`
- Split one H100 into up to 7 isolated GPUs with MIG
- JSON output and an MCP server, so an AI agent can launch a GPU sandbox and delete it when the job is done

Free and open source (Apache-2.0).

## Install 
Mac
```bash
brew install pipx && pipx ensurepath
pipx install labagent
```
Windows
```powershell
# Install prerequisites & labagent
winget install Python.Python.3.14
Invoke-WebRequest -Uri https://bootstrap.pypa.io/get-pip.py -OutFile get-pip.py
python get-pip.py
```
Linux
```bash
pip install labagent
```
## Use
```bash
labagent offer list --gpu H100                                     # what you can rent right now, every cloud with an API key, cheapest first
labagent ssh-key add --cloud all --name labagent                   # one-time: one SSH key for every cloud
labagent instance create demo --cloud shadeform --gpu H100 --ttl 2h   # a GPU VM and its ssh command, nothing installed
labagent instance create lab --cloud shadeform --gpu H100 --app jupyter --notebooks 7 --ttl 2h   # or 7 JupyterLabs, one per MIG slice
labagent instance list                                             # what you created from this machine
labagent instance show demo                                        # its address, ssh command, price and planned end
labagent instance delete demo                                      # stops the billing
labagent instance delete --expired --apply                         # every instance past its --ttl, on any cloud (without --apply: only lists them)
labagent instance delete --all --cloud lambda --apply              # or all of them; --cohort NAME narrows it too
```

Every command belongs to the resource it acts on: `instance`, `offer`, `cloud`, `ssh-key`. Add `--json` for machine-readable output, `--dry-run` to see the steps without renting anything.

| Kind | What you get | Clouds |
|---|---|---|
| `vm` | A rented GPU VM with an ssh login, nothing installed. With `--app jupyter`, each MIG slice (or the whole VM) gets its own JupyterLab. [Guide](docs/gpu-notebooks.md) | Shadeform, Lambda, Nebius, JarvisLabs, AWS, Azure, Google Cloud |
| `container` | A rented GPU pod with the cloud's own JupyterLab and URL | RunPod, Nebius Devlab |

The cloud picks the kind; `--kind` is only needed to override it. Prices and SSH keys: [docs/compute.md](docs/compute.md).

## What people use it for

- Fine-tune or serve an open model on whichever cloud has stock today
- Compare the same job across clouds without learning four consoles
- Give an AI agent a disposable GPU sandbox through MCP: read-only by default, create and delete only with `--allow` ([docs/mcp.md](docs/mcp.md))
- Use a throwaway GPU sandbox for AI development: break the environment, delete it, start clean
- Run a workshop or hackathon: one H100 becomes 7 private JupyterLabs, one per attendee

## Run a GPU cloud?

Want your cloud supported, or a template that runs on your GPUs? Open an issue or see https://labagent.dev/providers. Every provider gets the same support.

## Web console

`console/` is an optional web console: instructors create and delete instances, participants open their notebooks, admins see cost and activity.
It runs on one machine next to labagent, in Docker: `cd console && cp labagent.env.example labagent.env && ./labagent-console up`.
[console/README.md](console/README.md). `pip install labagent` installs the CLI only.

## Workshops, hackathons and instructor-led training

Put the instance in one YAML file ([examples](examples/), [format](docs/launch-files.md)), create it before the session and delete it after, so you pay only for the hours used:

```bash
labagent instance create -f workshop.yaml    # app: jupyter in the file: one JupyterLab per GPU slice
labagent instance delete <name>              # the name: in workshop.yaml; removes everything create made
```

Apache-2.0. [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md). Use it from an AI client: [MCP server](docs/mcp.md). Maintained by [BeCloudReady](https://becloudready.com/).

## Need managed labs?

labagent is free and open source. If you run cohorts and would rather not run the environments yourself, BeCloudReady runs managed hands-on labs for a fixed price per cohort, and builds custom setups for your course.

* Trainers and training companies: we're taking a few design partners for early 2027 cohorts, at cloud cost. Details on /labs.
* GPU and cloud providers: want your cloud supported, or a hackathon or workshop driving developer adoption on your capacity? Open an issue or reach out through becloudready.com/labs.
