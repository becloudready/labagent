"""AWS EC2 as a compute provider, through the `aws` command line tool (already logged in: `aws login`, `aws sso login` or `aws configure`).

- Region: the launch's `region` param, else AWS_REGION / AWS_DEFAULT_REGION, else `aws configure get region`.
- Image: the AWS Deep Learning Base OSS Nvidia Driver GPU AMI for Ubuntu 24.04 (or 22.04), found through its public SSM parameter. It has the
  NVIDIA driver and the NVIDIA Container Toolkit; Docker is not listed in its release notes, so labagent's installer adds Docker if it is missing.
  https://docs.aws.amazon.com/dlami/latest/devguide/aws-deep-learning-x86-base-gpu-ami-ubuntu-24-04.html
- Network: the region's default VPC, and a security group named `labagent` that labagent creates once, open on 22, 80 and 443.
- Deletion: EC2 has no "delete after N hours" setting. labagent sets the instance to TERMINATE when it shuts down and has cloud-init schedule a
  shutdown at the end of `hours` (re-armed at every boot). That runs inside the VM, so a VM that hangs would keep billing: `instance delete` is
  still the way to be sure. The root volume is deleted with the instance.
- Quota: a new account usually may run 0 vCPUs of G or P instances. validate() reads the quota (Service Quotas) and refuses before anything
  is created when it is too small, with the link to ask for more.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from typing import Any, Callable, Dict, List, Optional

from .errors import ComputeError
from .hyperscaler import BOOT_GB, CliError, HyperscalerProvider, label
from .providers import Host, HostSpec

SSM = "/aws/service/deeplearning/ami/x86_64/base-oss-nvidia-driver-gpu-ubuntu-{v}/latest/ami-id"
IMAGES = ("ubuntu24.04", "ubuntu22.04")
SECURITY_GROUP = "labagent"
PORTS = (22, 80, 443)
# Service Quotas codes for "Running On-Demand <family> instances", counted in vCPUs. The quota's name is checked too, so a wrong code is skipped, not trusted.
QUOTAS = {"g": ("L-DB2E81BA", "G and VT instances", "G and VT"), "p": ("L-417A185B", "P instances", "P")}
STATES = {"pending": "pending", "running": "active", "shutting-down": "deleting", "terminated": "deleted", "stopping": "stopped", "stopped": "stopped"}
_AREA = {"us": "north-america", "ca": "north-america", "mx": "north-america", "eu": "europe", "ap": "asia-pacific"}
REGION_RE = re.compile(r"[a-z]{2}-[a-z]+-\d+")


class AwsProvider(HyperscalerProvider):
    id = "aws"
    title = "AWS"
    cli = "aws"
    config_dir = ".aws"
    login_hint = "Log in with `aws login` (or `aws sso login`, or `aws configure`), and check with `aws sts get-caller-identity`"
    images = IMAGES
    price_id = "aws"
    auto_delete = True

    def __init__(self, run: Callable = subprocess.run, prices=None, clock: Callable = time.time):
        super().__init__(run, prices)
        self._clock = clock

    def is_login_error(self, text: str) -> bool:
        t = text.lower()
        return any(s in t for s in ("unable to locate credentials", "expiredtoken", "session has expired", "token has expired", "invalidclienttokenid",
                                    "sso session", "aws login", "the security token included in the request is invalid"))

    def region_of(self, location: str) -> str:
        return location if REGION_RE.fullmatch(location) else ""      # leave out Local Zones and Wavelength zones (us-east-1-wl1-...)

    def area(self, region: str) -> str:
        return _AREA.get(region.split("-")[0], "")

    def default_region(self) -> Optional[str]:
        if self.region_hint:
            return self.region_hint
        for var in ("AWS_REGION", "AWS_DEFAULT_REGION"):
            if os.environ.get(var):
                return os.environ[var].strip()
        if "region" not in self._cache:
            try:
                got = self._call(["configure", "get", "region"], timeout=30)
            except (CliError, ComputeError):
                got = ""
            self._cache["region"] = str(got or "").strip() or None
        return self._cache["region"]

    def _ec2(self, region: str, args: List[str], what: str, timeout: int = 120) -> Any:
        return self._ask(["ec2", *args, "--region", region, "--output", "json"], what, timeout)

    @staticmethod
    def split_id(host_id: str):
        region, _, iid = str(host_id).partition("/")
        if not iid:
            raise ComputeError(f"'{host_id}' is not an AWS host id of labagent's (region/i-...)")
        return region, iid

    # ---- quota ----
    def _quota_problem(self, region: str, instance_type: str, vcpus: int) -> str:
        """Why the account may not start this machine in this region ("" when it may, or when the quota cannot be read)."""
        family = instance_type[:1].lower()
        if family not in QUOTAS or vcpus < 1:
            return ""
        code, words, short = QUOTAS[family]
        try:
            q = (self._call(["service-quotas", "get-service-quota", "--service-code", "ec2", "--quota-code", code, "--region", region, "--output", "json"],
                            timeout=60) or {}).get("Quota") or {}
        except (CliError, ComputeError, AttributeError):
            self.warnings.append(f"could not read the EC2 {short} instances vCPU quota in {region}, so it was not checked")
            return ""
        if words.lower() not in str(q.get("QuotaName") or "").lower():
            return ""
        limit = int(float(q.get("Value") or 0))
        if limit >= vcpus:
            return ""
        return (f"your AWS account may run {limit} vCPUs of on-demand {short} instances in {region}, and {instance_type} needs {vcpus}. Nothing was created. "
                f"Ask for more (it is free, and often takes a day): https://{region}.console.aws.amazon.com/servicequotas/home/services/ec2/quotas/{code}")

    # ---- host lifecycle ----
    def validate(self, spec: HostSpec) -> Dict[str, Any]:
        offer = self._offer_for(spec)
        self._ask(["sts", "get-caller-identity", "--output", "json"], "read who is logged in", timeout=60)
        problem = self._quota_problem(offer.region, offer.instance_type, offer.vcpus)
        if problem:
            raise ComputeError(problem)
        return self._info(offer)

    def custom_image_ok(self, image: str) -> bool:
        return bool(re.fullmatch(r"ami-[0-9a-f]{8,17}", image))

    def _image(self, region: str, os_image: Optional[str]) -> str:
        if os_image and os_image.startswith("ami-"):
            return os_image
        version = (os_image or IMAGES[0]).replace("ubuntu", "")
        got = self._ask(["ssm", "get-parameter", "--name", SSM.format(v=version), "--region", region, "--output", "json"], "find the Deep Learning AMI")
        ami = str(((got or {}).get("Parameter") or {}).get("Value") or "")
        if not ami.startswith("ami-"):
            raise ComputeError(f"AWS returned no Deep Learning AMI for Ubuntu {version} in {region}")
        return ami

    def _security_group(self, region: str) -> str:
        vpcs = (self._ec2(region, ["describe-vpcs", "--filters", "Name=isDefault,Values=true"], "find the default VPC") or {}).get("Vpcs") or []
        if not vpcs:
            raise ComputeError(f"the AWS region {region} has no default VPC to put the VM in. Create one: aws ec2 create-default-vpc --region {region}")
        vpc = vpcs[0]["VpcId"]
        groups = (self._ec2(region, ["describe-security-groups", "--filters", f"Name=vpc-id,Values={vpc}", f"Name=group-name,Values={SECURITY_GROUP}"],
                            "find the labagent security group") or {}).get("SecurityGroups") or []
        if groups:
            return groups[0]["GroupId"]
        made = self._ec2(region, ["create-security-group", "--group-name", SECURITY_GROUP, "--vpc-id", vpc,
                                  "--description", "labagent GPU labs: ssh, http and https",
                                  "--tag-specifications", "ResourceType=security-group,Tags=[{Key=labagent,Value=labagent}]"], "create the labagent security group")
        gid = str((made or {}).get("GroupId") or "")
        perms = ",".join(f'{{"IpProtocol":"tcp","FromPort":{p},"ToPort":{p},"IpRanges":[{{"CidrIp":"0.0.0.0/0"}}]}}' for p in PORTS)
        self._ec2(region, ["authorize-security-group-ingress", "--group-id", gid, "--ip-permissions", f"[{perms}]"], "open ports 22, 80 and 443")
        return gid

    def _root_device(self, region: str, ami: str) -> str:
        imgs = (self._ec2(region, ["describe-images", "--image-ids", ami], "read the AMI") or {}).get("Images") or []
        return str((imgs[0] if imgs else {}).get("RootDeviceName") or "/dev/sda1")

    def user_data(self, public_key: str, hours: int) -> str:
        """The key for `ubuntu`, and a shutdown (which terminates the instance) at the end of `hours`, armed again at every boot."""
        deadline = int(self._clock()) + int(hours) * 3600
        arm = f"d={deadline}; m=$(( ($d - $(date +%s)) / 60 )); [ $m -lt 1 ] && m=1; shutdown -h +$m"
        return self.cloud_init(public_key, "bootcmd:\n  - [sh, -c, " + json.dumps(arm) + "]\n")

    def create(self, spec: HostSpec) -> str:
        offer = self._offer_for(spec)
        region = offer.region
        ami = self._image(region, spec.os_image)
        tags = [{"Key": "Name", "Value": spec.name}] + [{"Key": f"labagent-{i}", "Value": t[:250]} for i, t in enumerate(spec.tags)]
        tagging = json.dumps([{"ResourceType": r, "Tags": tags} for r in ("instance", "volume")])
        disk = f'[{{"DeviceName":"{self._root_device(region, ami)}","Ebs":{{"VolumeSize":{BOOT_GB},"VolumeType":"gp3","DeleteOnTermination":true}}}}]'
        try:
            got = self._call(["ec2", "run-instances", "--region", region, "--output", "json", "--image-id", ami, "--instance-type", offer.instance_type,
                              "--count", "1", "--security-group-ids", self._security_group(region), "--block-device-mappings", disk,
                              "--instance-initiated-shutdown-behavior", "terminate", "--metadata-options", "HttpTokens=required",
                              "--user-data", self.user_data(spec.ssh_public_key or "", spec.hours),
                              "--tag-specifications", tagging], timeout=180)
        except CliError as e:
            hint = (" Your account has no capacity or quota for it there: try another region, or ask for more quota."
                    if re.search(r"InsufficientInstanceCapacity|VcpuLimitExceeded|InstanceLimitExceeded", e.text) else "")
            raise ComputeError(f"AWS could not create the instance: {e.text[:300]}.{hint}")
        iid = str((((got or {}).get("Instances") or [{}])[0]).get("InstanceId") or "")
        if not iid:
            raise ComputeError(f"AWS accepted the request but returned no instance id: look in the EC2 console ({region}) for an instance named {spec.name}")
        return f"{region}/{iid}"

    def _to_host(self, region: str, d: Dict[str, Any]) -> Host:
        tags = {t.get("Key"): t.get("Value") for t in d.get("Tags") or []}
        state = STATES.get(str((d.get("State") or {}).get("Name") or ""), "pending")
        return self._host(f"{region}/{d.get('InstanceId')}", str(tags.get("Name") or ""), state, d.get("PublicIpAddress"),
                          [str(v) for k, v in tags.items() if str(k).startswith("labagent-")])

    def get(self, host_id: str) -> Optional[Host]:
        region, iid = self.split_id(host_id)
        try:
            got = self._call(["ec2", "describe-instances", "--region", region, "--output", "json", "--instance-ids", iid])
        except CliError as e:
            if "InvalidInstanceID" in e.text:
                return None
            raise ComputeError(f"AWS could not read the instance: {e.text[:300]}")
        for res in (got or {}).get("Reservations") or []:
            for d in res.get("Instances") or []:
                h = self._to_host(region, d)
                return None if h.status == "deleted" else h
        return None

    def find(self, name: str, tag: str) -> Optional[Host]:
        region = self.default_region()
        if not region:
            return None
        got = self._ec2(region, ["describe-instances", "--filters", f"Name=tag:Name,Values={name}",
                                 "Name=instance-state-name,Values=pending,running,stopping,stopped"], "list instances")
        for res in (got or {}).get("Reservations") or []:
            for d in res.get("Instances") or []:
                h = self._to_host(region, d)
                if h.name == name and tag[:250] in h.tags:
                    return h
        return None

    def delete(self, host_id: str) -> None:
        region, iid = self.split_id(host_id)
        try:
            self._call(["ec2", "terminate-instances", "--region", region, "--output", "json", "--instance-ids", iid])
        except CliError as e:
            if "InvalidInstanceID" in e.text:
                return                                          # already gone
            raise ComputeError(f"AWS could not delete the instance: {e.text[:300]}")


__all__ = ["AwsProvider", "label"]
