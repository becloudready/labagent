"""AWS, Azure and Google Cloud providers: a fake command line tool and a fake price catalog. Nothing here reaches a cloud."""
import io
import json
import subprocess
import zipfile

import pytest

from labagent.compute import price_catalog, providers
from labagent.compute.aws import AwsProvider
from labagent.compute.azure import AzureProvider, azure_area
from labagent.compute.errors import ComputeError
from labagent.compute.gcp import GcpProvider
from labagent.compute.hyperscaler import dns_name
from labagent.compute.providers import HostSpec, OfferQuery
from labagent.kinds.vm import GpuNotebooks

KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq0vVhJ9bcTc0JK3e1FQm1oVuv1aVYn0n3D7fXl0rWs me@laptop"
HEADER = "instance_name,location,price,cpu,memory,gpu_count,gpu_name,gpu_memory,spot,disk_size,gpu_vendor,flags,cpu_arch,provider_data\n"


def row(name, loc, price, cpu, mem, n, gpu, vram, spot="False", data="{}"):
    return f'{name},{loc},{price},{cpu},{mem},{n},{gpu},{vram},{spot},,nvidia,,x86,"{data}"\n'


AWS_CSV = HEADER + "".join([
    row("p5.4xlarge", "us-east-1", 6.88, 16, 256, 1, "H100", 80),
    row("p5.4xlarge", "eu-north-1", 7.36, 16, 256, 1, "H100", 80),
    row("p5.4xlarge", "us-east-1", 2.10, 16, 256, 1, "H100", 80, spot="True"),          # spot: out
    row("p5.48xlarge", "us-east-1", 55.04, 192, 2048, 8, "H100", 80),
    row("g6.xlarge", "us-east-2", 0.8048, 4, 16, 1, "L4", 24),
    row("g6.xlarge", "us-east-1-wl1-bos1", 0.90, 4, 16, 1, "L4", 24),                   # wavelength zone: out
    row("g6f.large", "us-east-1", 0.20, 2, 8, 1, "L4", 3),                              # fraction of a card: out
    row("t3.large", "us-east-1", 0.08, 2, 8, 0, "", ""),                                # no GPU: out
])
GCP_CSV = HEADER + "".join([
    row("g2-standard-4", "us-east4-c", 0.706352, 4, 16, 1, "L4", 24),
    row("g2-standard-8", "us-east4-c", 0.852663, 8, 32, 1, "L4", 24),
    row("n1-standard-4", "us-central1-a", 0.539999, 4, 15, 1, "T4", 16),
    row("n1-standard-1", "us-central1-a", 0.397712, 1, 3.75, 1, "T4", 16),              # too small for a lab: out
    row("n1-standard-16", "us-central1-a", 1.5, 16, 60, 2, "T4", 16),
    row("a4-highgpu-8g", "asia-south2-c", 114.0, 224, 3968, 8, "B200", 180, data='{""is_dws_calendar_mode"": true}'),   # calendar mode: out
])
AZURE_CSV = HEADER + "".join([
    row("Standard_NC4as_T4_v3", "eastus", 0.526, 4, 28, 1, "T4", 16),
    row("Standard_NC4as_T4_v3", "westeurope", 0.6, 4, 28, 1, "T4", 16),
    row("Standard_NV6ads_A10_v5", "eastus", 0.454, 6, 55, 1, "A10", 4.0),               # a sixth of an A10: out
])
PRICES = {"aws": price_catalog.parse(AWS_CSV), "gcp": price_catalog.parse(GCP_CSV), "azure": price_catalog.parse(AZURE_CSV)}


class Cli:
    """A fake aws/az/gcloud: answers are picked by the longest matching start of the argv (without the tool name)."""

    def __init__(self, answers=None):
        self.answers = dict(answers or {})
        self.calls = []

    def __call__(self, argv, **kw):
        self.calls.append(argv)
        args = " ".join(argv[1:])
        best = max((k for k in self.answers if args.startswith(k)), key=len, default=None)
        rc, out = self.answers.get(best, (0, {}))
        text = out if isinstance(out, str) else json.dumps(out)
        return subprocess.CompletedProcess(argv, rc, stdout=text if rc == 0 else "", stderr=text if rc else "")

    def called(self, start):
        return [c for c in self.calls if " ".join(c[1:]).startswith(start)]


