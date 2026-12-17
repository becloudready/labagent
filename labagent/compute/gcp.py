"""Google Compute Engine as a compute provider, through the `gcloud` command line tool (already logged in: `gcloud auth login`).

- Project: GOOGLE_CLOUD_PROJECT or CLOUDSDK_CORE_PROJECT, else `gcloud config get-value project`.
- Region: Google sells GPUs per ZONE (us-east4-c), so an offer's region is a zone. The launch's `region` may be a zone or a region (us-east4):
  a region means its cheapest listed zone. Default: CLOUDSDK_COMPUTE_ZONE, else `gcloud config get-value compute/zone`.
- Image: a Deep Learning VM image with the NVIDIA 580 driver and CUDA 12.9 (family common-cu129-ubuntu-2404-nvidia-580, or the 2204 one),
  https://docs.cloud.google.com/deep-learning-vm/docs/images . Docker is not promised by those docs, so labagent's installer adds it if missing.
- Machine: A2, A3, A4, G2 and G4 machines come with their GPUs; an N1 machine gets its GPUs attached, so its offer is named
  `n1-standard-8+t4` (or `+t4x2`). `T4` alone means the cheapest machine with one T4 that is big enough for a lab.
- Deletion: Google deletes the VM itself after `hours` (--max-run-duration with --instance-termination-action=DELETE), whatever happens to
  labagent. https://docs.cloud.google.com/compute/docs/instances/limit-vm-runtime . The boot disk goes with it.
- Network: the `default` network, and a firewall rule `labagent-web` that labagent creates once: tcp 22, 80 and 443 to VMs tagged `labagent`.
- Quota: a new project usually has 0 GPUs (GPUS_ALL_REGIONS). validate() reads the project's and the region's GPU quota and refuses before
  anything is created when it is too small.
"""
from __future__ import annotations

import os
import re
import subprocess
from typing import Any, Callable, Dict, List, Optional

from .errors import ComputeError
from .hyperscaler import BOOT_GB, CliError, HyperscalerProvider, dns_name, label, one_line
from .price_catalog import Row
from .providers import Host, HostSpec

IMAGE_PROJECT = "deeplearning-platform-release"
FAMILIES = {"ubuntu24.04": "common-cu129-ubuntu-2404-nvidia-580", "ubuntu22.04": "common-cu129-ubuntu-2204-nvidia-580"}
ATTACHED = {"T4": "nvidia-tesla-t4", "V100": "nvidia-tesla-v100", "P100": "nvidia-tesla-p100", "P4": "nvidia-tesla-p4"}
FIREWALL = "labagent-web"
NETWORK_TAG = "labagent"
STATES = {"PROVISIONING": "pending", "STAGING": "pending", "REPAIRING": "pending", "RUNNING": "active", "STOPPING": "deleting",
          "SUSPENDING": "stopped", "SUSPENDED": "stopped", "TERMINATED": "stopped"}
ZONE_RE = re.compile(r"[a-z]+-[a-z]+\d+-[a-z]")
_AREA = {"us": "north-america", "northamerica": "north-america", "europe": "europe", "asia": "asia-pacific", "australia": "asia-pacific"}


