"""Validate one npm pack tarball and derive the two offline packs from its bytes."""

import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile
from urllib.parse import quote
import zipfile
import zlib


BIN = "dist/bin/qianwenai.js"
FULL = "qianwenai-pack"
FORGE = "qianwenai-forge-pack"
HELPER = "skills/qianwenai-cloud-deploy/scripts/check_release.py"
SECRET = re.compile(
    rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|LTAI[A-Za-z0-9]{12,}"
    rb"|\bsk-[A-Za-z0-9_.-]{20,}|\b(?:npm_|gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}"
    rb"|\b(?:QIANWEN_API_KEY|DASHSCOPE_API_KEY|NPM_TOKEN|NODE_AUTH_TOKEN|GITHUB_TOKEN)\s*=\s*[\"']?[A-Za-z0-9._-]{8,}"
    rb"|(?:x-oss-signature|OSSAccessKeyId|_authToken|[?&](?:(?:x-amz-|x-goog-)?signature|sig))"
    rb"=[A-Za-z0-9+/._%-]{8,}",
    re.I,
)
# Mask only web route prefixes, the CLI's URL template and the exact shared
# Windows profile. Local paths can start inside a file URI or a compiler flag.
PUBLIC_PATH = re.compile(
    rb"\bhttps?://[\w.-]+(?::\d+)?(?:/[\w.-]+)*/(?:Users|home)/"
    rb"|`/home/analytics/token-plan/\$\{[\w$]+\}`"
    rb"|[A-Z]:(?:\\+|/)Users[\\/]+Public(?=[\\/\r\n\"'`]|$)",
    re.I,
)
PERSONAL = re.compile(
    rb"/(?:Users|home)/[^\s/]"
    rb"|[A-Z]:[\\/]+Users[\\/]+[^\s\\/]"
    rb"|\b(?!git@github\.com:)[\w.+%-]{1,64}@(?:[\w-]+\.)+[a-z]{2,}\b",
    re.I,
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_file(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_nlink == 1,
            f"Expected an ordinary file without links: {path.name}")
    return path.read_bytes()


def read_package(data, manifest):
    files = manifest["files"]
    require(manifest["bin"] == {"qianwenai": BIN, "qianwenai-cli": BIN}, "Unexpected bin mapping")
    required = {BIN, "NOTICE", "skills.md", HELPER}
    require(required <= set(files) and len(files) == len(set(files)),
            "Missing or duplicate package.json files")
    for name in files:
        require(name in required or re.fullmatch(r"skills/qianwenai-[a-z0-9-]+/SKILL\.md", name),
                "Unexpected package.json files entry")

    expected = set(files) | {"README.md", "LICENSE", "package.json"}
    packed = {}
    # No extraction. Check the gzip trailer and reject hidden data after the tar end.
    raw = gzip.decompress(data)
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:") as archive:
        for member in archive:
            name = member.name.removeprefix("package/")
            require(member.name == "package/" + name and name in expected
                    and member.type == tarfile.REGTYPE and not member.linkname,
                    "Unexpected file, duplicate or link in tarball")
            expected.remove(name)
            path = Path(name)
            require(not any(p.is_symlink() for p in path.parents), f"Linked source directory: {path}")
            content = archive.extractfile(member).read()
            require(content == read_file(path), f"Tarball differs from the checkout: {name}")
            require(not SECRET.search(content), f"Possible credential in {name}")
            require(not PERSONAL.search(PUBLIC_PATH.sub(b" ", content)),
                    f"Possible personal path or email in {name}")
            if name == BIN:
                require(member.mode & 0o111 and content.startswith(b"#!/usr/bin/env node\n"),
                        "Expected an executable Node CLI")
            packed[name] = content
        require(not raw[archive.offset:].strip(b"\0"), "Trailing data in tarball")
    require(not expected, f"Missing tarball files: {sorted(expected)}")
    return packed


def list_packs(version, packed):
    # Run only the checked-out build, with no user credentials or network access.
    offline = "data:text/javascript," + quote(
        "import net from 'node:net'; const deny=()=>process.exit(97), local=globalThis.fetch;"
        "net.Socket.prototype.connect=deny;"
        "globalThis.fetch=(url,...args)=>/^(data|file):/.test(String(url))?local(url,...args):deny();"
    )
    with tempfile.TemporaryDirectory() as home:
        def cli(*args):
            return subprocess.run(
                ["node", "--import", offline, str(Path(BIN).resolve()), *args],
                cwd=home, capture_output=True, check=True, timeout=15,
                env={"HOME": home, "USERPROFILE": home, "PATH": os.environ["PATH"], "QIANWEN_KEYRING": "no"},
            ).stdout

        require(cli("--version").strip() == version.encode(), "Unexpected CLI version")
        listing = json.loads(cli("skills", "list", "--format", "json"))
    require(listing["source"] == "bundled" and listing["version"] == version, "Wrong CLI build or version")
    packs = listing["packs"]
    names = {name.split("/")[1] for name in packed if name.startswith("skills/")}
    require({skill["name"] for skill in listing["skills"]} == names and set(packs) == {FULL, FORGE}
            and set(packs[FULL]) == names and set(packs[FORGE]) < names,
            "CLI packs disagree with the npm tarball")
    for members in packs.values():
        require(members and len(members) == len(set(members)), "Empty or duplicate pack entries")
    return packs


def pack_zip(packed, members):
    # Fixed timestamps, permissions and ordering. Store small text files as-is so
    # Python and zlib version changes cannot change the release checksums.
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for path in sorted(packed):
            if path.startswith("skills/") and path.split("/")[1] in members:
                info = zipfile.ZipInfo(path.removeprefix("skills/"))
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                archive.writestr(info, packed[path])
    return output.getvalue()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dir", type=Path, required=True, help="Dedicated npm pack output directory")
    parser.add_argument("--verify", action="store_true", help="Check all four assets without writing")
    args = parser.parse_args()
    manifest = json.loads(read_file(Path("package.json")))
    version = manifest["version"]
    require(manifest["name"] == "qianwenai-cli" and re.fullmatch(r"\d+\.\d+\.\d+(?:-[\w.-]+)?", version),
            "Unexpected npm package name or version")
    tarball = f"qianwenai-cli-{version}.tgz"
    expected = {tarball}
    if args.verify:
        expected.update({f"{FULL}-{version}.zip", f"{FORGE}-{version}.zip", "SHA256SUMS"})
    require(not args.dir.is_symlink() and set(os.listdir(args.dir)) == expected,
            f"Release directory must contain only {sorted(expected)}")

    data = read_file(args.dir / tarball)
    packed = read_package(data, manifest)
    packs = list_packs(version, packed)
    assets = {f"{name}-{version}.zip": pack_zip(packed, members) for name, members in packs.items()}
    sums = {tarball: data, **assets}
    assets["SHA256SUMS"] = "".join(
        f"{hashlib.sha256(sums[name]).hexdigest()}  {name}\n" for name in sorted(sums)
    ).encode("ascii")
    for name, content in assets.items():
        path = args.dir / name
        if args.verify:
            require(read_file(path) == content, f"Release asset mismatch: {name}")
        else:
            with path.open("xb") as file:
                file.write(content)
    print("Verified" if args.verify else "Prepared", f"qianwenai-cli {version} and both offline packs")


if __name__ == "__main__":
    try:
        main()
    except subprocess.SubprocessError:
        sys.exit("Release assets: CLI check failed")
    except OSError as error:
        sys.exit(f"Release assets: {error.strerror or 'Could not read or write release files'}")
    except (EOFError, ValueError, KeyError, TypeError, tarfile.TarError, zlib.error) as error:
        sys.exit(f"Release assets: {error}")