def prices(cloud):
    return PRICES[cloud]


def spec(**kw):
    base = dict(name="labagent-demo", instance_type="H100", region="us-east-1", ssh_public_key=KEY, hours=4,
                tags=["labagent", "labagent:gpu-notebooks:demo"])
    base.update(kw)
    return HostSpec(**base)


# ---- the price catalog ----

def test_catalog_keeps_only_whole_on_demand_gpu_machines_big_enough_for_a_lab():
    aws = PRICES["aws"]
    assert {(r.instance_type, r.location) for r in aws} == {("p5.4xlarge", "us-east-1"), ("p5.4xlarge", "eu-north-1"), ("p5.48xlarge", "us-east-1"),
                                                            ("g6.xlarge", "us-east-2"), ("g6.xlarge", "us-east-1-wl1-bos1")}
    assert all(r.instance_type != "a4-highgpu-8g" for r in PRICES["gcp"]) and all(r.instance_type != "n1-standard-1" for r in PRICES["gcp"])
    assert [r.instance_type for r in PRICES["azure"]] == ["Standard_NC4as_T4_v3", "Standard_NC4as_T4_v3"]


def test_catalog_load_reads_the_version_then_the_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("aws.csv", AWS_CSV)
    asked = []

    def fetch(url):
        asked.append(url)
        return b"20261217-1\n" if url.endswith("/version") else buf.getvalue()
    rows = price_catalog.load("aws", fetch=fetch)
    assert asked == [f"{price_catalog.BASE}/aws/version", f"{price_catalog.BASE}/aws/20261217-1/catalog.zip"] and len(rows) == 5


def test_catalog_refuses_an_odd_version():
    with pytest.raises(ComputeError, match="odd version"):
        price_catalog.load("aws", fetch=lambda url: b"../../etc")


# ---- AWS ----

def aws(answers=None):
    return AwsProvider(run=Cli(answers), prices=prices, clock=lambda: 1_000_000)


def test_aws_offers_match_the_shared_shape_name_and_leave_out_local_zones():
    p = aws()
    assert [(o.instance_type, o.region, o.hourly_usd) for o in p.offers(OfferQuery(instance_type="H100"))] == [("p5.4xlarge", "us-east-1", 6.88),
                                                                                                           ("p5.4xlarge", "eu-north-1", 7.36)]
    assert [o.instance_type for o in p.offers(OfferQuery(instance_type="H100x8"))] == ["p5.48xlarge"]
    assert [o.region for o in p.offers(OfferQuery(gpu_type="L4"))] == ["us-east-2"]
    assert [o.region for o in p.offers(OfferQuery(instance_type="H100", area="europe"))] == ["eu-north-1"]
    assert all(o.vendor == "aws" and o.kind == "vm" for o in p.offers(OfferQuery()))


def test_aws_validate_refuses_when_the_g_or_p_quota_is_too_small():
    p = aws({"service-quotas get-service-quota": (0, {"Quota": {"QuotaName": "Running On-Demand P instances", "Value": 0.0}})})
    with pytest.raises(ComputeError, match="may run 0 vCPUs of on-demand P instances in us-east-1.*needs 16.*servicequotas"):
        p.validate(spec())


def test_aws_validate_passes_with_quota_and_names_the_machine():
    p = aws({"service-quotas get-service-quota": (0, {"Quota": {"QuotaName": "Running On-Demand P instances", "Value": 192.0}})})
    info = p.validate(spec())
    assert info["instance_type"] == "p5.4xlarge" and info["hourly_cents"] == 688


def test_aws_a_quota_with_another_name_is_not_trusted():
    p = aws({"service-quotas get-service-quota": (0, {"Quota": {"QuotaName": "Something else", "Value": 0.0}})})
    assert p.validate(spec())["instance_type"] == "p5.4xlarge"


def test_aws_expired_login_says_how_to_log_in():
    p = aws({"sts get-caller-identity": (255, "Your session has expired. Please reauthenticate using 'aws login'.")})
    with pytest.raises(ComputeError, match="not logged in.*aws login"):
        p.validate(spec())


