# labagent: open-source CLI to launch GPU instances with JupyterLab on any neocloud, for workshops, hackathons and training

GPU neoclouds: RunPod, Lambda, Nebius, Shadeform

[![PyPI](https://img.shields.io/pypi/v/labagent)](https://pypi.org/project/labagent/)
[![Python](https://img.shields.io/pypi/pyversions/labagent)](https://pypi.org/project/labagent/)
[![CI](https://github.com/becloudready/labagent/actions/workflows/ci.yml/badge.svg)](https://github.com/becloudready/labagent/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

labagent rents a GPU instance with one command and deletes it with one more. On a VM it splits the GPU into MIG slices and gives each slice its own JupyterLab, with a URL and login per notebook; on a container cloud it opens the cloud's own JupyterLab. `create` resumes after a failure. `delete` removes only what `create` made.

Built for people who run labs for other people:

* Trainers and instructor-led training teams who set up the same hands-on lab for 5 to 50 learners every cohort
* Training academies and college courses that need GPU labs without buying a lab platform
* GPU and cloud providers who want developer adoption through workshops and hackathons running on their own capacity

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
labagent instance create demo --cloud shadeform --gpu H100 --notebooks 7 --ttl 2h
labagent instance list                                             # what you created from this machine
labagent instance show demo                                        # its URL, address, price and planned end
labagent instance delete demo                                      # stops the billing
```

Every command belongs to the resource it acts on: `instance`, `offer`, `cloud`, `ssh-key`. Add `--json` for machine-readable output, `--dry-run` to see the steps without renting anything.

| Kind | What you get | Clouds |
|---|---|---|
| `vm` | A rented GPU VM; each MIG slice (or the whole VM) gets its own JupyterLab. [Guide](docs/gpu-notebooks.md) | Shadeform, Lambda, Nebius |
| `container` | A rented GPU pod with the cloud's own JupyterLab and URL | RunPod, Nebius Devlab |

The cloud picks the kind; `--kind` is only needed to override it. Prices and SSH keys: [docs/compute.md](docs/compute.md).

## Workshops, hackathons and instructor-led training

Put the instance in one YAML file ([examples](examples/), [format](docs/launch-files.md)), create it before the session and delete it after, so you pay only for the hours used:

```bash
labagent instance create -f workshop.yaml    # one JupyterLab per GPU slice
labagent instance delete workshop            # removes everything create made
```
## Web console

`console/` is an optional web console: instructors create and delete instances, participants open their notebooks, admins see cost and activity.
It runs on one machine next to labagent, in Docker: `cd console && cp labagent.env.example labagent.env && ./labagent-console up`.
[console/README.md](console/README.md). `pip install labagent` installs the CLI only.

## Teaching with labagent?

labagent is free and open source. If you run cohorts and would rather not run the environments yourself, BeCloudReady runs managed hands-on labs for a fixed price per cohort, and builds custom setups for your course.

* Trainers and training companies: we're taking a few design partners for early 2027 cohorts, at cloud cost. Details on /labs.
* GPU and cloud providers: want your cloud supported, or a hackathon or workshop driving developer adoption on your capacity? Open an issue or reach out through becloudready.com/labs.
* Upcoming: free GPU fine-tuning hackathon with TorontoAI, Dec 16, 2026, 5 PM ET. Every participant gets a GPU lab launched by labagent.

Apache-2.0. [SECURITY.md](SECURITY.md), [CONTRIBUTING.md](CONTRIBUTING.md). Use it from an AI client: [MCP server](docs/mcp.md). Maintained by [BeCloudReady](https://becloudready.com/).
