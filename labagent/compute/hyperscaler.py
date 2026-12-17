"""What AWS, Azure and Google Cloud have in common as labagent clouds.

- Each is driven through its own command line tool (`aws`, `az`, `gcloud`), already logged in. labagent adds no SDK and stores no cloud key:
  whatever login the tool has (a profile, SSO, a service account) is used, and the tool keeps it.
- Prices come from the public gpuhunt catalog (price_catalog.py). Listed means the cloud sells the shape in that region, not that your account
  may run it: a new account usually has NO GPU quota. So validate() reads your quota first and refuses with the cloud's own request link,
  before anything is created.
- No account SSH key list is used: the PUBLIC half of your key file is put on the VM when it is created, for the user `ubuntu`.
- cloud=auto and `offer list` with no --cloud skip these clouds (`auto_pick = False`): their quota is per account and per region, so the
  cheapest listed machine is often one you are not allowed to start. Name the cloud to use one.
"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import price_catalog
from .errors import ComputeError
from .providers import NAME_RE, Host, HostSpec, Offer, OfferQuery, Provider, SshKey, fingerprint_of

SSH_USER = "ubuntu"
BOOT_GB = 300
TAG_MAX = 63


class CliError(Exception):
    """The tool ran and said no. `text` is its stderr, already stripped of anything but the message."""

    def __init__(self, text: str):
        super().__init__(text[:300])
        self.text = text


def label(text: str) -> str:
    """A label/tag value every cloud accepts: lower case letters, digits, - and _, at most 63."""
    return re.sub(r"[^a-z0-9_-]+", "-", str(text).lower()).strip("-")[:TAG_MAX]


def dns_name(name: str) -> str:
    """A VM name Google and Azure accept on Linux: lower case letters, digits and -, starting with a letter, at most 60."""
    n = re.sub(r"[^a-z0-9-]+", "-", str(name).lower()).strip("-")
    return (n if n[:1].isalpha() else "l-" + n)[:60].rstrip("-")


def wanted(want: Optional[str], native: str, gpu: str, gpus: int) -> bool:
    """The cloud's own name (g6.xlarge), or the shape every cloud shares: L4 is one L4, L4x4 is four."""
    if not want:
        return True
    w = want.strip().lower()
    return w in (native.lower(), f"{gpu.lower()}x{gpus}") or (gpus == 1 and w == gpu.lower())


def _same(value: Any, want: Optional[str]) -> bool:
    return want is None or str(value or "").lower() == want.lower()


def one_line(public_key: str) -> str:
    return " ".join(str(public_key).split()[:3])


