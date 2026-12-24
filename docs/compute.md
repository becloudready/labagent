# Clouds, offers and SSH keys

Commands that answer "what can I rent, from whom, for how much, and what do I type into `instance create`?". They create and change nothing, except `ssh-key add`, which adds one public SSH key to your cloud account (free, and you can delete it there). The cloud is always named: there is no default.

```bash
labagent cloud list                                          # which clouds are wired in, and whether each one's key is set
labagent offer list --cloud shadeform --gpu H100             # available now, cheapest first, with the OS images each offer accepts
labagent offer list --cloud shadeform --gpu H100 --gpus 8 --all
labagent offer list --cloud shadeform --vendor scaleway --max-price 5 --kind vm --limit 10
labagent ssh-key list --cloud shadeform                      # the ssh_key_id values in that account, with each key's fingerprint
labagent ssh-key add --cloud all --name labagent         # make ~/.labagent/keys/labagent_ed25519 if missing, add its public half to EVERY cloud
labagent offer list --cloud lambda --gpu H100                # the same commands work on every cloud: see Lambda below
labagent offer list --cloud nebius --gpu H100                # Nebius: see Nebius below (needs NEBIUS_PROJECT_ID)
labagent offer list --cloud aws --gpu L4                     # AWS, Azure, Google Cloud: through their own CLI, see below
```

Every table starts with whose answer it is: `Shadeform . GPU offers . on-demand, available now, 2 offers, cheapest first . fetched 18:20Z`.

| Command | Answers |
|---|---|
| `cloud list` | The clouds this install can talk to, what each can do (`offers`, `ssh-keys`, `launch`), and whether its API key is set (never the key) |
| `offer list --cloud C` | Shapes you can rent from cloud `C` |
| `ssh-key list --cloud C` | SSH keys already in your account at `C`: id, name, whether it is the account default, and its SHA256 fingerprint. Never the key |
| `ssh-key add --cloud C --name N [--file PATH]` | Makes an ed25519 key at `PATH` (default `~/.labagent/keys/labagent_ed25519`, the same file for every cloud, no passphrase, mode 0600) if the file does not exist, never overwrites one, and adds only its public half to the account. A key already there is reused. `--cloud all` does it for every cloud whose API key is set (others are skipped, and one failing does not stop the rest; exit 2 if any failed). Launches find the key by fingerprint, so the `ssh_key_id` it prints is optional |

`--cloud` is required. `labagent cloud list` lists the values. A key comes from the cloud's environment variable (Shadeform: `SHADEFORM_API_KEY`, Lambda: `LAMBDA_API_KEY`, RunPod: `RUNPOD_API_KEY`, JarvisLabs: `JL_API_KEY`, Nebius: `NEBIUS_IAM_TOKEN`, see Nebius below), then the cloud's section of `~/.labagent/credentials`, then, for Lambda, RunPod and JarvisLabs, the file `~/.labagent/keys/lambda_api_key`, `runpod_api_key` or `jarvislabs_api_key` holding just the key. It is only ever sent to that cloud. A key file other users can read gets a warning: `chmod 600` it.

## Nebius

`--cloud nebius` is Nebius AI Cloud (REST API at `api.nebius.cloud`). It differs from the other two in ways you will see:

