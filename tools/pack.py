"""Build the cross-platform page and its Host backend into one importable ZIP."""
import json
import os
import posixpath
import re
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "manifest.json").read_text())
assert manifest["manifestVersion"] == 2
stamp = datetime.now(ZoneInfo("Asia/Shanghai")).strftime("%Y%m%d")
directory = root / "outputs"
directory.mkdir(exist_ok=True)
prefix = f"A_{stamp}_"
previous = sorted(directory.glob(prefix + "[0-9][0-9][0-9][0-9].zip"))
output = None
if previous:
    with ZipFile(previous[-1]) as archive:
        if json.loads(archive.read("manifest.json"))["version"] == manifest["version"]:
            output = previous[-1]
if output is None:
    sequence = 1 + (int(previous[-1].stem[-4:]) if previous else 0)
    if sequence > 9999:
        raise ValueError("Daily package sequence exhausted")
    output = directory / f"{prefix}{sequence:04d}.zip"

files = [root / "manifest.json", root / "README.md"]
for folder in ("assets", "backend", "page", "shared"):
    files.extend(sorted(p for p in (root / folder).rglob("*") if p.is_file() and not any(
        part.startswith(".") for part in p.relative_to(root).parts)))
with NamedTemporaryFile(dir=directory, delete=False, suffix=".tmp") as temp:
    scratch = Path(temp.name)
try:
    with ZipFile(scratch, "w", ZIP_DEFLATED) as archive:
        for file in files:
            archive.write(file, file.relative_to(root).as_posix())
    with ZipFile(scratch) as archive:
        names = set(archive.namelist())
        assert archive.testzip() is None
        for asset in [manifest["icon"], *manifest.get("screenshots", []), manifest["page"]["entry"],
                      manifest["page"]["style"], manifest["backend"]["entry"]]:
            assert asset in names, asset
        for name in names:
            if name.endswith(".mjs"):
                for dep in re.findall(r"""(?:from\s+|import\(\s*|new URL\(\s*)["'](\.[^"']+)["']""",
                                      archive.read(name).decode("utf8")):
                    assert posixpath.normpath(posixpath.join(posixpath.dirname(name), dep)) in names, (name, dep)
    os.replace(scratch, output)
finally:
    scratch.unlink(missing_ok=True)
print(output.name, output.stat().st_size)
