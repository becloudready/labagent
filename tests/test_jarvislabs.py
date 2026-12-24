"""JarvisLabs as a compute provider, against a fake of its regional backends (no network, no key, no cost).

The fake answers in the shapes JarvisLabs's open-source SDK reads (github.com/jarvislabs-ai/jarvislabs, read 2026-12-23): `misc/server_meta` rows with
`price_per_hour` per GPU, `misc/` success true for an INR account, `users/fetch` and `users/fetch/{id}`, `ssh/` as a list, `templates/vm/create` with a
`machine_id`, and destroy with `machine_id` as a query parameter. No real machine was created by these tests.
"""
import pytest

from labagent.compute import providers
from labagent.compute.errors import ComputeError
from labagent.compute.jarvislabs import JarvislabsProvider, family_of, parse_ssh, region_code
from labagent.compute.providers import ApiError, HostSpec, OfferQuery, catalog
from tests.test_gpu_notebooks import PUB1, PUB2, home  # noqa: F401  (home is a fixture)
from labagent.compute.providers import fingerprint_of

NOIDA, CHENNAI = "https://backendn.jarvislabs.net", "https://backendc.jarvislabs.net"
META = [
    {"gpu_type": "H100", "region": "india-noida-01", "num_free_devices": 8, "price_per_hour": 2.99, "vram": "80GB", "cpus_per_gpu": 16, "ram_per_gpu": 200, "workload_type": "vm"},
    {"gpu_type": "H100", "region": "india-noida-01", "num_free_devices": 8, "price_per_hour": 2.69, "vram": "80GB", "cpus_per_gpu": 16, "ram_per_gpu": 200, "workload_type": "container"},
    {"gpu_type": "L4", "region": "india-noida-01", "num_free_devices": 1, "effective_num_free_devices": 0, "price_per_hour": 0.44, "workload_type": "vm"},
    {"gpu_type": "RTX-PRO6000", "region": "india-chennai-01", "num_free_devices": 2, "price_per_hour": 1.39, "workload_type": "container"},
    {"gpu_type": "A100", "region": "europe-01", "num_free_devices": 4, "price_per_hour": 1.29, "workload_type": "container"},      # a region the SDK no longer serves
    {"gpu_type": "A30", "region": "india-noida-01", "num_free_devices": 4, "price_per_hour": None, "workload_type": "container"},     # no on-demand price
]


class FakeJarvis:
    def __init__(self, inr=False, keys=None, appear_after=0):
        self.calls, self.machines, self.n = [], {}, 100
        self.inr, self.appear_after = inr, appear_after
        self.keys = list(keys if keys is not None else [{"ssh_key": PUB1, "key_name": "first", "key_id": "k1", "user_id": "u"}])

    def __call__(self, method, base, path, params=None, body=None):
        self.calls.append((method, base, path, params, body))
        if method == "GET" and path == "misc/":
            return {"success": self.inr}
        if method == "GET" and path == "misc/server_meta":
            return {"server_meta": META, "cpu_meta": {}}
        if method == "GET" and path == "ssh/":
            return list(self.keys)
        if method == "POST" and path == "ssh/":
            self.keys.append({"ssh_key": body["ssh_key"], "key_name": body["key_name"], "key_id": f"k{len(self.keys) + 1}"})
            return {"success": True}
        if method == "POST" and path == "templates/vm/create":
            self.n += 1
            self.machines[self.n] = {"machine_id": self.n, "name": body["name"], "status": "Creating", "template": "vm", "region": body["region"],
                                     "gpu_type": body["gpu_type"], "num_gpus": body["num_gpus"], "hide": self.appear_after}
            return {"machine_id": self.n, "success": True}
        if method == "GET" and path == "users/fetch":
            return {"success": "true", "instances": [self._public(m) for m in self.machines.values() if not m["hide"]]}
        if method == "GET" and path.startswith("users/fetch/"):
            m = self.machines.get(int(path.rsplit("/", 1)[1]))
            if m is None or m["hide"]:
                if m is not None:
                    m["hide"] -= 1
                raise ApiError(404, '{"detail": "not found"}')
            return {"success": True, "instance": self._public(m)}
        if method == "POST" and path in ("templates/vm/destroy", "misc/destroy"):
            self.machines.pop(int(params["machine_id"]), None)
            return {"success": True}
        raise AssertionError(f"unexpected call {method} {base} {path}")

    @staticmethod
    def _public(m):
        return {k: v for k, v in m.items() if k != "hide"}

    def run(self, mid, ssh="ssh -p 11014 root@203.0.113.9"):
        self.machines[mid].update(status="Running", ssh_command=ssh, url="https://abc.notebooksn.jarvislabs.net/")


