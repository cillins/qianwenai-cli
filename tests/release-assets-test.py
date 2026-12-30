"""Offline integration tests. Run after installing dependencies and building the CLI."""

import hashlib
import io
from itertools import product
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/release-assets.py"
BIN = "dist/bin/qianwenai.js"
HELPER = "qianwenai-cloud-deploy/scripts/check_release.py"


class ReleaseAssets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.fixture = Path(tmp.name) / "checkout"
        manifest = json.loads((ROOT / "package.json").read_bytes())
        cls.version = manifest["version"]
        cls.files = manifest["files"] + ["README.md", "LICENSE", "package.json"]
        for name in cls.files:
            dest = cls.fixture / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / name, dest)
        (cls.fixture / BIN).chmod(0o755)
        # npm 10 can run prepare even with --ignore-scripts. Keep the prebuilt CLI.
        subprocess.run(
            ["npm", "pack", "--offline", "--ignore-scripts", "--script-shell=/usr/bin/true",
             "--silent", "--pack-destination", tmp.name],
            cwd=cls.fixture, check=True, stdout=subprocess.DEVNULL,
            env={"HOME": tmp.name, "PATH": os.environ["PATH"]},
        )
        cls.original = Path(tmp.name) / f"qianwenai-cli-{cls.version}.tgz"
        (cls.fixture / "node_modules").symlink_to(ROOT / "node_modules", target_is_directory=True)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = shutil.copytree(self.fixture, Path(tmp.name) / "checkout", symlinks=True)
        self.out = Path(tmp.name) / "release assets"
        self.out.mkdir()
        self.tar = self.out / self.original.name
        shutil.copyfile(self.original, self.tar)

    def run_script(self, *flags, success=True):
        result = subprocess.run(
            [sys.executable, SCRIPT, "--dir", self.out, *flags],
            cwd=self.root, capture_output=True, text=True, timeout=30,
        )
        self.assertEqual(result.returncode == 0, success, result.stderr)
        if not success:
            self.assertNotIn("Traceback", result.stderr + result.stdout)
            self.assertEqual(result.stdout, "")
        return result.stderr

    def repack(self, omit=None, extra=None):
        with tarfile.open(self.tar, "w:gz") as archive:
            for name in self.files:
                if name != omit:
                    archive.add(self.root / name, arcname="package/" + name)
            if extra:
                archive.addfile(extra)

    def test_reproducible_packs_and_checksums(self):
        self.run_script()
        self.run_script("--verify")
        assets = {p.name: p.read_bytes() for p in self.out.iterdir()}
        self.assertEqual(assets[self.tar.name], self.original.read_bytes())
        with tarfile.open(self.tar) as archive:
            self.assertEqual(len(self.files), 25)
            self.assertCountEqual(archive.getnames(), ["package/" + name for name in self.files])
            self.assertTrue(all(m.isfile() for m in archive))
            self.assertTrue(archive.getmember("package/" + BIN).mode & 0o111)
            self.assertEqual(archive.extractfile("package/" + BIN).readline(), b"#!/usr/bin/env node\n")
            skills = {m.name.removeprefix("package/skills/"): archive.extractfile(m).read()
                      for m in archive if m.name.startswith("package/skills/")}
        full = f"qianwenai-pack-{self.version}.zip"
        forge = f"qianwenai-forge-pack-{self.version}.zip"
        with zipfile.ZipFile(io.BytesIO(assets[full])) as archive:
            self.assertEqual(archive.namelist(), sorted(skills))
            self.assertIn(HELPER, skills)
            self.assertEqual(len(skills), 18 + 1)
            for name in skills:
                self.assertEqual(archive.read(name), skills[name])
        with zipfile.ZipFile(io.BytesIO(assets[forge])) as archive:
            full_only = {"qianwenai-usage", "qianwenai-payment", "qianwenai-cloud-deploy"}
            expected = [path for path in skills if path.split("/")[0] not in full_only]
            self.assertEqual(archive.namelist(), sorted(expected))
            self.assertEqual(len(expected), 15)
            for name in archive.namelist():
                self.assertEqual(archive.read(name), skills[name])
        for name in (full, forge):
            with zipfile.ZipFile(io.BytesIO(assets[name])) as archive:
                for info in archive.infolist():
                    self.assertEqual(info.date_time, (1980, 1, 1, 0, 0, 0))
                    self.assertEqual(info.external_attr >> 16, 0o100644)
        lines = [f"{hashlib.sha256(assets[n]).hexdigest()}  {n}\n"
                 for n in sorted((self.tar.name, full, forge))]
        self.assertEqual(assets["SHA256SUMS"], "".join(lines).encode())
        for path in self.out.iterdir():
            if path != self.tar:
                path.unlink()
        self.run_script()
        self.assertEqual(assets, {p.name: p.read_bytes() for p in self.out.iterdir()})

    def test_no_overwrite_or_silent_repair(self):
        (self.out / ".npmrc").touch()
        self.run_script(success=False)
        (self.out / ".npmrc").unlink()
        self.run_script()
        self.run_script(success=False)
        for path in self.out.iterdir():
            original = path.read_bytes()
            path.write_bytes(original + b"tamper")
            self.run_script("--verify", success=False)
            self.assertEqual(path.read_bytes(), original + b"tamper")
            path.write_bytes(original)

    def test_unexpected_missing_and_linked_files(self):
        self.repack(omit="README.md")
        self.run_script(success=False)
        for path in ("package/.env", "package/../README.md", "package/LICENSE"):
            self.repack(extra=tarfile.TarInfo(path))
            self.run_script(success=False)
        for kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
            link = tarfile.TarInfo("package/README.md")
            link.type, link.linkname = kind, "package/LICENSE"
            self.repack(omit="README.md", extra=link)
            self.run_script(success=False)
        self.tar.unlink()
        self.tar.symlink_to(self.original)
        self.run_script(success=False)
        self.assertEqual(list(self.out.iterdir()), [self.tar])

    def test_credential_in_allowed_file_is_redacted(self):
        secret = "sk-" + "a" * 32
        (self.root / "README.md").write_text(secret)
        self.repack()
        error = self.run_script(success=False)
        self.assertIn("credential", error)
        self.assertNotIn(secret, error)

    def test_private_data_in_allowed_files_is_redacted(self):
        samples = {
            "mac": "/Users/alice/secret",
            "linux": "/home/alice/.npmrc",
            "file-url": "file:///home/alice/project",
            "file-host": "file://localhost/Users/alice/private.txt",
            "include-flag": "-I/home/alice/include",
            "mac-route": "/Users/analytics/token-plan/.env",
            "linux-route": "/home/analytics/token-plan/.env",
            "url-query": "https://example.org/download?path=/Users/alice/secret",
            "windows": r"C:\Users\alice\project",
            "escaped": r"D:\\Users\\alice\\project",
            "profile": r"C:\Users\Public.alice\project",
            "profile-space": r"C:\Users\Public Smith\private.txt",
            "windows-flag": r"-IC:\Users\alice\include",
            "email": "alice.test+private@example.org",
        }
        for label, sample in samples.items():
            with self.subTest(label):
                self.out = self.root.parent / label
                self.out.mkdir()
                self.tar = self.out / self.original.name
                (self.root / "README.md").write_text("Example: " + sample)
                self.repack()
                error = self.run_script(success=False)
                self.assertEqual(error, "Release assets: Possible personal path or email in README.md\n")
                self.assertNotIn(sample, error)
                self.assertNotIn("alice", error)
                self.assertEqual(list(self.out.iterdir()), [self.tar])

    def test_release_check_redacts_failures_and_removes_temp_files(self):
        sample = "/Users/alice/secret"
        (self.root / "README.md").write_text(sample)
        self.check_release_failure(sample, "Possible personal path or email in README.md")

    def test_release_check_does_not_log_unvalidated_filenames(self):
        sample = "info/Users/alice/secret.txt"
        path = self.root / sample
        path.parent.mkdir(parents=True)
        path.write_text("fixture")
        manifest = self.root / "package.json"
        pkg = json.loads(manifest.read_bytes())
        pkg["files"].append(sample)
        manifest.write_text(json.dumps(pkg))
        self.check_release_failure(sample, "Unexpected package.json files entry")

    def test_release_check_does_not_log_install_paths(self):
        # Let npm install the tarball offline. The installed CLI then fails
        # its version check because its runtime dependencies are absent.
        manifest = self.root / "package.json"
        pkg = json.loads(manifest.read_bytes())
        pkg["dependencies"] = {}
        manifest.write_text(json.dumps(pkg))
        self.check_release_failure("install/node_modules/qianwenai-cli", "Release check failed.")

    def check_release_failure(self, sample, diagnostic):
        (self.root / "scripts").mkdir()
        for name in ("package-lock.json", "scripts/release-check.mjs", "scripts/release-assets.py"):
            shutil.copyfile(ROOT / name, self.root / name)
        for ci, json_mode in product((False, True), repeat=2):
            with self.subTest(ci=ci, json_mode=json_mode):
                temp = Path(tempfile.mkdtemp(dir=self.root.parent))
                env = {
                    "HOME": str(self.root.parent), "PATH": os.environ["PATH"],
                    "TMPDIR": str(temp), "npm_config_offline": "true",
                    # Keep npm's Node compile cache out of the cleanup assertion.
                    "NODE_DISABLE_COMPILE_CACHE": "1",
                }
                output = temp / "github-output"
                if ci:
                    env["GITHUB_OUTPUT"] = str(output)
                if json_mode:
                    env["npm_config_json"] = "true"
                result = subprocess.run(
                    ["npm", "run", "release:check"], cwd=self.root, env=env,
                    capture_output=True, text=True, timeout=30,
                )
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(diagnostic, result.stderr)
                for name, stream in (("stdout", result.stdout), ("stderr", result.stderr)):
                    with self.subTest(stream=name):
                        self.assertFalse(sample in stream, "Private sample in release log")
                        self.assertFalse(self.original.name in stream,
                                         "Unvalidated tarball name in release log")
                        self.assertFalse(str(self.root) in stream or self.root.as_uri() in stream,
                                         "Checkout path in release log")
                        self.assertFalse(str(temp) in stream, "Temporary directory in release log")
                        self.assertFalse(re.search(r"Traceback|\n\s+at |node:internal", stream),
                                         "Stack trace in release log")
                self.assertFalse(output.exists())
                self.assertFalse(any(temp.iterdir()), "Release temporary files left behind")

    def test_signed_url_in_skill_is_redacted(self):
        signature = "abc123" * 6
        with (self.root / "skills/qianwenai-usage/SKILL.md").open("a") as skill:
            skill.write("\nhttps://example.org/file?Expires=123&Signature=" + signature)
        self.repack()
        error = self.run_script(success=False)
        self.assertIn("credential", error)
        self.assertNotIn(signature, error)

    def test_cli_failure_does_not_print_checkout_path(self):
        (self.root / BIN).write_text("#!/usr/bin/env node\nprocess.exit(1)\n")
        self.repack()
        error = self.run_script(success=False)
        self.assertNotIn(str(self.root), error)
        self.assertIn("CLI", error)

    def test_public_urls_and_examples_are_allowed(self):
        (self.root / "README.md").write_text(
            "https://platform.qianwenai.com/home/api-keys\n"
            "https://example.org/users/directory\n"
            "git@github.com:cillins/qianwenai-cli.git\n"
            "C:/Users/Public/Documents\n"
            "C:\\Users\\Public\\Documents\n"
            r"C:\Users\Public"
        )
        self.repack()
        self.run_script()

    def test_manifest_cannot_enable_private_files(self):
        path = self.root / "package.json"
        manifest = json.loads(path.read_bytes())
        manifest["files"].append(".npmrc")
        path.write_text(json.dumps(manifest))
        self.assertIn("package.json files", self.run_script(success=False))

    def test_forge_tracks_cli_membership(self):
        names = [p.split("/")[1] for p in self.files if p.endswith("/SKILL.md")]
        listing = {
            "source": "bundled", "version": self.version,
            "skills": [{"name": name} for name in names],
            "packs": {"qianwenai-pack": names, "qianwenai-forge-pack": ["qianwenai-cloud-deploy"]},
        }
        (self.root / BIN).write_text(
            "#!/usr/bin/env node\n"
            f"console.log(process.argv[2] === '--version' ? '{self.version}' : JSON.stringify({json.dumps(listing)}));\n"
        )
        self.repack()
        self.run_script()
        with zipfile.ZipFile(self.out / f"qianwenai-forge-pack-{self.version}.zip") as archive:
            self.assertEqual(archive.namelist(), ["qianwenai-cloud-deploy/SKILL.md", HELPER])

    def test_changed_build_and_stale_version(self):
        binary = self.root / BIN
        binary.write_bytes(binary.read_bytes() + b"\n")
        self.assertIn(BIN, self.run_script(success=False))
        manifest = self.root / "package.json"
        pkg = json.loads(manifest.read_bytes())
        pkg["version"] = "99.99.99"
        manifest.write_text(json.dumps(pkg))
        self.tar = self.tar.rename(self.out / "qianwenai-cli-99.99.99.tgz")
        self.repack()
        self.assertIn("version", self.run_script(success=False))


if __name__ == "__main__":
    unittest.main()