def test_aws_validate_without_a_region_lists_where_it_is_sold(monkeypatch):
    monkeypatch.delenv("AWS_REGION", raising=False)
    monkeypatch.delenv("AWS_DEFAULT_REGION", raising=False)
    p = aws({"configure get region": (1, "")})
    with pytest.raises(ComputeError, match="set region.*us-east-1 p5.4xlarge"):
        p.validate(spec(region=None))
    with pytest.raises(ComputeError, match="no H100 in ap-south-1.*us-east-1"):
        p.validate(spec(region="ap-south-1"))


def test_aws_create_terminates_on_shutdown_and_arms_the_deadline_at_every_boot():
    cli = Cli({"ssm get-parameter": (0, {"Parameter": {"Value": "ami-0123456789abcdef0"}}),
               "ec2 describe-images": (0, {"Images": [{"RootDeviceName": "/dev/sda1"}]}),
               "ec2 describe-vpcs": (0, {"Vpcs": [{"VpcId": "vpc-1"}]}),
               "ec2 describe-security-groups": (0, {"SecurityGroups": []}),
               "ec2 create-security-group": (0, {"GroupId": "sg-9"}),
               "ec2 run-instances": (0, {"Instances": [{"InstanceId": "i-abc"}]})})
    p = AwsProvider(run=cli, prices=prices, clock=lambda: 1_000_000)
    assert p.create(spec()) == "us-east-1/i-abc"
    assert "base-oss-nvidia-driver-gpu-ubuntu-24.04" in " ".join(cli.called("ssm get-parameter")[0])
    assert "--ip-permissions" in cli.called("ec2 authorize-security-group-ingress")[0]
    run = cli.called("ec2 run-instances")[0]
    arg = dict(zip(run[::1], run[1::1]))
    assert arg["--instance-type"] == "p5.4xlarge" and arg["--instance-initiated-shutdown-behavior"] == "terminate"
    assert arg["--security-group-ids"] == "sg-9" and '"VolumeSize":300' in arg["--block-device-mappings"]
    ud = arg["--user-data"]
    assert ud.startswith("#cloud-config\nssh_authorized_keys:\n") and "me@laptop" in ud and "bootcmd:" in ud and f"d={1_000_000 + 4 * 3600}" in ud
    tags = json.loads(arg["--tag-specifications"])
    assert {"Key": "labagent-1", "Value": "labagent:gpu-notebooks:demo"} in tags[0]["Tags"] and tags[1]["ResourceType"] == "volume"


def test_aws_get_find_and_delete():
    live = {"Reservations": [{"Instances": [{"InstanceId": "i-abc", "State": {"Name": "running"}, "PublicIpAddress": "3.3.3.3",
                                              "Tags": [{"Key": "Name", "Value": "labagent-demo"}, {"Key": "labagent-1", "Value": "labagent:gpu-notebooks:demo"}]}]}]}
    p = aws({"ec2 describe-instances": (0, live)})
    h = p.get("us-east-1/i-abc")
    assert (h.status, h.ip, h.ssh_user) == ("active", "3.3.3.3", "ubuntu")
    p.region_hint = "us-east-1"
    assert p.find("labagent-demo", "labagent:gpu-notebooks:demo").id == "us-east-1/i-abc"
    assert p.find("labagent-demo", "labagent:gpu-notebooks:other") is None
    gone = aws({"ec2 describe-instances": (254, "An error occurred (InvalidInstanceID.NotFound)"),
                "ec2 terminate-instances": (254, "An error occurred (InvalidInstanceID.NotFound)")})
    assert gone.get("us-east-1/i-abc") is None
    gone.delete("us-east-1/i-abc")                       # already gone is fine
    with pytest.raises(ComputeError, match="not an AWS host id"):
        gone.get("i-abc")


def test_aws_has_no_key_list():
    with pytest.raises(ComputeError, match="installed on each VM"):
        aws().ssh_keys()


# ---- Google Cloud ----

def gcp(answers=None, monkeypatch=None):
    base = {"config get-value project": (0, "my-project"), "config get-value compute/zone": (0, "")}
    base.update(answers or {})
    return GcpProvider(run=Cli(base), prices=prices)