class GcpProvider(HyperscalerProvider):
    id = "gcp"
    title = "Google Cloud"
    cli = "gcloud"
    config_dir = ".config/gcloud"
    login_hint = "Log in with `gcloud auth login`, set the project with `gcloud config set project PROJECT_ID`, and check with `gcloud auth list`"
    images = tuple(FAMILIES)
    price_id = "gcp"
    auto_delete = True

    def __init__(self, run: Callable = subprocess.run, prices=None):
        super().__init__(run, prices)

    def is_login_error(self, text: str) -> bool:
        t = text.lower()
        return any(s in t for s in ("do not currently have an active account", "gcloud auth login", "reauthentication", "invalid_grant",
                                    "refresh token has expired", "could not automatically determine credentials"))

    def region_of(self, location: str) -> str:
        return location.rsplit("-", 1)[0] if ZONE_RE.fullmatch(location) else ""

    def area(self, region: str) -> str:
        return _AREA.get(region.split("-")[0], "")

    def native(self, row: Row) -> str:
        if row.instance_type.startswith("n1-"):
            gpu = row.gpu_type.lower()
            return f"{row.instance_type}+{gpu}" + (f"x{row.num_gpus}" if row.num_gpus > 1 else "")
        return row.instance_type

    def custom_image_ok(self, image: str) -> bool:
        return bool(re.fullmatch(r"[a-z][a-z0-9-]{2,62}", image))

    def default_region(self) -> Optional[str]:
        if self.region_hint:
            return self.region_hint
        for var in ("CLOUDSDK_COMPUTE_ZONE", "CLOUDSDK_COMPUTE_REGION"):
            if os.environ.get(var):
                return os.environ[var].strip()
        return self._config("compute/zone") or self._config("compute/region")

    def _config(self, key: str) -> Optional[str]:
        if key not in self._cache:
            try:
                got = self._call(["config", "get-value", key], timeout=30)
            except (CliError, ComputeError):
                got = ""
            value = str(got or "").strip()
            self._cache[key] = value if value and "unset" not in value else None
        return self._cache[key]

    def project(self) -> str:
        for var in ("GOOGLE_CLOUD_PROJECT", "CLOUDSDK_CORE_PROJECT"):
            if os.environ.get(var):
                return os.environ[var].strip()
        p = self._config("project")
        if not p:
            raise ComputeError("no Google Cloud project: set GOOGLE_CLOUD_PROJECT, or run `gcloud config set project PROJECT_ID`")
        return p

    def _g(self, args: List[str], what: str, timeout: int = 120) -> Any:
        return self._ask(["compute", *args, "--project", self.project(), "--format", "json"], what, timeout)

    # ---- quota ----
    @staticmethod
    def quota_metric(gpu: str, machine: str, vram: int) -> str:
        g = gpu.upper().replace(" ", "_")
        if g == "A100" and vram >= 80:
            return "NVIDIA_A100_80GB_GPUS"
        if g == "H100" and "mega" in machine:
            return "NVIDIA_H100_MEGA_GPUS"
        return f"NVIDIA_{g}_GPUS"

    @staticmethod
    def _room(quotas: List[Dict[str, Any]], metric: str) -> Optional[int]:
        for q in quotas or []:
            if q.get("metric") == metric:
                return int(float(q.get("limit") or 0) - float(q.get("usage") or 0))
        return None

    def _quota_problem(self, zone: str, machine: str, gpu: str, gpus: int, vram: int) -> str:
        region = self.region_of(zone)
        try:
            project = self._call(["compute", "project-info", "describe", "--project", self.project(), "--format", "json"], timeout=60) or {}
            regional = self._call(["compute", "regions", "describe", region, "--project", self.project(), "--format", "json"], timeout=60) or {}
        except (CliError, ComputeError):
            self.warnings.append(f"could not read the GPU quota of the project in {region}, so it was not checked")
            return ""
        link = f"https://console.cloud.google.com/iam-admin/quotas?project={self.project()}"
        room = self._room(project.get("quotas") if isinstance(project, dict) else [], "GPUS_ALL_REGIONS")
        if room is not None and room < gpus:
            return (f"your Google Cloud project may run {max(room, 0)} more GPUs in all regions (GPUS_ALL_REGIONS), and this machine has {gpus}. "
                    f"Nothing was created. Ask for more (free, often within a day): {link}")
        metric = self.quota_metric(gpu, machine, vram)
        room = self._room(regional.get("quotas") if isinstance(regional, dict) else [], metric)
        if room is not None and room < gpus:
            return (f"your Google Cloud project may run {max(room, 0)} more {metric} in {region}, and this machine has {gpus}. Nothing was created. "
                    f"Ask for more: {link}")
        return ""

    # ---- host lifecycle ----
    def validate(self, spec: HostSpec) -> Dict[str, Any]:
        offer = self._offer_for(spec)
        machine = offer.instance_type.split("+")[0]
        problem = self._quota_problem(offer.region, machine, offer.gpu_type, offer.num_gpus, offer.vram_gb)
        if problem:
            raise ComputeError(problem)
        return self._info(offer)

    def _firewall(self) -> None:
        try:
            self._call(["compute", "firewall-rules", "describe", FIREWALL, "--project", self.project(), "--format", "json"], timeout=60)
            return
        except CliError as e:
            if "not found" not in e.text.lower() and "was not found" not in e.text.lower():
                raise ComputeError(f"Google Cloud could not read the firewall rule {FIREWALL}: {e.text[:300]}")
        self._g(["firewall-rules", "create", FIREWALL, "--network", "default", "--direction", "INGRESS", "--allow", "tcp:22,tcp:80,tcp:443",
                 "--target-tags", NETWORK_TAG, "--source-ranges", "0.0.0.0/0", "--description", "labagent GPU labs: ssh, http and https"],
                "open ports 22, 80 and 443 (on the default network)")

    @staticmethod
    def disk_type(machine: str) -> str:
        """Newer GPU machines (G4, A4, A3 Ultra) take only Hyperdisk; the rest take a balanced persistent disk."""
        return "hyperdisk-balanced" if machine.startswith(("g4-", "a4-", "a4x-", "a3-ultragpu")) else "pd-balanced"

    def create(self, spec: HostSpec) -> str:
        offer = self._offer_for(spec)
        zone, name = offer.region, dns_name(spec.name)
        machine = offer.instance_type.split("+")[0]
        image = spec.os_image or self.images[0]
        family = FAMILIES.get(image, image)
        self._firewall()
        labels = ",".join(f"labagent-{i}={label(t)}" for i, t in enumerate(spec.tags))
        args = ["instances", "create", name, "--zone", zone, "--machine-type", machine, "--maintenance-policy", "TERMINATE",
                "--provisioning-model", "STANDARD", "--image-family", family, "--image-project", IMAGE_PROJECT,
                "--boot-disk-size", f"{BOOT_GB}GB", "--boot-disk-type", self.disk_type(machine),
                # ^##^ makes ## the separator between metadata entries, so a key comment with a comma cannot split the list
                "--metadata", f"^##^ssh-keys={'ubuntu:' + one_line(spec.ssh_public_key or '')}##install-nvidia-driver=True",
                "--tags", NETWORK_TAG, "--labels", labels, "--max-run-duration", f"{int(spec.hours)}h", "--instance-termination-action", "DELETE"]
        if machine.startswith("n1-"):
            if offer.gpu_type not in ATTACHED:
                raise ComputeError(f"labagent does not know Google's accelerator name for {offer.gpu_type}")
            args += ["--accelerator", f"type={ATTACHED[offer.gpu_type]},count={offer.num_gpus}"]
        try:
            self._call(["compute", *args, "--project", self.project(), "--format", "json"], timeout=300)
        except CliError as e:
            hint = (" The zone has no capacity, or the project no quota, for it: try another zone (region=...), or ask for more quota."
                    if re.search(r"ZONE_RESOURCE_POOL_EXHAUSTED|QUOTA_EXCEEDED|quota", e.text, re.I) else "")
            raise ComputeError(f"Google Cloud could not create the instance: {e.text[:300]}.{hint}")
        return f"{zone}/{name}"

    @staticmethod
    def split_id(host_id: str):
        zone, _, name = str(host_id).partition("/")
        if not name:
            raise ComputeError(f"'{host_id}' is not a Google Cloud host id of labagent's (zone/name)")
        return zone, name

    def _to_host(self, d: Dict[str, Any]) -> Host:
        zone = str(d.get("zone") or "").rsplit("/", 1)[-1]
        ip = None
        for nic in d.get("networkInterfaces") or []:
            for ac in nic.get("accessConfigs") or []:
                ip = ip or ac.get("natIP")
        return self._host(f"{zone}/{d.get('name')}", str(d.get("name") or ""), STATES.get(str(d.get("status") or ""), "pending"), ip,
                          [str(v) for k, v in (d.get("labels") or {}).items() if str(k).startswith("labagent-")])

    def get(self, host_id: str) -> Optional[Host]:
        zone, name = self.split_id(host_id)
        try:
            d = self._call(["compute", "instances", "describe", name, "--zone", zone, "--project", self.project(), "--format", "json"])
        except CliError as e:
            if "not found" in e.text.lower():
                return None
            raise ComputeError(f"Google Cloud could not read the instance: {e.text[:300]}")
        return self._to_host(d) if isinstance(d, dict) and d.get("name") else None

    def find(self, name: str, tag: str) -> Optional[Host]:
        want = dns_name(name)
        got = self._g(["instances", "list", "--filter", f"name={want}"], "list instances") or []
        for d in got if isinstance(got, list) else []:
            h = self._to_host(d)
            if h.name == want and label(tag) in h.tags and h.status != "deleting":
                return h
        return None

    def delete(self, host_id: str) -> None:
        zone, name = self.split_id(host_id)
        try:
            self._call(["compute", "instances", "delete", name, "--zone", zone, "--quiet", "--project", self.project(), "--format", "json"], timeout=300)
        except CliError as e:
            if "not found" in e.text.lower():
                return                                          # already gone
            raise ComputeError(f"Google Cloud could not delete the instance: {e.text[:300]}")
