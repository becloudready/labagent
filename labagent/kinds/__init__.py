"""The kinds of instance labagent can create. Each is a `labagent.engine.Kind`.

    vm         a rented GPU VM with ssh; with app=jupyter, one JupyterLab per GPU slice (or the whole VM): shadeform, lambda, nebius, jarvislabs, aws, azure, gcp
    container  a rented GPU pod with the cloud's own JupyterLab: runpod, nebius-devlab
"""
from __future__ import annotations

from typing import Dict, Optional

from ..engine import Kind


def all_kinds() -> Dict[str, Kind]:
    from .vm import GpuNotebooks
    from .container import GpuNotebooksContainer
    return {k.id: k for k in (GpuNotebooks(), GpuNotebooksContainer())}


def get(kind_id: str) -> Kind:
    kinds = all_kinds()
    if kind_id not in kinds:
        raise KeyError(f"unknown instance kind '{kind_id}'. Kinds: {', '.join(sorted(kinds))}")
    return kinds[kind_id]


def for_cloud(cloud: Optional[str]) -> Kind:
    """The kind a cloud runs: runpod rents containers, shadeform rents VMs. No cloud, or `auto`: a VM."""
    kinds = all_kinds()
    if cloud and cloud != "auto":
        hits = [k for k in kinds.values() if cloud in k.platforms]
        if len(hits) == 1:
            return hits[0]
        if not hits:
            raise KeyError(f"no instance kind runs on '{cloud}'. Clouds: {', '.join(sorted(c for k in kinds.values() for c in k.platforms))}")
    return kinds["vm"] if "vm" in kinds else next(iter(kinds.values()))


def by_store(store: str) -> Optional[Kind]:
    """The kind whose state folder is `store` (what instances.json and earlier releases call the pack)."""
    return next((k for k in all_kinds().values() if k.store == store), None)
