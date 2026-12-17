"""Rent compute from a cloud: what is on offer, what it costs, which SSH keys the account has, and the host lifecycle an instance needs.

Three layers, each usable without the one above it:

    labagent.compute.providers   the library. A `Provider` per cloud; no printing, no argparse, no instance-kind knowledge.
                                 `make("shadeform").offers(OfferQuery(gpu_type="H100"))`, `catalog()`.
    labagent cloud | offer | ssh-key ...   the command line (compute/cli.py): a thin printer over the library. `--json` is the wire format.
    labagent.kinds.*             the instance kinds (vm, container) import the library, never a specific cloud.

To add a cloud, subclass `Provider` in `providers.py`, give it an `id`, `title`, `capabilities` and `env_var`, and register it in `PROVIDERS`.
`labagent cloud list` then lists it, and every command takes it as `--cloud <id>`.
"""
from .errors import ComputeError
from .providers import Host, HostSpec, Offer, OfferQuery, Provider, SshKey, catalog, make

__all__ = ["ComputeError", "Host", "HostSpec", "Offer", "OfferQuery", "Provider", "SshKey", "catalog", "make"]
