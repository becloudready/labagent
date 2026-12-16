"""Reuse the labagent CLI setup on this machine (~/.labagent, nothing else), so the console needs no settings of its own.

Run by ./labagent-console up on the host (never inside the container):
  tar    writes a tar of the files below, laid out as under $HOME, to stdout; the container unpacks it into /data (its HOME)
  paths  prints every path `tar` may write, so stale copies are removed first (a file deleted on the host disappears here too)

Only these files are copied, never the whole folder: ~/.labagent/keys can hold unrelated secrets (another console's keys, for one).
"""
import io
import os
import sys
import tarfile

HOME = os.path.expanduser("~")

FILES = [                                             # relative to $HOME; all are what labagent itself reads from ~/.labagent
    ".labagent/credentials",                          # [shadeform], [lambda], ... sections
    ".labagent/keys/labagent_ed25519",                # the one launch key every cloud shares (labagent compute ssh-key-add)
    ".labagent/keys/labagent_ed25519.pub",
    ".labagent/keys/lambda_api_key",
    ".labagent/keys/runpod_api_key",
    ".labagent/keys/nebius_iam_token",
    ".labagent/keys/nebius_project_id",
    ".labagent/keys/nebius_service_account.json",
]


def _clean(info):
    if info.issym() or info.islnk() or not (info.isfile() or info.isdir()):
        return None
    info.uid = info.gid = 0
    info.uname = info.gname = ""
    info.mode = 0o700 if info.isdir() else 0o600      # owner only, whatever the host had
    return info


def tar():
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as t:
        for rel in FILES:
            src = os.path.join(HOME, rel)
            if os.path.isfile(src) and not os.path.islink(src):
                t.add(src, arcname=rel, filter=_clean)
    sys.stdout.buffer.write(buf.getvalue())


def paths():
    print(" ".join(FILES))


if __name__ == "__main__":
    {"tar": tar, "paths": paths}[sys.argv[1] if len(sys.argv) > 1 else ""]()
