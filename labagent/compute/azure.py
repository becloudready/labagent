"""Microsoft Azure as a compute provider, through the `az` command line tool (already logged in: `az login`), in its default subscription.

- Region: the launch's `region` param (eastus, westeurope, ...), else AZURE_DEFAULTS_LOCATION, else `az config get defaults.location`.
- Image: the Ubuntu HPC image (microsoft-dsvm:ubuntu-hpc:2404 or 2204), which comes with the NVIDIA GPU driver and Docker (Moby):
  https://learn.microsoft.com/en-us/azure/virtual-machines/azure-hpc-vm-images . labagent's installer adds the NVIDIA Container Toolkit if missing.
- Everything for one VM (its disk, network card, address and firewall) goes into its own resource group, `<host name>-rg`, so deleting the
  instance deletes the group and nothing is left billing.
- Deletion: Azure has NO "delete after N hours" setting, and a VM that shuts itself down is still billed ("Stopped" is billed; only
  "Deallocated" is not: https://learn.microsoft.com/en-us/azure/virtual-machines/states-billing). So `auto_delete = False`: until you run
  `instance delete`, the VM bills.
- Quota: Azure counts vCPUs per VM family and region, and a new subscription usually has 0 for GPU families. validate() reads the size's
  family, whether the subscription may use it in that region at all, and the family's free vCPUs, and refuses before anything is created.
"""
from __future__ import annotations

import os
import re
import subprocess
from typing import Any, Callable, Dict, List, Optional

from .errors import ComputeError
from .hyperscaler import BOOT_GB, SSH_USER, CliError, HyperscalerProvider, dns_name, one_line
from .providers import Host, HostSpec

IMAGES = {"ubuntu22.04": "microsoft-dsvm:ubuntu-hpc:2204:latest", "ubuntu24.04": "microsoft-dsvm:ubuntu-hpc:2404:latest"}
_EUROPE = ("north", "west", "uk", "france", "germany", "sweden", "norway", "switzerland", "poland", "italy", "spain", "austria", "belgium", "denmark")
_ASIA = ("australia", "japan", "korea", "eastasia", "southeastasia", "centralindia", "southindia", "westindia", "jioindia", "indonesia", "malaysia",
         "newzealand", "taiwan")


def azure_area(region: str) -> str:
    r = str(region or "").lower()
    if r.startswith(_ASIA):
        return "asia-pacific"
    if r.startswith(("canada", "mexico")) or (r.endswith(("us", "us2", "us3")) and not r.startswith(_ASIA)):
        return "north-america"
    if r in ("northeurope", "westeurope") or r.startswith(_EUROPE[2:]):
        return "europe"
    return ""