class HyperscalerProvider(Provider):
    capabilities = ("offers", "launch")
    env_var = ""
    key_registry = False
    auto_pick = False
    cli = ""                                         # the command: aws | az | gcloud
    config_dir = ""                                  # ~/.aws, ~/.azure, ~/.config/gcloud: the tool has been set up here
    login_hint = ""                                  # how to log the tool in
    images: Tuple[str, ...] = ()                     # what `os` may be; the first is the default
    price_id = ""                                    # the gpuhunt catalog name

    def __init__(self, run: Callable = subprocess.run, prices: Optional[Callable[[str], List[price_catalog.Row]]] = None):
        self.warnings: List[str] = []
        self._run = run
        self._prices = prices or price_catalog.load
        self.region_hint: Optional[str] = None
        self._cache: Dict[str, Any] = {}
        if run is subprocess.run and not shutil.which(self.cli):
            raise ComputeError(f"the `{self.cli}` command line tool is not installed, and labagent uses it for {self.title}. {self.login_hint}")

    @classmethod
    def extra_credentials(cls) -> Optional[str]:
        if shutil.which(cls.cli) and (Path.home() / cls.config_dir).exists():
            return f"{cls.cli} CLI"
        return None

    # ---- the command line tool ----
    def _call(self, args: List[str], timeout: int = 120) -> Any:
        """Run the tool with JSON output. A login problem becomes one plain message; anything else is a CliError with the tool's words."""
        try:
            r = self._run([self.cli, *args], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
        except FileNotFoundError:
            raise ComputeError(f"the `{self.cli}` command line tool is not installed. {self.login_hint}")
        except subprocess.TimeoutExpired:
            raise ComputeError(f"`{self.cli} {' '.join(args[:3])}` did not answer within {timeout} s")
        if r.returncode != 0:
            text = " ".join((r.stderr or r.stdout or "no detail").split())
            if self.is_login_error(text):
                raise ComputeError(f"{self.title}: the `{self.cli}` tool is not logged in, or its login expired ({text[:160]}). {self.login_hint}")
            raise CliError(text)
        out = (r.stdout or "").strip()
        if not out:
            return {}
        try:
            return json.loads(out)
        except ValueError:
            return out

    def _ask(self, args: List[str], what: str, timeout: int = 120) -> Any:
        try:
            return self._call(args, timeout)
        except CliError as e:
            raise ComputeError(f"{self.title} could not {what}: {e.text[:300]}")

    def is_login_error(self, text: str) -> bool:
        raise NotImplementedError

    # ---- places ----
    def region_of(self, location: str) -> str:
        """The region a catalog row is in ("" to leave the row out). Google's rows are zones and override this."""
        return location

    def area(self, region: str) -> str:
        raise NotImplementedError

    def default_region(self) -> Optional[str]:
        raise NotImplementedError

    def native(self, row: price_catalog.Row) -> str:
        return row.instance_type

    # ---- offers ----
    def offers(self, query: OfferQuery) -> List[Offer]:
        if not _same(self.id, query.vendor) or query.kind not in (None, "", "vm"):
            return []
        out: List[Offer] = []
        for row in self._prices(self.price_id):
            region = self.region_of(row.location)
            if not region:
                continue
            native = self.native(row)
            if not (_same(row.gpu_type, query.gpu_type) and (query.num_gpus is None or row.num_gpus == query.num_gpus)
                    and wanted(query.instance_type, native, row.gpu_type, row.num_gpus) and (query.max_price is None or row.hourly_usd <= query.max_price)
                    and (not query.region or _same(row.location, query.region) or _same(region, query.region))):
                continue
            area = self.area(region)
            if query.area not in (None, "", "any") and area != query.area:
                continue
            out.append(Offer(instance_type=native, vendor=self.id, region=row.location, hourly_usd=round(row.hourly_usd, 2), available=True,
                             region_name=row.location, gpu_type=row.gpu_type, num_gpus=row.num_gpus, vram_gb=row.vram_gb, vcpus=row.vcpus,
                             memory_gb=row.memory_gb, storage_gb=BOOT_GB, kind="vm", os_options=list(self.images), area_hint=area))
        # cheapest first; for one GPU family and count, the smallest machine first, so `L4` means the cheapest machine with one L4
        out.sort(key=lambda o: (o.hourly_usd, o.region, o.instance_type))
        return out

    # ---- ssh keys: there is no list ----
    def ssh_keys(self) -> List[SshKey]:
        raise ComputeError(f"labagent does not use a {self.title} key list: the key is installed on each VM when it is created, from the private key "
                           "file you launch with (ssh_key_file, LABAGENT_SSH_KEY_FILE, or the shared key ~/.labagent/keys/labagent_ed25519). "
                           "Make that file with `labagent ssh-key add --cloud all --name labagent`")

    def add_ssh_key(self, name: str, public_key: str) -> Tuple[SshKey, bool]:
        return self.ssh_keys()

    # ---- checks shared by validate() ----
    def _offer_for(self, spec: HostSpec) -> Offer:
        if not NAME_RE.fullmatch(spec.name):
            raise ComputeError("the host name must be 1 to 50 letters, digits, - or _")
        if not spec.ssh_public_key or not fingerprint_of(spec.ssh_public_key):
            raise ComputeError(f"a {self.title} VM gets its SSH key when it is created, so a public key is needed. "
                               "Make one: labagent ssh-key add --cloud all --name labagent")
        if spec.os_image and spec.os_image not in self.images and not self.custom_image_ok(spec.os_image):
            raise ComputeError(f"os '{spec.os_image}' is not one labagent knows for {self.title}. Use one of: {', '.join(self.images)}")
        region = spec.region or self.default_region()
        all_of_type = self.offers(OfferQuery(instance_type=spec.instance_type))
        if not all_of_type:
            raise ComputeError(f"{self.title} lists no {spec.instance_type}. See what it has: labagent offer list --cloud {self.id}")
        if not region:
            menu = "; ".join(f"{o.region} {o.instance_type} ${o.hourly_usd:.2f}/h" for o in all_of_type[:6])
            raise ComputeError(f"set region (or location) for {self.title}: it has no default region here. Cheapest {spec.instance_type}: {menu}")
        here = [o for o in all_of_type if _same(o.region, region) or _same(self.region_of(o.region), region)]     # Google: a zone, or a region's cheapest zone
        if not here:
            menu = "; ".join(f"{o.region} ${o.hourly_usd:.2f}/h" for o in all_of_type[:6])
            raise ComputeError(f"{self.title} lists no {spec.instance_type} in {region}. Where it does: {menu}. "
                               f"See all: labagent offer list --cloud {self.id} --type {spec.instance_type}")
        spec.region = here[0].region
        spec.instance_type = here[0].instance_type
        return here[0]

    def custom_image_ok(self, image: str) -> bool:
        return False

    def _info(self, offer: Offer) -> Dict[str, Any]:
        return {"hourly_cents": round(offer.hourly_usd * 100), "os_options": offer.os_options, "gpu_type": offer.gpu_type,
                "instance_type": offer.instance_type, "region": offer.region}

    @staticmethod
    def cloud_init(public_key: str, extra: str = "") -> str:
        """Cloud-init for the image's default user `ubuntu`: this one key, and `extra` (runcmd and the like)."""
        return "#cloud-config\nssh_authorized_keys:\n  - " + json.dumps(one_line(public_key)) + "\n" + extra

    def _host(self, host_id: str, name: str, status: str, ip: Optional[str], tags: List[str]) -> Host:
        return Host(id=host_id, name=name, status=status, ip=ip or None, ssh_user=SSH_USER, ssh_port=22, tags=tags)