- **A project is one region.** Everything is created inside a Nebius project, and a project belongs to one region (`eu-north1`, `us-central1`, ...). Set the project with `NEBIUS_PROJECT_ID` (it looks like `project-e00...`) or put it in `~/.labagent/keys/nebius_project_id`. The offers show that region, and `--region`/`--location` only match it. To rent in another region, point `NEBIUS_PROJECT_ID` at a project there. The VM goes in the project's default subnet with a public address (override with `NEBIUS_SUBNET_ID`). The project's default security group lets all traffic in, so SSH, 80 and 443 reach the VM with nothing to open.
- **Login: three ways, first found.** (1) A 12 hour token: `NEBIUS_IAM_TOKEN`, `[nebius]` in `~/.labagent/credentials`, or the file `~/.labagent/keys/nebius_iam_token`; make one with `nebius iam get-access-token`. (2) A service account, for a machine that runs unattended: a JSON file `~/.labagent/keys/nebius_service_account.json` (or `NEBIUS_SERVICE_ACCOUNT_FILE`) holding `{"service_account_id": "...", "public_key_id": "...", "private_key_file": "path to the PEM"}`. labagent signs a 5 minute JWT with `openssl` and exchanges it for a token, as [Nebius describes](https://docs.nebius.com/rest-api/authentication). (3) The `nebius` command line tool, if it is installed and set up: labagent runs `nebius iam get-access-token`.
- **Shapes.** A Nebius shape is a platform and a preset, written `platform/preset`: `gpu-h100-sxm/1gpu-16vcpu-200gb`. `--type H100` is the one-GPU H100 preset and `H100x8` the eight-GPU one, the same words as on the other clouds. Offered: H100, H200 and B200, the families whose price is known (below). The CPU platforms and other GPUs are left out.
- **Prices are list prices.** The Nebius API has no price list, so the prices are Nebius's public **on-demand** list prices per GPU-hour, copied from [nebius.com/prices](https://nebius.com/prices) on 2026-11-14: H100 $4.50, H200 $5.40, B200 $8.50, times the number of GPUs. They are only used for the price ceiling and the estimate shown first. Nebius's own bill is what counts. VMs are never **preemptible**: a preemptible (spot) VM is cheaper but Nebius can stop it in the middle of a class.
- **Capacity.** Nebius shows no capacity, only what the project may use, so every offer reads as available. A launch that finds no capacity or quota fails within seconds with Nebius's own message, before anything is billed.
- **No SSH key list.** There is nothing to add a key to. The key is installed on the VM when it is created (cloud-init), for the user `ubuntu`, from the PUBLIC half of the private file you launch with (`ssh_key_file`, `LABAGENT_SSH_KEY_FILE`, or the shared `~/.labagent/keys/labagent_ed25519`). `ssh_key_id` is ignored, `labagent ssh-key list --cloud nebius` says so, and `ssh-key-add --cloud all` skips Nebius with that reason. The shared key still works: make it once with `ssh-key-add --cloud all`.
- **Image.** The default family is `ubuntu24.04-cuda13.0` (NVIDIA driver and CUDA). `ubuntu24.04-driverless` is the other family in Nebius's docs, and any other family name can be passed as `os`. The boot disk is 300 GiB network SSD, created with the VM and **deleted with it**.
- **No automatic deletion.** Nebius has no setting that deletes a VM after some hours, so `hours` cannot be enforced by the cloud. A Nebius VM bills until you `instance delete` it. A create that fails still deletes its own VM.

## Lambda

`--cloud lambda` is Lambda Cloud (formerly Lambda Labs, API at `cloud.lambda.com`). It differs from Shadeform in ways you will see:

- **One company, so no vendor.** The `vendor` of every offer is `lambda`, and you pick a `region` such as `us-west-3`. `--location europe | north-america | asia-pacific` works too (from the region code).
- **Shapes.** `--type` takes Lambda's own name (`gpu_1x_h100_pcie`) or the shape other clouds use: `H100` is the cheapest one-GPU H100, `H100x8` the eight-GPU one. Only x86 GPU shapes are listed: the ARM GH200 is left out because the lab image is for x86. Sold-out shapes (`--all`) show no region, because Lambda lists capacity per shape.
- **Images.** The default is `lambda-stack-24-04` (Ubuntu with the NVIDIA driver and CUDA). Others: `gpu-base-24-04`, `lambda-stack-22-04`, `gpu-base-22-04`. The login user is `ubuntu`.
- **SSH keys are chosen by name at launch.** The `ssh_key_id` you pass is looked up in the account, and its name is sent. `ssh-key add` sends only the public half, so Lambda never generates a pair (and never has a private key to hand back).
- **No automatic deletion.** Lambda has no setting that deletes an instance after some hours, so `hours` cannot be enforced by the cloud. A Lambda VM bills until you `instance delete` it. A create that fails still deletes its own VM.
- **Firewall.** A new Lambda account lets in only SSH and ping, and the labs are served on 80 and 443. A launch attaches a firewall ruleset named `labagent-web-<region>` that opens exactly TCP 80 and 443 from anywhere. It is created on first use in that region and reused after. labagent never edits the account-wide rules and never deletes the ruleset (other instances may use it). Remove it in the Lambda console when you are done with it.

## Nebius Devlab

`--cloud nebius-devlab` is Nebius's container product (Serverless AI Devlabs): the same login, project (so region) and platforms as [Nebius](#nebius), but the offers are `kind=container` with vendor `nebius-devlab`, and a launch creates a Devlab instead of a VM (REST `POST /ai/v1/devlabs`). A Devlab has its own HTTPS address and no ssh, Docker or MIG, so it belongs to [`gpu-notebooks-container`](gpu-notebooks.md#containers-gpu-notebooks-container) (one JupyterLab), never to `gpu-notebooks`.

- **Template.** Nebius's own JupyterLab template (`vmapptemplate-g00devlab-jupyter`, PyTorch, persistent `/home`). Its login is a token of exactly 16 letters and digits, which labagent chooses and prints.
- **GPU.** `gpu: ["H100:1"]`. Nebius lists b200, b300, h100, h200, l40s and rtx6000. The container disk is 100 GiB (the template's minimum is 90) and is deleted with the Devlab.
- **No automatic deletion, and no price in the API.** A Devlab bills until `instance delete`. Prices are the same public GPU-hour list prices as the VMs; the disk is extra.
- **Checked (2026-11-22):** the OpenAPI routes, the status values, and `dryRun` creates on a real project (nothing created). **Not yet:** a real Devlab running, its address opening, the token accepted.

## RunPod

`--cloud runpod` is RunPod (API v2 at `api.runpod.io`). **A RunPod machine is a pod: a container, not a VM.** Every offer has `kind=container`. A pod has no Docker daemon of its own and cannot change GPU state (`nvidia-smi -mig 1` answers "Insufficient Permissions"), so the `gpu-notebooks` pack, which needs root, Docker with the NVIDIA runtime and MIG, skips RunPod offers. Use the [`gpu-notebooks-container`](gpu-notebooks.md#containers-gpu-notebooks-container) pack for a pod with RunPod's own JupyterLab, or `labagent compute ...` to look around.

- **Two clouds in one.** The `vendor` of an offer is `runpod-secure` or `runpod-community`, the RunPod cloud the price belongs to. The `region` is a data center id such as `US-KS-2` (`--location` works from its prefix). Creating a pod needs a vendor; the region is optional and RunPod picks one.
- **Shapes.** `--type` takes RunPod's GPU id (`"NVIDIA GeForce RTX 4090"`) or the shape other clouds use: `H100` is one GPU, `H100x8` eight, `RTX4090`. Prices are per GPU per hour from RunPod's catalog, times the count. A count above what the cloud allows per pod is not offered.
- **SSH keys are put on the pod, not in the account.** A launch passes the public half of your key file as the pod's `PUBLIC_KEY`, which RunPod's official images turn into an authorized key, so the account's key list is not touched. `ssh-keys` lists the account's keys (plain strings, so the id is the fingerprint). `ssh-key add` is not needed: RunPod's key call replaces the whole list, which labagent will not do for you. The pod is reached by its public IP and mapped port for 22/tcp as `root`.
- **Ports.** A pod publishes nothing unless asked. The container kind publishes `8888/http` for RunPod's own JupyterLab, and RunPod serves it at `https://<pod id>-8888.proxy.runpod.net`.
- **No automatic deletion.** Pods have no time limit, so `hours` cannot be enforced by the cloud. A pod bills until it is terminated, and terminating deletes its container disk.
- **Keys.** Create the API key with the scopes `catalog:read`, `pods:read`, `pods:write`, `authentication:read` and `authentication:write`. "Full access" in the console was seen to lack `catalog:read`; the error then says which scope is missing.
- **Verified live (2026-11-19):** the SSH key list and pod list responses, the catalog's 403 on a key without `catalog:read`, and the catalog offers. Creating a pod and the proxy URL (it answered on a real pod). **Not yet:** RunPod's own JupyterLab login with a `JUPYTER_PASSWORD` that labagent sets.

For `--cloud all` the JSON is `compute.ssh-key-all/1`: `name`, `fingerprint`, `key_file`, `key_file_created`, and `clouds`, one row per cloud with `status` (`ok`, `skipped` or `failed`), `ssh_key_id`, `added_to_cloud` or `error`. `status` is `failed` (with `error` and exit 2) if the key could not be added somewhere.

## JarvisLabs

`--cloud jarvislabs` is JarvisLabs (jarvislabs.ai), GPU VMs and containers in India. The key is the one JarvisLabs's own `jl` CLI uses: `JL_API_KEY`, from https://jarvislabs.ai/settings/api-keys.

- **Offers.** `labagent offer list --cloud jarvislabs` shows VMs (`kind=vm`) and containers (`kind=container`) in regions `IN1`, `IN2` and `IN3`, all under `--location asia-pacific`. The price is per GPU per hour from JarvisLabs, times the count: `--type H100x8` is eight H100s. Only on-demand prices; spot is not offered.
- **Dollars only.** JarvisLabs prices an account in the currency it is billed in. An account billed in INR is refused with a message, rather than showing rupees as dollars. Use JarvisLabs's own `jl` CLI for that account.
- **VMs only for launch.** `labagent instance create NAME --cloud jarvislabs --gpu H100` creates a JarvisLabs VM (100 GB disk, the SDK's minimum) and runs the `vm` kind on it. JarvisLabs containers come with JarvisLabs's own JupyterLab and login, which labagent cannot set, so the container kind does not use them.
- **SSH keys live in the account.** A VM gets every key in the account; there is no per-VM key. Run `labagent ssh-key add --cloud jarvislabs --name labagent` once. A launch with no key in the account is refused before anything is rented.
- **No automatic deletion and no tags.** A VM bills until `labagent instance delete`, which destroys it and its disk. `--ttl` only sets a planned end. labagent finds its own VM again by the exact name it gave it (`labagent-<instance>`, cut to 40 characters). `--cloud auto` does not pick JarvisLabs yet: name it.
- **Where the calls come from.** JarvisLabs publishes an SDK rather than a REST reference. Every call is taken from its open-source SDK (github.com/jarvislabs-ai/jarvislabs, read 2026-12-23) and tested against a fake. **Verified live (2026-12-23):** the currency check, offers in IN1, IN2 and IN3, the SSH key list and the instance list. **Not yet:** creating and destroying a VM, and whether the `vm` kind's setup (Docker, the NVIDIA runtime, MIG) works on a JarvisLabs VM is unknown.

## AWS, Azure and Google Cloud

`--cloud aws`, `--cloud azure` and `--cloud gcp` rent GPU VMs for the `vm` kind, the same way as Shadeform, Lambda and Nebius: MIG slices or one JupyterLab on the whole VM. They differ from the neoclouds in ways you will see:

- **Login is the cloud's own command line tool.** labagent runs `aws`, `az` or `gcloud`, already logged in (`aws login` or `aws sso login`, `az login`, `gcloud auth login`). It stores no cloud key and adds no SDK: whatever the tool uses (a profile, SSO, a service account) is used. `labagent cloud list` shows `set (aws CLI)` when the tool is installed and has been set up.
- **Prices are list prices from a public catalog.** The three have no price API that works without an account, so `offer list` reads dstack's public gpuhunt catalog (refreshed daily, one small file per cloud, every region): on-demand only, whole GPUs only, machines with at least 4 vCPUs and 15 GB. A row means the cloud sells that machine in that region, not that your account may start it. The cloud's own bill is what counts.
- **Quota is checked before anything is created.** A new account usually has no GPU quota at all. `instance create` reads it first and stops with the cloud's own link to ask for more (free, often a day): AWS's vCPU quota for on-demand G or P instances in the region, Azure's vCPUs for the size's family (and whether the size is open to your subscription there), Google's `GPUS_ALL_REGIONS` and the region's quota for that GPU. A quota labagent cannot read is a warning, not a stop.
- **Not picked by `cloud=auto`.** Because quota is per account and per region, the cheapest listed machine is often one you may not start. `cloud=auto`, and `offer list` with no `--cloud`, skip these three; name the cloud to use one. `instance delete` still looks in them when it does not know the cloud.
- **Regions.** `region` is AWS's `us-east-1`, Azure's `eastus`, or a Google zone `us-east4-c` (a Google region such as `us-east4` means its cheapest listed zone). With no `region` and no `location`, the tool's configured region is used: `AWS_REGION` or `aws configure get region`; `AZURE_DEFAULTS_LOCATION` or `az config get defaults.location`; `CLOUDSDK_COMPUTE_ZONE` or `gcloud config get-value compute/zone`. Google also needs a project: `GOOGLE_CLOUD_PROJECT` or `gcloud config set project`.
- **Shapes.** `--gpu` takes the cloud's machine name (`g6.xlarge`, `Standard_NC4as_T4_v3`, `g2-standard-8`) or the shape every cloud shares: `L4` is the cheapest machine with one L4, `H100x8` eight H100s. On Google an N1 machine gets its GPUs attached, so its offer is named `n1-standard-8+t4` (or `+t4x2`).
- **Images.** `os` is `ubuntu24.04` or `ubuntu22.04`, a GPU image with the NVIDIA driver: AWS's Deep Learning Base OSS Nvidia Driver GPU AMI (found through its public SSM parameter), Google's Deep Learning VM `common-cu129-ubuntu-2404-nvidia-580` (or 2204), Azure's Ubuntu HPC image `microsoft-dsvm:ubuntu-hpc:2204` (or 2404). An AMI id, an Azure image URN or a Google image family also work. None of these images promises both Docker and the NVIDIA Container Toolkit, so the VM installer adds whichever is missing (Docker from Ubuntu's archive, the toolkit from NVIDIA's apt repository).
- **SSH.** There is no account key list: the PUBLIC half of your key file is put on the VM at creation for the user `ubuntu` (cloud-init on AWS, `--ssh-key-values` on Azure, the `ssh-keys` metadata on Google). `ssh_key_id` is ignored.
- **Network.** Ports 22, 80 and 443 are opened once: on AWS a security group `labagent` in the region's default VPC, on Google a firewall rule `labagent-web` on the `default` network for VMs tagged `labagent`, on Azure `az vm create` plus `az vm open-port`.
- **Deletion.** Google deletes the VM itself after `hours` (`--max-run-duration`, `--instance-termination-action=DELETE`). AWS has no such setting, so the instance is set to terminate when it shuts down and cloud-init schedules that shutdown at the end of `hours`, armed again at every boot; it runs inside the VM, so a hung VM keeps billing. **Azure has neither**: a VM that shuts itself down is still billed, so `hours` is not enforced and the VM bills until `instance delete`. On Azure everything for one VM goes into its own resource group, `<host name>-rg`, and delete removes the group. On all three the boot disk goes with the VM.
- **Checked (2026-12-17):** the price catalog for all three, `offer list` for AWS and Azure, and the Azure quota check against a real subscription (it refused a T4 for a 0 vCPU family quota and an A100 size closed to the subscription, in about 8 seconds). **Not yet:** a real VM created on any of the three, the images' Docker and toolkit install, and the AWS and Google quota calls against a real account. Run a cheap one first (`--gpu T4 --mode whole`) before a class.

## offers

Filters: `--gpu` (family, e.g. H100), `--gpus` (count per machine), `--type` (the cloud's shape name, the `instance_type` parameter), `--vendor` (the datacenter company behind the offer), `--region`, `--location` (`any`, `europe`, `north-america`, `asia-pacific`: the area of the region, from its country code), `--kind` (vm, baremetal, container), `--max-price` (dollars per hour), `--all` (include sold out), `--limit`. Capacity changes within minutes, so look right before you launch. Only on-demand capacity is listed, never spot.

Each row gives `vendor`, `region` and `instance_type`, and the `os` values the offer accepts. Use `--kind vm` or `baremetal` for a `vm` instance: a `container` offer has no root, Docker or MIG.

## JSON for a console or script

Add `--json`. Every document has `schema` (what it is, and its version), `status` (`ok` or `failed`) and, when it failed, `error`. Keys are only ever added, never renamed or removed. With `--json` a failure is a JSON document on stdout with exit code 2, so a caller never parses text. Warnings (for example a credentials file other users can read) are in `warnings` and on stderr.

```json
{"schema": "compute.offers/1", "status": "ok", "cloud": "shadeform", "cloud_title": "Shadeform", "fetched_at": "2026-11-13T18:20:00Z",
 "count": 1, "returned": 1, "warnings": [], "offers": [
  {"instance_type": "H100", "vendor": "latitude", "region": "dallas-usa-1", "region_name": "US, Dallas, TX", "gpu_type": "H100",
   "num_gpus": 1, "vram_gb": 80, "vcpus": 16, "memory_gb": 192, "storage_gb": 7600, "interconnect": "pcie", "kind": "baremetal", "location": "north-america",
   "hourly_usd": 1.99, "available": true, "boot_seconds": 1020, "max_labs": 7, "os_options": ["ubuntu24.04_cuda12.4_shade_os"],
   "launch": {"cloud": "shadeform", "instance_type": "H100", "vendor": "latitude", "region": "dallas-usa-1"}}]}
```

```json
{"schema": "compute.ssh-keys/1", "status": "ok", "cloud": "shadeform", "cloud_title": "Shadeform", "fetched_at": "...", "count": 2, "warnings": [],
 "ssh_keys": [{"id": "...", "name": "laptop", "is_default": false, "fingerprint": "SHA256:..."}]}
```

```json
{"schema": "compute.ssh-key/1", "status": "ok", "cloud": "shadeform", "cloud_title": "Shadeform", "fetched_at": "...", "warnings": [],
 "ssh_key_id": "...", "name": "labagent", "fingerprint": "SHA256:...", "key_file": "/home/me/.labagent/keys/labagent_ed25519",
 "key_file_created": true, "added_to_cloud": true}
```

```json
{"schema": "compute.clouds/1", "status": "ok", "clouds": [
  {"id": "shadeform", "title": "Shadeform", "capabilities": ["offers", "ssh_keys", "launch"], "warnings": [],
   "credentials": {"configured": true, "source": "environment", "env_var": "SHADEFORM_API_KEY", "file": "~/.labagent/credentials", "section": "shadeform"}}]}
```

```json
{"schema": "compute.offers/1", "status": "failed", "error": "--cloud is required. Available: shadeform. See them with: labagent cloud list"}
```

`launch` holds the `instance create` settings that select that offer, and `max_labs` is its estimate of MIG slices (an estimate: `null` means unknown). Both are hints for the `vm` kind. Add `os` from `os_options` and your `ssh_key_id`. Key material is never returned.

## From Python

The commands are a thin printer over a library with no printing and no knowledge of instance kinds:

```python
from labagent import compute

compute.catalog()                                              # the same list as `cloud list`
cloud = compute.make("shadeform")                              # reads the key from the environment or ~/.labagent/credentials
offers = cloud.offers(compute.OfferQuery(gpu_type="H100", num_gpus=8))
keys = cloud.ssh_keys()                                        # compute.ComputeError says what went wrong, and never contains a key
```

## Adding a cloud

Subclass `Provider` in `labagent/compute/providers.py`, set `id`, `title`, `capabilities` and `env_var`, implement `offers`, `ssh_keys` and (for `launch`) the host methods, and add it to `PROVIDERS`. `cloud list` lists it and every command takes it as `--cloud <id>`. Nothing else changes.