class AzureProvider(HyperscalerProvider):
    id = "azure"
    title = "Azure"
    cli = "az"
    config_dir = ".azure"
    login_hint = "Log in with `az login`, pick the subscription with `az account set --subscription ...`, and check with `az account show`"
    images = ("ubuntu22.04", "ubuntu24.04")
    price_id = "azure"
    auto_delete = False

    def __init__(self, run: Callable = subprocess.run, prices=None):
        super().__init__(run, prices)

    def is_login_error(self, text: str) -> bool:
        t = text.lower()
        return any(s in t for s in ("az login", "aadsts", "refresh token has expired", "no subscription found", "please run 'az login'",
                                    "interactive authentication is needed"))

    def area(self, region: str) -> str:
        return azure_area(region)

    def custom_image_ok(self, image: str) -> bool:
        return bool(re.fullmatch(r"[\w.-]+:[\w.-]+:[\w.-]+:[\w.-]+", image))

    def default_region(self) -> Optional[str]:
        if self.region_hint:
            return self.region_hint
        if os.environ.get("AZURE_DEFAULTS_LOCATION"):
            return os.environ["AZURE_DEFAULTS_LOCATION"].strip()
        if "region" not in self._cache:
            try:
                got = self._call(["config", "get", "defaults.location", "-o", "json"], timeout=30)
            except (CliError, ComputeError):
                got = {}
            self._cache["region"] = str((got or {}).get("value") or "").strip() or None if isinstance(got, dict) else None
        return self._cache["region"]

    # ---- quota ----
    def _quota_problem(self, region: str, size: str, vcpus: int) -> str:
        # The ARM SKU list filtered to one region answers in seconds; `az vm list-skus` took minutes (2026-12-17). {subscriptionId} is filled in by `az rest`.
        url = ("https://management.azure.com/subscriptions/{subscriptionId}/providers/Microsoft.Compute/skus?api-version=2021-07-01"
               f"&$filter=location eq '{region}'")
        try:
            got = self._call(["rest", "--method", "get", "--url", url, "-o", "json"], timeout=120) or {}
        except (CliError, ComputeError):
            self.warnings.append(f"could not read whether {size} may be used in {region}, so the quota was not checked")
            return ""
        skus = got.get("value") if isinstance(got, dict) else []
        sku = next((s for s in skus or [] if str(s.get("name") or "").lower() == size.lower() and s.get("resourceType", "virtualMachines") == "virtualMachines"), None)
        if not sku:
            return f"Azure does not offer {size} in {region}. Nothing was created. See: labagent offer list --cloud azure --region {region}"
        for r in sku.get("restrictions") or []:
            if str(r.get("type")) == "Location":                 # a Zone restriction still leaves other zones of the region
                return (f"{size} is restricted for your subscription in {region} ({r.get('reasonCode') or 'restricted'}). Nothing was created. "
                        "Try another region, or ask Azure support to enable it")
        family = str(sku.get("family") or "")
        try:
            usage = self._call(["vm", "list-usage", "--location", region, "-o", "json"], timeout=120) or []
        except (CliError, ComputeError):
            self.warnings.append(f"could not read the vCPU quota in {region}, so it was not checked")
            return ""
        link = "https://portal.azure.com/#view/Microsoft_Azure_Capacity/QuotaMenuBlade/~/myQuotas"
        for u in usage if isinstance(usage, list) else []:
            key = str((u.get("name") or {}).get("value") or "")
            if key.lower() in (family.lower(), "cores"):
                room = int(float(u.get("limit") or 0) - float(u.get("currentValue") or 0))
                if room < vcpus:
                    what = "vCPUs in all families" if key.lower() == "cores" else f"vCPUs of {family}"
                    return (f"your Azure subscription may run {max(room, 0)} more {what} in {region}, and {size} needs {vcpus}. Nothing was created. "
                            f"Ask for more (free, often within a day): {link}")
        return ""

    # ---- host lifecycle ----
    def validate(self, spec: HostSpec) -> Dict[str, Any]:
        offer = self._offer_for(spec)
        self._ask(["account", "show", "-o", "json"], "read the subscription", timeout=60)
        problem = self._quota_problem(offer.region, offer.instance_type, offer.vcpus)
        if problem:
            raise ComputeError(problem)
        return self._info(offer)

    @staticmethod
    def group_of(name: str) -> str:
        return f"{name}-rg"[:90]

    @staticmethod
    def split_id(host_id: str):
        group, _, vm = str(host_id).partition("/")
        if not vm or not group.startswith("labagent-") or not group.endswith("-rg"):
            raise ComputeError(f"'{host_id}' is not an Azure host id of labagent's (labagent-...-rg/vm)")
        return group, vm

    def create(self, spec: HostSpec) -> str:
        offer = self._offer_for(spec)
        region, group, vm = offer.region, self.group_of(spec.name), dns_name(spec.name)
        image = IMAGES.get(spec.os_image or self.images[0], spec.os_image or "")
        tags = [f"labagent-{i}={t[:250]}" for i, t in enumerate(spec.tags)]
        self._ask(["group", "create", "--name", group, "--location", region, "--tags", *tags, "-o", "json"], "create the resource group")
        try:
            self._call(["vm", "create", "--resource-group", group, "--name", vm, "--location", region, "--size", offer.instance_type, "--image", image,
                        "--admin-username", SSH_USER, "--ssh-key-values", one_line(spec.ssh_public_key or ""), "--public-ip-sku", "Standard",
                        "--nsg-rule", "SSH", "--os-disk-size-gb", str(BOOT_GB), "--os-disk-delete-option", "Delete", "--nic-delete-option", "Delete",
                        "--tags", *tags, "-o", "json"], timeout=1200)
            self._call(["vm", "open-port", "--resource-group", group, "--name", vm, "--port", "80,443", "--priority", "1010", "-o", "json"], timeout=300)
        except (CliError, ComputeError) as e:
            self._drop_group(group)                             # nothing is left behind, billing or not
            text = getattr(e, "text", str(e))
            hint = (" The region has no capacity, or the subscription no quota, for it: try another region, or ask for more quota."
                    if re.search(r"SkuNotAvailable|QuotaExceeded|AllocationFailed|OperationNotAllowed", text) else "")
            raise ComputeError(f"Azure could not create the VM (its resource group {group} is being deleted): {text[:300]}.{hint}")
        return f"{group}/{vm}"

    def _drop_group(self, group: str) -> None:
        try:
            self._call(["group", "delete", "--name", group, "--yes", "--no-wait"], timeout=120)
        except CliError as e:
            if "could not be found" in e.text.lower() or "resourcegroupnotfound" in e.text.lower():
                return
            raise ComputeError(f"Azure could not delete the resource group {group}: {e.text[:300]}. Delete it in the portal")

    def get(self, host_id: str) -> Optional[Host]:
        group, vm = self.split_id(host_id)
        try:
            d = self._call(["vm", "show", "--resource-group", group, "--name", vm, "--show-details", "-o", "json"])
        except CliError as e:
            if re.search(r"not ?found|could not be found", e.text, re.I):
                return None
            raise ComputeError(f"Azure could not read the VM: {e.text[:300]}")
        if not isinstance(d, dict) or not d.get("name"):
            return None
        power = str(d.get("powerState") or "").lower()
        prov = str(d.get("provisioningState") or "").lower()
        status = ("error" if prov == "failed" else "deleting" if prov == "deleting" else "active" if "running" in power
                  else "stopped" if ("stopped" in power or "deallocated" in power) else "pending")
        ip = str(d.get("publicIps") or "").split(",")[0].strip() or None
        return self._host(f"{group}/{vm}", str(d.get("name")), status, ip, [str(v) for k, v in (d.get("tags") or {}).items() if str(k).startswith("labagent-")])

    def find(self, name: str, tag: str) -> Optional[Host]:
        group = self.group_of(name)
        try:
            self._call(["group", "show", "--name", group, "-o", "json"], timeout=60)
        except CliError:
            return None
        h = self.get(f"{group}/{dns_name(name)}")
        return h if h and tag[:250] in h.tags and h.status != "deleting" else None

    def delete(self, host_id: str) -> None:
        group, _ = self.split_id(host_id)
        self._drop_group(group)
