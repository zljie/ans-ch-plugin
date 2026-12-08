"""Build the cross-platform page and its Host backend into one importable ZIP."""
import argparse
import hashlib
import json
import os
import posixpath
import re
from datetime import datetime
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile
from zoneinfo import ZoneInfo

ALLOWED_SUFFIX = re.compile(
    r"\.(?:js|mjs|cjs|css|json|png|jpe?g|webp|gif|woff2|md|txt|svg|ts|tsx|ya?ml)$",
    re.IGNORECASE,
)
ALLOWED_BASENAME = re.compile(
    r"^(?:licen[cs]e|notice|\.gitignore|\.gitattributes)$",
    re.IGNORECASE,
)
PACKAGE_INDEX = ".host-extension-generation.json"
ZIP_MAX_BYTES = 64 * 1024 * 1024
UNPACKED_MAX_BYTES = 256 * 1024 * 1024
MAX_ENTRIES = 10_000
MAX_DEPTH = 32
MANIFEST_MAX_BYTES = 128 * 1024
SCRIPT_MAX_BYTES = 2 * 1024 * 1024
STYLE_MAX_BYTES = 256 * 1024
ICON_MAX_BYTES = 128 * 1024
SCREENSHOT_LIMIT = 4
SCREENSHOT_MAX_BYTES = 512 * 1024
SCREENSHOT_TOTAL_MAX_BYTES = 2 * 1024 * 1024
ASSET_MAX_BYTES = 16 * 1024 * 1024


def file_limit(name: str) -> int:
    base = posixpath.basename(name)
    if name.lower() == PACKAGE_INDEX or not (
        ALLOWED_SUFFIX.search(name) or ALLOWED_BASENAME.match(base)
    ):
        raise ValueError(f"Unsupported CodexHost extension package file: {name}")
    if name == "manifest.json":
        return MANIFEST_MAX_BYTES
    if re.search(r"\.[cm]?js$", name, re.IGNORECASE):
        return SCRIPT_MAX_BYTES
    if name.lower().endswith(".css"):
        return STYLE_MAX_BYTES
    return ASSET_MAX_BYTES


def verify_image(name: str, data: bytes, limit: int) -> None:
    if len(data) > limit:
        raise ValueError(f"Image exceeds size limit ({len(data)} > {limit}): {name}")
    lower = name.lower()
    valid = (
        (lower.endswith(".png") and data[:8] == b"\x89PNG\r\n\x1a\n")
        or (lower.endswith((".jpg", ".jpeg")) and data[:3] == b"\xff\xd8\xff")
        or (lower.endswith(".webp") and data[:4] == b"RIFF" and data[8:12] == b"WEBP")
    )
    if not valid:
        raise ValueError(f"Invalid image signature for {name}")


parser = argparse.ArgumentParser(description="Pack ANS Sprint Workbench into a CodexHost ZIP.")
parser.add_argument(
    "--output",
    help="Optional output ZIP path (default: outputs/A_YYYYMMDD_NNNN.zip).",
)
parser.add_argument(
    "--sha256",
    action="store_true",
    help="Also write a <output>.sha256 checksum file alongside the ZIP.",
)
args = parser.parse_args()

root = Path(__file__).resolve().parents[1]
manifest = json.loads((root / "manifest.json").read_text(encoding="utf8"))
assert manifest["manifestVersion"] == 2
if args.output:
    output = Path(args.output)
    if not output.is_absolute():
        output = root / output
    directory = output.parent
    directory.mkdir(parents=True, exist_ok=True)
else:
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
for folder in ("assets", "backend", "page", "shared", "web"):
    folder_path = root / folder
    if not folder_path.exists():
        continue
    files.extend(
        sorted(
            p
            for p in folder_path.rglob("*")
            if p.is_file()
            and not p.is_symlink()
            and not any(part.startswith(".") for part in p.relative_to(root).parts)
        )
    )
with NamedTemporaryFile(dir=directory, delete=False, suffix=".tmp") as temp:
    scratch = Path(temp.name)
try:
    with ZipFile(scratch, "w", ZIP_DEFLATED) as archive:
        for file in files:
            archive.write(file, file.relative_to(root).as_posix())
    zip_size = scratch.stat().st_size
    assert zip_size <= ZIP_MAX_BYTES, f"ZIP exceeds 64 MiB limit: {zip_size}"
    with ZipFile(scratch) as archive:
        infos = archive.infolist()
        assert 1 <= len(infos) <= MAX_ENTRIES, f"Invalid entry count: {len(infos)}"
        names = set(archive.namelist())
        assert archive.testzip() is None
        unpacked = 0
        for info in infos:
            name = info.filename
            assert len(name.split("/")) <= MAX_DEPTH, f"Path nested too deeply: {name}"
            limit = file_limit(name)
            assert info.file_size <= limit, f"File exceeds limit ({info.file_size} > {limit}): {name}"
            unpacked += info.file_size
        assert unpacked <= UNPACKED_MAX_BYTES, f"Unpacked size exceeds 256 MiB: {unpacked}"
        frontend_entries = {
            entry
            for entry in (
                manifest.get("page", {}).get("entry"),
                manifest.get("widget", {}).get("entry"),
                manifest.get("web", {}).get("entry"),
            )
            if entry
        }
        backend_entry = manifest.get("backend", {}).get("entry")
        if backend_entry:
            assert backend_entry not in frontend_entries, "backend.entry collides with frontend entry"
        required_assets = [
            manifest["icon"],
            *manifest.get("screenshots", []),
            manifest["page"]["entry"],
            manifest["page"]["style"],
            manifest["backend"]["entry"],
            *(
                [manifest["web"]["entry"], manifest["web"]["style"]]
                if isinstance(manifest.get("web"), dict)
                else []
            ),
        ]
        for asset in required_assets:
            assert asset in names, asset
        verify_image(manifest["icon"], archive.read(manifest["icon"]), ICON_MAX_BYTES)
        screenshots = manifest.get("screenshots", [])
        assert len(screenshots) <= SCREENSHOT_LIMIT, f"Too many screenshots: {len(screenshots)}"
        screenshot_total = 0
        for shot in screenshots:
            raw = archive.read(shot)
            verify_image(shot, raw, SCREENSHOT_MAX_BYTES)
            screenshot_total += len(raw)
        assert screenshot_total <= SCREENSHOT_TOTAL_MAX_BYTES, f"Screenshots exceed 2 MiB: {screenshot_total}"
        for name in names:
            if name.endswith(".mjs"):
                for dep in re.findall(
                    r"""(?:from\s+|import\(\s*|new URL\(\s*)["'](\.[^"']+)["']""",
                    archive.read(name).decode("utf8"),
                ):
                    resolved = posixpath.normpath(posixpath.join(posixpath.dirname(name), dep))
                    assert resolved in names, (name, dep)
    os.replace(scratch, output)
    if args.sha256:
        digest = hashlib.sha256(output.read_bytes()).hexdigest()
        sha_path = output.with_name(output.name + ".sha256")
        sha_path.write_text(f"{digest}  {output.name}\n", encoding="utf8")
finally:
    scratch.unlink(missing_ok=True)
print(output.name, output.stat().st_size)
