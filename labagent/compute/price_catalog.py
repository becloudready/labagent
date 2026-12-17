"""List prices of the hyperscalers' GPU machines (AWS, Azure, Google Cloud), from dstack's public gpuhunt catalog.

The three clouds have no single price API that works without an account (AWS and Google need credentials, and their full price files are
hundreds of megabytes). dstack publishes one small catalog per cloud, refreshed daily, with every instance type, region and on-demand price:
https://dstack-gpu-pricing.s3.eu-west-1.amazonaws.com/v3/<cloud>/version, then .../<cloud>/<version>/catalog.zip (a CSV inside).
It is undocumented, so labagent treats it as a price list, not a promise: the cloud's own bill is what counts, and a row says the cloud
sells that shape in that region, not that your account has capacity or quota for it (each provider checks quota before it creates anything).

Kept out: spot rows (a spot VM can be taken back in the middle of a class), rows with no GPU, fractional GPUs (a slice of a card behind a
vGPU driver, which has no MIG or Docker GPU access), Google's calendar-mode (DWS) rows, and machines too small to run a lab (under 4 vCPUs or 15 GB).
"""
from __future__ import annotations

import csv
import io
import json
import time
import urllib.error
import urllib.request
import zipfile
from dataclasses import dataclass
from typing import Callable, Dict, List, Optional

from .errors import ComputeError
from .providers import USER_AGENT

BASE = "https://dstack-gpu-pricing.s3.eu-west-1.amazonaws.com/v3"
TTL_S = 3600
MIN_VCPUS = 4
MIN_MEMORY_GB = 15
# A whole card's memory, in GB. A row that shows clearly less is a fraction of a card (Azure NV*_A10_v5, AWS G6f) and is kept out.
FULL_VRAM = {"T4": 16, "L4": 24, "A10": 24, "A10G": 24, "L40S": 48, "A100": 40, "H100": 80, "H200": 141, "B200": 180, "V100": 16,
             "RTXPRO6000": 96, "A40": 48, "P100": 16}


@dataclass
class Row:
    instance_type: str
    location: str           # AWS and Azure: a region. Google: a zone (us-east4-c)
    hourly_usd: float
    vcpus: int
    memory_gb: int
    gpu_type: str
    num_gpus: int
    vram_gb: int


Fetch = Callable[[str], bytes]


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 (fixed https endpoint)
            return r.read()
    except urllib.error.HTTPError as e:
        raise ComputeError(f"the GPU price catalog answered HTTP {e.code} ({url.split('/v3/')[-1]})")
    except (urllib.error.URLError, OSError):
        raise ComputeError("cannot reach the GPU price catalog (dstack-gpu-pricing.s3.eu-west-1.amazonaws.com): network error")


def _num(value: str) -> float:
    try:
        return float(value) if value not in ("", None) else 0.0
    except ValueError:
        return 0.0


def parse(text: str) -> List[Row]:
    out: List[Row] = []
    for r in csv.DictReader(io.StringIO(text)):
        count, price = int(_num(r.get("gpu_count", ""))), _num(r.get("price", ""))
        gpu = str(r.get("gpu_name") or "").strip()
        if count < 1 or price <= 0 or str(r.get("spot")) == "True" or not gpu:
            continue
        try:
            if json.loads(r.get("provider_data") or "{}").get("is_dws_calendar_mode"):
                continue
        except ValueError:
            pass
        vram = _num(r.get("gpu_memory", ""))
        if gpu in FULL_VRAM and vram and vram < FULL_VRAM[gpu] * 0.9:
            continue
        vcpus, memory = int(_num(r.get("cpu", ""))), int(_num(r.get("memory", "")))
        if vcpus < MIN_VCPUS or memory < MIN_MEMORY_GB:
            continue
        out.append(Row(instance_type=str(r["instance_name"]), location=str(r["location"]), hourly_usd=round(price, 4), vcpus=vcpus, memory_gb=memory,
                       gpu_type=gpu, num_gpus=count, vram_gb=int(vram or FULL_VRAM.get(gpu, 0))))
    return out


_CACHE: Dict[str, tuple] = {}


def load(cloud: str, fetch: Optional[Fetch] = None, clock: Callable[[], float] = time.time) -> List[Row]:
    """Every GPU row for aws, azure or gcp. Kept in memory for an hour, so one launch reads it once."""
    hit = _CACHE.get(cloud)
    if hit and clock() - hit[0] < TTL_S and fetch is None:
        return hit[1]
    get = fetch or _get
    version = get(f"{BASE}/{cloud}/version").decode("utf-8", "replace").strip()
    if not version or "/" in version or len(version) > 64:
        raise ComputeError(f"the GPU price catalog gave an odd version for {cloud}")
    blob = get(f"{BASE}/{cloud}/{version}/catalog.zip")
    try:
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            text = z.read(f"{cloud}.csv").decode("utf-8")
    except (zipfile.BadZipFile, KeyError):
        raise ComputeError(f"the GPU price catalog for {cloud} could not be read (version {version})")
    rows = parse(text)
    if fetch is None:
        _CACHE[cloud] = (clock(), rows)
    return rows
