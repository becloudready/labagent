"""JarvisLabs (jarvislabs.ai) as a compute provider: GPU VMs and containers in India.

JarvisLabs publishes an SDK, not a REST reference, so every call below is taken from its open-source SDK (github.com/jarvislabs-ai/jarvislabs,
MIT, read 2026-12-23: constants.py, transport.py, account.py, instances.py, ssh_keys.py, models.py, responses.py):

- Auth is `Authorization: Bearer <key>`; the key comes from jarvislabs.ai/settings/api-keys and is the SDK's JL_API_KEY.
- Each region has its own backend. Reads (`users/fetch`, `misc/server_meta`, `ssh/`, `misc/`) go to the default one (IN2); create and destroy go to
  the instance's region. Regions: IN1 india-chennai-01, IN2 india-noida-01, IN3 india-chennai-02.
- Offers come from `GET misc/server_meta`: one row per GPU type, region and workload_type (container or vm) with `price_per_hour` PER GPU (the SDK's
  deployment code multiplies it by the GPU count) and `num_free_devices` (or `effective_num_free_devices`).
- Prices are in the ACCOUNT'S currency: `GET misc/` answers success true for an INR account. labagent shows dollars only, so an INR account gets a clear
  refusal instead of rupees shown as dollars.
- labagent creates VMs only (`POST templates/vm/create`, then poll `users/fetch/{id}`). A VM needs at least one SSH key in the account (`ssh/`), which
  JarvisLabs installs on every VM; there is no per-VM key. The SDK's minimum VM disk is 100 GB.
- Containers (the default `pytorch` template) come with JarvisLabs's own JupyterLab and its own login, which labagent cannot set, so the container
  kind does not use this cloud. Container offers are still listed by `labagent offer list`.
- Destroy is `POST templates/vm/destroy?machine_id=` (`misc/destroy` for a container). It deletes the disk. Pause (not used) keeps billing for storage.
- There is no automatic deletion and no tags. labagent finds its own VM again by the exact name it gave it.

Not proven against a live account (as of 2026-12-23): checked only with a fake that answers in the SDK's shapes. The first real run should be a short one.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

from .errors import ComputeError
from .providers import USER_AGENT, ApiError, Host, HostSpec, Offer, OfferQuery, Provider, SshKey, credentials_path, fingerprint_of, free_key_name, read_secret

REGIONS = {"IN1": ("india-chennai-01", "https://backendc.jarvislabs.net"),
           "IN2": ("india-noida-01", "https://backendn.jarvislabs.net"),
           "IN3": ("india-chennai-02", "https://backendb.jarvislabs.net")}
DEFAULT_REGION = "IN2"
VENDOR = "jarvislabs"
REGION_NAME = "IN, India"                   # the country first, so area_of() files it under asia-pacific
VM_DISK_GB = 100                            # the SDK refuses less for a VM
NAME_MAX = 40                               # JarvisLabs: 1 to 40 letters, digits, spaces, - and _
NAME_RE = re.compile(r"[A-Za-z0-9_-]{1,40}")
VRAM_GB = {"H200": 141, "H100": 80, "A100-80GB": 80, "A100": 40, "L4": 24, "A30": 24, "RTX-PRO6000": 96}
SSH_RE = re.compile(r"(?:^|\s)-p\s*(\d+)")
USER_HOST_RE = re.compile(r"([A-Za-z0-9._-]+)@([A-Za-z0-9.:_-]+)")


def region_code(value: Any) -> str:
    """IN1/IN2/IN3 from either the display code or the internal id the API uses ("india-noida-01"). "" when unknown."""
    v = str(value or "").strip()
    if v.upper() in REGIONS:
        return v.upper()
    return next((code for code, (rid, _) in REGIONS.items() if rid == v.lower()), "")


def family_of(gpu_type: str) -> str:
    """The family other clouds use in labagent: A100-80GB is A100_80G, RTX-PRO6000 is RTX_PRO_6000; the rest are the same."""
    g = str(gpu_type or "").strip()
    return {"A100-80GB": "A100_80G", "RTX-PRO6000": "RTX_PRO_6000"}.get(g.upper(), g.upper())


def parse_ssh(command: str) -> Tuple[Optional[str], Optional[str], Optional[int]]:
    """(user, host, port) from the `ssh_command` JarvisLabs gives a running machine, e.g. `ssh -p 11014 root@203.0.113.9`."""
    m = USER_HOST_RE.search(command or "")
    p = SSH_RE.search(command or "")
    return (m.group(1) if m else None, m.group(2) if m else None, int(p.group(1)) if p else (22 if m else None))


def _ok(body: Any) -> bool:
    """The backend says success as true, "true" or, in places, the misspelt `sucess`."""
    if not isinstance(body, dict):
        return False
    v = body.get("success", body.get("sucess"))
    return v.lower() == "true" if isinstance(v, str) else bool(v)


def _msg(body: Any) -> str:
    if isinstance(body, dict):
        for k in ("message", "error", "detail"):
            if body.get(k):
                return str(body[k])[:300]
    return "no reason given"


def make_http(api_key: str):
    """call(method, base, path, params=None, body=None): one JSON request to one regional backend."""
    def call(method: str, base: str, path: str, params: Optional[dict] = None, body: Optional[dict] = None) -> Any:
        url = base.rstrip("/") + "/" + path.lstrip("/") + (("?" + urllib.parse.urlencode(params)) if params else "")
        req = urllib.request.Request(url, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": "Bearer " + api_key, "Content-Type": "application/json", "User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 (fixed https endpoints)
                raw = r.read()
        except urllib.error.HTTPError as e:
            raise ApiError(e.code, e.read().decode("utf-8", "replace")[:400])
        except (urllib.error.URLError, OSError):
            raise ComputeError(f"cannot reach {urllib.parse.urlparse(base).netloc} (network error)")
        return json.loads(raw) if raw.strip() else {}
    return call


class JarvislabsProvider(Provider):
    """JarvisLabs rents GPU VMs and containers by the hour, in India."""

    id = "jarvislabs"
    title = "JarvisLabs"
    capabilities = ("offers", "ssh_keys", "launch")
    env_var = "JL_API_KEY"                          # the name JarvisLabs's own SDK and CLI read
    key_file = "jarvislabs_api_key"
    auto_delete = False
    launch_containers = False                       # its containers carry JarvisLabs's own Jupyter login: listed, never launched
    auto_pick = False                               # not proven on a live account yet: used only when named with --cloud jarvislabs

    def __init__(self, api_key: Optional[str] = None, http=None):
        self.warnings: List[str] = []
        if http is None:
            key = api_key
            if not key:
                key, self.warnings = read_secret("jarvislabs", self.env_var, key_file=self.key_file)
            if not key:
                raise ComputeError(f"no JarvisLabs API key: set {self.env_var}, or put it under [jarvislabs] in {credentials_path()}, "
                                   f"or in ~/.labagent/keys/{self.key_file}. Get one at https://jarvislabs.ai/settings/api-keys")
            http = make_http(key)
        self._http = http
        self._fresh: set = set()                    # ids created by this process: right after create the API may not list them yet
        self._usd: Optional[bool] = None

    # ---- plumbing ----
    def _call(self, method: str, path: str, *, region: str = DEFAULT_REGION, params: Optional[dict] = None, body: Optional[dict] = None) -> Any:
        try:
            return self._http(method, REGIONS[region_code(region) or DEFAULT_REGION][1], path, params, body)
        except ApiError as e:
            if e.status in (401, 403):
                raise ComputeError(f"JarvisLabs rejected the API key (HTTP {e.status}). Check {self.env_var}, ~/.labagent/credentials "
                                   f"or ~/.labagent/keys/{self.key_file}")
            if e.status == 429:
                raise ComputeError("JarvisLabs says too many requests (HTTP 429): wait a minute and try again")
            raise

    @staticmethod
    def _fail(e: ApiError, what: str) -> ComputeError:
        detail = e.body
        try:
            detail = _msg(json.loads(e.body))
        except (ValueError, AttributeError):
            pass
        return ComputeError(f"JarvisLabs could not {what} ({e}): {str(detail)[:300]}")

    def _require_usd(self) -> None:
        if self._usd is None:
            try:
                self._usd = not _ok(self._call("GET", "misc/"))
            except ApiError as e:
                raise self._fail(e, "say which currency the account is billed in")
        if not self._usd:
            raise ComputeError("this JarvisLabs account is billed in INR, and labagent shows and compares prices in US dollars only. "
                               "Use JarvisLabs's own `jl` CLI for this account")

    @staticmethod
    def _host(d: Dict[str, Any]) -> Host:
        raw = str(d.get("status") or "Creating")
        status = {"running": "active", "creating": "pending", "resuming": "pending", "pausing": "stopped", "paused": "stopped",
                  "destroying": "deleting", "destroyed": "deleted", "failed": "failed"}.get(raw.lower(), raw.lower())
        user, host, port = parse_ssh(str(d.get("ssh_command") or d.get("ssh_str") or ""))
        ip = d.get("public_ip") or host
        if status == "active" and not ip:
            status = "pending"                      # running, but no address to log in to yet
        return Host(id=str(d.get("machine_id")), name=str(d.get("name") or d.get("instance_name") or ""), status=status, ip=ip or None,
                    ssh_user=user or "root", ssh_port=port, tags=[], url=(str(d["url"]).rstrip("/") if d.get("url") else None))

    def _instances(self) -> List[Dict[str, Any]]:
        try:
            body = self._call("GET", "users/fetch") or {}
        except ApiError as e:
            raise self._fail(e, "list instances")
        if not _ok(body):
            raise ComputeError(f"JarvisLabs could not list instances: {_msg(body)}")
        return [d for d in body.get("instances") or [] if isinstance(d, dict) and d.get("machine_id") is not None]

    def _raw(self, host_id: str) -> Optional[Dict[str, Any]]:
        try:
            body = self._call("GET", f"users/fetch/{urllib.parse.quote(str(host_id), safe='')}") or {}
        except ApiError as e:
            if e.status == 404:
                return None
            raise self._fail(e, "read the instance")
        return body.get("instance") if _ok(body) and body.get("instance") else None

    # ---- offers ----
    def offers(self, query: OfferQuery) -> List[Offer]:
        if query.kind not in (None, "", "vm", "container"):
            return []                               # no bare metal here
        if query.area not in (None, "", "any", "asia-pacific"):
            return []                               # every JarvisLabs region is in India
        self._require_usd()
        try:
            meta = self._call("GET", "misc/server_meta") or {}
        except ApiError as e:
            raise self._fail(e, "list GPU types")
        shape = re.fullmatch(r"(?i)([A-Za-z0-9_-]+?)x(\d+)", (query.instance_type or "").strip())
        count = query.num_gpus or (int(shape.group(2)) if shape else 1)
        out: List[Offer] = []
        for g in meta.get("server_meta") or []:
            code, gpu = region_code(g.get("region")), str(g.get("gpu_type") or "")
            per_gpu = g.get("price_per_hour")
            if not code or not gpu or not per_gpu:
                continue                            # a deprecated region, or a row with no on-demand price
            kind = "vm" if g.get("workload_type") == "vm" else "container"
            free = g.get("effective_num_free_devices")
            free = int(free if free is not None else (g.get("num_free_devices") or 0))
            family, price = family_of(gpu), round(float(per_gpu) * count, 2)
            itype = gpu if count == 1 else f"{gpu}x{count}"
            want = (query.instance_type or "").strip().lower()
            if want and want not in (itype.lower(), f"{family.lower()}x{count}") and not (count == 1 and want in (gpu.lower(), family.lower())):
                continue
            if query.gpu_type and query.gpu_type.lower() not in (family.lower(), gpu.lower()):
                continue
            if (query.kind and query.kind != kind) or (query.vendor and query.vendor.lower() != VENDOR) or (query.region and region_code(query.region) != code):
                continue
            if (query.max_price is not None and price > query.max_price) or (query.available_only and free < count):
                continue
            vram = VRAM_GB.get(gpu.upper()) or int(re.sub(r"\D", "", str(g.get("vram") or "")) or 0)
            out.append(Offer(instance_type=itype, vendor=VENDOR, region=code, hourly_usd=price, available=free >= count, region_name=f"{REGION_NAME} {code}",
                             gpu_type=family, num_gpus=count, vram_gb=vram, vcpus=int(g.get("cpus_per_gpu") or 0) * count,
                             memory_gb=int(g.get("ram_per_gpu") or 0) * count, storage_gb=VM_DISK_GB if kind == "vm" else 0, kind=kind,
                             area_hint="asia-pacific"))
        out.sort(key=lambda o: (o.hourly_usd, o.kind != "vm", o.region, o.instance_type))
        return out

    # ---- ssh keys ----
    def ssh_keys(self) -> List[SshKey]:
        try:
            body = self._call("GET", "ssh/")
        except ApiError as e:
            raise self._fail(e, "list SSH keys")
        return [SshKey(id=str(k["key_id"]), name=str(k.get("key_name") or ""), fingerprint=fingerprint_of(k.get("ssh_key") or ""))
                for k in (body if isinstance(body, list) else []) if isinstance(k, dict) and k.get("key_id")]

    def add_ssh_key(self, name: str, public_key: str) -> Tuple[SshKey, bool]:
        want = fingerprint_of(public_key)
        if not want:
            raise ComputeError("that is not an OpenSSH public key line (expected: ssh-ed25519 AAAA... comment)")
        have = self.ssh_keys()
        for k in have:
            if k.fingerprint == want:
                return k, False
        name = free_key_name(name, have, want)
        try:
            body = self._call("POST", "ssh/", body={"ssh_key": " ".join(public_key.split()[:3]), "key_name": name})
        except ApiError as e:
            raise self._fail(e, "add the SSH key")
        if not _ok(body):
            raise ComputeError(f"JarvisLabs did not add the SSH key: {_msg(body)}")
        got = next((k for k in self.ssh_keys() if k.fingerprint == want), None)      # the add call returns no id: read it back
        if got is None:
            raise ComputeError("JarvisLabs accepted the SSH key but does not list it: run `labagent ssh-key list --cloud jarvislabs`")
        return got, True

    # ---- host lifecycle (VMs) ----
    @staticmethod
    def _name(spec_name: str) -> str:
        return spec_name[:NAME_MAX]

    def validate(self, spec: HostSpec) -> Dict[str, Any]:
        if not NAME_RE.fullmatch(self._name(spec.name)):
            raise ComputeError("the host name must be 1 to 40 letters, digits, - or _")
        offers = [o for o in self.offers(OfferQuery(instance_type=spec.instance_type, kind="vm")) if not spec.region or o.region == region_code(spec.region)]
        if not offers:
            menu = "; ".join(f"{o.instance_type} {o.region} ${o.hourly_usd:.2f}/h" for o in self.offers(OfferQuery(kind="vm"))[:6]) or "none available right now"
            raise ComputeError(f"{spec.instance_type} is not available as a JarvisLabs VM" + (f" in {spec.region}" if spec.region else "") +
                               f". Available VMs: {menu}. See all: labagent offer list --cloud jarvislabs --kind vm")
        if not self.ssh_keys():
            raise ComputeError("a JarvisLabs VM needs an SSH key in the account: run labagent ssh-key add --cloud jarvislabs --name labagent")
        best = offers[0]
        return {"hourly_cents": round(best.hourly_usd * 100), "os_options": [], "gpu_type": best.gpu_type, "instance_type": best.instance_type, "region": best.region}

    def find(self, name: str, tag: str) -> Optional[Host]:
        """JarvisLabs has no tags: the exact name labagent gave the VM (labagent-<instance>) is the match. `tag` is not stored there."""
        want = self._name(name)
        for d in self._instances():
            h = self._host(d)
            if h.name == want and h.status not in ("deleting", "deleted"):
                return h
        return None

    def create(self, spec: HostSpec) -> str:
        info = self.validate(spec)
        gpu = re.sub(r"(?i)x\d+$", "", info["instance_type"])
        count = int(re.search(r"(?i)x(\d+)$", info["instance_type"]).group(1)) if re.search(r"(?i)x\d+$", info["instance_type"]) else 1
        region = info["region"]
        body = {"gpu_type": gpu, "num_gpus": count, "hdd": VM_DISK_GB, "region": REGIONS[region][0], "name": self._name(spec.name), "is_spot": False,
                "duration": "hour", "disk_type": "ssd", "http_ports": ",".join(str(int(p)) for p in spec.ports), "script_id": None, "script_args": "",
                "fs_id": None, "arguments": ""}
        try:
            made = self._call("POST", "templates/vm/create", region=region, body=body) or {}
        except ApiError as e:
            raise self._fail(e, "create the VM")
        if not made.get("machine_id"):
            raise ComputeError(f"JarvisLabs did not create the VM: {_msg(made)}")
        hid = str(made["machine_id"])
        self._fresh.add(hid)
        return hid

    def get(self, host_id: str) -> Optional[Host]:
        d = self._raw(host_id)
        if d is None:
            return Host(id=str(host_id), status="pending") if str(host_id) in self._fresh else None
        self._fresh.discard(str(host_id))
        return self._host(d)

    def delete(self, host_id: str) -> None:
        d = self._raw(host_id)
        if d is None:
            return                                  # already gone
        if str(d.get("status") or "").lower() in ("destroying", "destroyed"):
            return
        endpoint = "templates/vm/destroy" if str(d.get("template") or d.get("framework") or "") == "vm" else "misc/destroy"
        region = region_code(d.get("region")) or DEFAULT_REGION
        try:
            body = self._call("POST", endpoint, region=region, params={"machine_id": d.get("machine_id")}) or {}
        except ApiError as e:
            if e.status == 404:
                return
            raise self._fail(e, "destroy the VM")
        if not _ok(body):
            again = self._raw(host_id)
            if again is not None and str(again.get("status") or "").lower() not in ("destroying", "destroyed"):
                raise ComputeError(f"JarvisLabs did not destroy {host_id}: {_msg(body)}. Check https://jarvislabs.ai and destroy it there")