def test_gcp_offers_name_attached_gpus_and_take_a_region_or_a_zone():
    p = gcp()
    assert [o.instance_type for o in p.offers(OfferQuery(gpu_type="T4"))] == ["n1-standard-4+t4", "n1-standard-16+t4x2"]
    assert [o.instance_type for o in p.offers(OfferQuery(instance_type="T4"))] == ["n1-standard-4+t4"]
    assert [o.instance_type for o in p.offers(OfferQuery(instance_type="L4", region="us-east4"))] == ["g2-standard-4", "g2-standard-8"]
    assert all(o.area == "north-america" for o in p.offers(OfferQuery()))


def test_gcp_validate_refuses_when_the_project_has_no_gpu_quota():
    p = gcp({"compute project-info describe": (0, {"quotas": [{"metric": "GPUS_ALL_REGIONS", "limit": 0.0, "usage": 0.0}]}),
             "compute regions describe": (0, {"quotas": []})})
    with pytest.raises(ComputeError, match="GPUS_ALL_REGIONS.*Nothing was created"):
        p.validate(spec(instance_type="L4", region="us-east4"))


def test_gcp_validate_checks_the_regional_gpu_quota():
    p = gcp({"compute project-info describe": (0, {"quotas": [{"metric": "GPUS_ALL_REGIONS", "limit": 8.0, "usage": 0.0}]}),
             "compute regions describe": (0, {"quotas": [{"metric": "NVIDIA_T4_GPUS", "limit": 1.0, "usage": 0.0}]})})
    with pytest.raises(ComputeError, match="1 more NVIDIA_T4_GPUS in us-central1.*has 2"):
        p.validate(spec(instance_type="T4x2", region="us-central1"))
    assert p.validate(spec(instance_type="T4", region="us-central1-a"))["instance_type"] == "n1-standard-4+t4"


def test_gcp_create_attaches_gpus_and_lets_google_delete_the_vm():
    p = gcp({"compute firewall-rules describe": (1, "ERROR: The resource 'projects/my-project/global/firewalls/labagent-web' was not found")})
    assert p.create(spec(name="labagent-Demo_1", instance_type="T4", region="us-central1")) == "us-central1-a/labagent-demo-1"
    cli = p._run
    assert cli.called("compute firewall-rules create labagent-web")
    run = cli.called("compute instances create")[0]
    arg = dict(zip(run, run[1:]))
    assert arg["--machine-type"] == "n1-standard-4" and arg["--accelerator"] == "type=nvidia-tesla-t4,count=1"
    assert arg["--max-run-duration"] == "4h" and arg["--instance-termination-action"] == "DELETE"
    assert arg["--image-family"] == "common-cu129-ubuntu-2404-nvidia-580" and arg["--boot-disk-type"] == "pd-balanced"
    assert arg["--metadata"].startswith("^##^ssh-keys=ubuntu:ssh-ed25519 ") and "labagent-1=labagent-gpu-notebooks-demo" in arg["--labels"]


def test_gcp_get_and_delete():
    d = {"name": "labagent-demo", "zone": "https://x/zones/us-east4-c", "status": "RUNNING",
         "networkInterfaces": [{"accessConfigs": [{"natIP": "34.1.1.1"}]}], "labels": {"labagent-1": "labagent-gpu-notebooks-demo"}}
    p = gcp({"compute instances describe": (0, d), "compute instances list": (0, [d])})
    h = p.get("us-east4-c/labagent-demo")
    assert (h.status, h.ip, h.id) == ("active", "34.1.1.1", "us-east4-c/labagent-demo")
    assert p.find("labagent-demo", "labagent:gpu-notebooks:demo").id == "us-east4-c/labagent-demo"
    gone = gcp({"compute instances describe": (1, "ERROR: The resource ... was not found"), "compute instances delete": (1, "was not found")})
    assert gone.get("us-east4-c/labagent-demo") is None
    gone.delete("us-east4-c/labagent-demo")


def test_dns_name():
    assert dns_name("labagent-Demo_1") == "labagent-demo-1" and dns_name("9lab").startswith("l-")


# ---- Azure ----

def azure(answers=None):
    return AzureProvider(run=Cli(answers), prices=prices)


def test_azure_areas():
    assert [azure_area(r) for r in ("eastus", "westus2", "canadacentral", "westeurope", "uksouth", "japaneast", "southeastasia", "brazilsouth")] == \
        ["north-america", "north-america", "north-america", "europe", "europe", "asia-pacific", "asia-pacific", ""]