def prov(fake=None):
    return JarvislabsProvider(http=fake or FakeJarvis())


def test_registered_and_in_the_vm_kind(home):
    assert providers.PROVIDERS["jarvislabs"] is JarvislabsProvider
    row = next(c for c in catalog() if c["id"] == "jarvislabs")
    assert row["credentials"]["env_var"] == "JL_API_KEY" and row["credentials"]["configured"] is False
    from labagent.kinds.vm import GpuNotebooks
    assert "jarvislabs" in GpuNotebooks.platforms
    assert JarvislabsProvider.auto_delete is False and JarvislabsProvider.auto_pick is False


def test_no_key_says_where_to_put_it(home, monkeypatch):
    monkeypatch.delenv("JL_API_KEY", raising=False)
    with pytest.raises(ComputeError, match="JL_API_KEY.*jarvislabs.ai/settings/api-keys"):
        JarvislabsProvider()


def test_helpers():
    assert region_code("india-noida-01") == "IN2" and region_code("in1") == "IN1" and region_code("europe-01") == ""
    assert family_of("A100-80GB") == "A100_80G" and family_of("h100") == "H100" and family_of("RTX-PRO6000") == "RTX_PRO_6000"
    assert parse_ssh("ssh -p 11014 root@203.0.113.9") == ("root", "203.0.113.9", 11014)
    assert parse_ssh("ssh -o StrictHostKeyChecking=no ubuntu@203.0.113.7") == ("ubuntu", "203.0.113.7", 22)
    assert parse_ssh("") == (None, None, None)


def test_offers_cheapest_first_per_gpu_price_times_count():
    offers = prov().offers(OfferQuery())
    assert [(o.instance_type, o.kind, o.region, o.hourly_usd) for o in offers] == [
        ("RTX-PRO6000", "container", "IN1", 1.39), ("H100", "container", "IN2", 2.69), ("H100", "vm", "IN2", 2.99)]     # L4 has no free GPU, A30 no price, EU is gone
    h = offers[-1]
    assert (h.vendor, h.gpu_type, h.vram_gb, h.vcpus, h.memory_gb, h.storage_gb, h.area) == ("jarvislabs", "H100", 80, 16, 200, 100, "asia-pacific")
    eight = prov().offers(OfferQuery(instance_type="H100x8", kind="vm"))
    assert [(o.instance_type, o.num_gpus, o.hourly_usd) for o in eight] == [("H100x8", 8, 23.92)]
    assert prov().offers(OfferQuery(gpu_type="H100", num_gpus=9)) == []
    assert [o.instance_type for o in prov().offers(OfferQuery(available_only=False, gpu_type="L4"))] == ["L4"]


def test_offers_filters():
    p = prov()
    assert p.offers(OfferQuery(area="europe")) == [] and p.offers(OfferQuery(kind="baremetal")) == []
    assert [o.region for o in p.offers(OfferQuery(region="in1"))] == ["IN1"]
    assert [o.hourly_usd for o in p.offers(OfferQuery(max_price=2.7))] == [1.39, 2.69]
    assert p.offers(OfferQuery(vendor="runpod-secure")) == []


def test_inr_account_is_refused_not_shown_as_dollars():
    with pytest.raises(ComputeError, match="billed in INR"):
        prov(FakeJarvis(inr=True)).offers(OfferQuery())


