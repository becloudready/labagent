"""Every data file the code reads at runtime must be shipped in the wheel. Source-tree tests cannot see this: a missing
package-data pattern only breaks users who install from PyPI (this happened in 0.2.0: datasets.json was left out)."""
import fnmatch
import re
from pathlib import Path

ROOT = Path(__file__).parent.parent
PKG = ROOT / "labagent"
SKIP_PARTS = {"__pycache__", ".terraform"}


def patterns():
    text = (ROOT / "pyproject.toml").read_text()
    block = re.search(r"\[tool\.setuptools\.package-data\]\s*labagent = \[(.*?)\]", text, re.S).group(1)
    return re.findall(r'"([^"]+)"', block)


def test_every_runtime_data_file_is_covered_by_package_data():
    pats = patterns()
    missing = []
    for f in PKG.rglob("*"):
        if not f.is_file() or f.suffix in (".py", ".pyc") or SKIP_PARTS & set(f.parts) or f.name == "ui.json":
            continue
        rel = f.relative_to(PKG).as_posix()
        if not any(fnmatch.fnmatch(rel, p) for p in pats):
            missing.append(rel)
    assert not missing, f"not shipped in the wheel: {missing}"


def test_the_vm_installer_is_shipped():
    assert any(fnmatch.fnmatch("kinds/setup.sh", p) for p in patterns())


def test_the_install_needs_no_cloud_sdk():
    """labagent talks to every cloud over plain HTTPS: the wheel depends only on cryptography and pyyaml."""
    text = (ROOT / "pyproject.toml").read_text()
    deps = re.search(r"^dependencies = \[(.*?)\]", text, re.M).group(1)
    assert sorted(re.findall(r'"([a-z0-9_-]+)', deps)) == ["cryptography", "pyyaml"]


def test_only_the_labagent_command_is_installed():
    """`labctl` is another project's name on PyPI: installing labagent must not put a command with that name on PATH."""
    text = (ROOT / "pyproject.toml").read_text()
    scripts = re.search(r"\[project\.scripts\](.*?)(\n\[|\Z)", text, re.S).group(1)
    assert re.findall(r"^(\S+)\s*=", scripts, re.M) == ["labagent"]


def test_the_console_is_not_part_of_the_python_package():
    """console/ is the web console (Node.js). `pip install labagent` installs the CLI only: neither the wheel nor the sdist may carry it."""
    text = (ROOT / "pyproject.toml").read_text()
    assert re.search(r'include = \["labagent\*"\]', text), "packages.find must stay limited to labagent*"
    assert re.search(r"^prune console$", (ROOT / "MANIFEST.in").read_text(), re.M)