def test_azure_validate_refuses_a_size_restricted_for_the_subscription():
    p = azure({"rest --method get": (0, {"value": [{"name": "Standard_NC4as_T4_v3", "resourceType": "virtualMachines", "family": "Standard NCASv3_T4 Family",
                                                    "restrictions": [{"type": "Location", "reasonCode": "NotAvailableForSubscription"}]}]})})
    with pytest.raises(ComputeError, match="restricted for your subscription in eastus"):
        p.validate(spec(instance_type="T4", region="eastus"))


def test_azure_validate_refuses_when_the_family_has_no_free_vcpus():
    # the shapes Azure returned on 2026-12-17 (numbers come back as strings)
    p = azure({"rest --method get": (0, {"value": [{"name": "Standard_NC4as_T4_v3", "resourceType": "virtualMachines", "family": "Standard NCASv3_T4 Family",
                                                    "restrictions": []}]}),
               "vm list-usage": (0, [{"name": {"value": "cores"}, "currentValue": "0", "limit": "10"},
                                     {"name": {"value": "Standard NCASv3_T4 Family"}, "currentValue": "0", "limit": "0"}])})
    with pytest.raises(ComputeError, match="0 more vCPUs of Standard NCASv3_T4 Family in eastus.*needs 4"):
        p.validate(spec(instance_type="T4", region="eastus"))


def test_azure_create_puts_everything_in_one_group_and_drops_it_when_the_vm_fails():
    p = azure({"vm create": (1, "ERROR: (SkuNotAvailable) The requested VM size is currently not available")})
    with pytest.raises(ComputeError, match="resource group labagent-demo-rg is being deleted.*SkuNotAvailable.*another region"):
        p.create(spec(instance_type="T4", region="eastus"))
    cli = p._run
    assert cli.called("group create --name labagent-demo-rg --location eastus")
    vm = cli.called("vm create")[0]
    arg = dict(zip(vm, vm[1:]))
    assert arg["--image"] == "microsoft-dsvm:ubuntu-hpc:2204:latest" and arg["--admin-username"] == "ubuntu" and arg["--ssh-key-values"].endswith("me@laptop")
    assert cli.called("group delete --name labagent-demo-rg --yes --no-wait")


def test_azure_create_opens_web_ports_and_get_reads_the_vm():
    p = azure({"vm show": (0, {"name": "labagent-demo", "powerState": "VM running", "provisioningState": "Succeeded", "publicIps": "20.1.1.1",
                               "tags": {"labagent-1": "labagent:gpu-notebooks:demo"}})})
    assert p.create(spec(instance_type="T4", region="eastus")) == "labagent-demo-rg/labagent-demo"
    assert p._run.called("vm open-port --resource-group labagent-demo-rg --name labagent-demo --port 80,443")
    h = p.get("labagent-demo-rg/labagent-demo")
    assert (h.status, h.ip) == ("active", "20.1.1.1")
    assert p.find("labagent-demo", "labagent:gpu-notebooks:demo").id == "labagent-demo-rg/labagent-demo"
    with pytest.raises(ComputeError, match="not an Azure host id"):
        p.delete("someone-elses-rg/vm")
    assert AzureProvider.auto_delete is False


# ---- wiring ----

def test_the_three_clouds_are_wired_in_but_never_picked_by_auto():
    assert {"aws", "azure", "gcp"} <= set(providers.PROVIDERS) and {"aws", "azure", "gcp"} <= set(GpuNotebooks.platforms)
    vm = GpuNotebooks()
    assert not {"aws", "azure", "gcp"} & set(vm._auto_clouds())
    assert {"aws", "azure", "gcp"} <= set(vm._auto_clouds(searching=True))


def test_catalog_says_how_to_log_in_to_a_cli_cloud(monkeypatch):
    monkeypatch.setattr(GcpProvider, "extra_credentials", classmethod(lambda cls: None))
    from labagent.compute.cli import clouds_text
    gcp_row = next(c for c in providers.catalog() if c["id"] == "gcp")
    assert gcp_row["credentials"]["cli"] == "gcloud"
    assert "install the `gcloud` command line tool and log in" in clouds_text([gcp_row])