def test_ssh_keys_list_and_add_once():
    fake = FakeJarvis()
    p = prov(fake)
    assert [(k.id, k.name, k.fingerprint) for k in p.ssh_keys()] == [("k1", "first", fingerprint_of(PUB1))]
    k, new = p.add_ssh_key("first", PUB1)
    assert (k.id, new) == ("k1", False)
    k, new = p.add_ssh_key("first", PUB2)                   # a different key with a taken name gets a suffix, and its id is read back
    assert new and k.id == "k2" and k.name.startswith("first-") and k.fingerprint == fingerprint_of(PUB2)
    assert sum(1 for c in fake.calls if c[0] == "POST" and c[2] == "ssh/") == 1
    with pytest.raises(ComputeError, match="not an OpenSSH public key"):
        p.add_ssh_key("x", "nonsense")


def test_create_wait_find_delete():
    fake = FakeJarvis(appear_after=1)                       # the new VM is not listed on the first read
    p = prov(fake)
    spec = HostSpec(name="labagent-a-very-long-instance-name-that-is-over-forty", instance_type="H100")
    info = p.validate(spec)
    assert info == {"hourly_cents": 299, "os_options": [], "gpu_type": "H100", "instance_type": "H100", "region": "IN2"}
    hid = p.create(spec)
    method, base, path, _, body = next(c for c in fake.calls if c[2] == "templates/vm/create")
    assert base == NOIDA and body["gpu_type"] == "H100" and body["num_gpus"] == 1 and body["hdd"] == 100 and body["region"] == "india-noida-01"
    assert body["name"] == spec.name[:40] and body["is_spot"] is False
    assert p.get(hid).status == "pending"                   # not listed yet, but this process made it
    assert JarvislabsProvider(http=fake).get(hid).status == "pending"      # now listed: Creating
    fake.run(int(hid))
    h = p.get(hid)
    assert (h.status, h.ip, h.ssh_user, h.ssh_port, h.url) == ("active", "203.0.113.9", "root", 11014, "https://abc.notebooksn.jarvislabs.net")
    assert p.find(spec.name, "labagent:any").id == hid and p.find("labagent-other", "t") is None
    p.delete(hid)
    assert ("POST", NOIDA, "templates/vm/destroy", {"machine_id": int(hid)}, None) in fake.calls
    assert p.get(hid) is None
    p.delete(hid)                                           # already gone: no error, no second destroy
    assert sum(1 for c in fake.calls if c[2] == "templates/vm/destroy") == 1


def test_create_goes_to_the_region_backend_and_needs_a_key():
    fake = FakeJarvis(keys=[])
    with pytest.raises(ComputeError, match="needs an SSH key"):
        prov(fake).validate(HostSpec(name="labagent-x", instance_type="H100"))
    with pytest.raises(ComputeError, match="not available as a JarvisLabs VM.*Available VMs: H100 IN2"):
        prov().validate(HostSpec(name="labagent-x", instance_type="RTX-PRO6000"))     # container only
    with pytest.raises(ComputeError, match="1 to 40"):
        prov().validate(HostSpec(name="bad name!", instance_type="H100"))


def test_rejected_key_is_a_clear_error():
    def http(*a, **k):
        raise ApiError(401, "{}")
    with pytest.raises(ComputeError, match="rejected the API key.*JL_API_KEY"):
        JarvislabsProvider(http=http).ssh_keys()


def test_the_next_step_hint_skips_containers_it_cannot_launch():
    from labagent.compute.cli import offers_text
    offers = prov().offers(OfferQuery())                    # the cheapest row is a container
    text = offers_text("jarvislabs", offers, len(offers), False)
    hint = text.split("Next,")[1]
    assert "--gpu H100" in hint and "region=IN2" in hint and "os=" not in hint and "ssh_key_id=<id>" in hint
    assert JarvislabsProvider.launch_containers is False and providers.Provider.launch_containers is True
