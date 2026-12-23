from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[2]


class WebNoticeStagingTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.output = self.root / "third-party"
        self.tools = self.root / "tools"
        self.tools.mkdir()
        shutil.copyfile(REPO / "tools/stage_web_notices.py", self.tools / "stage_web_notices.py")
        self.sources = self.root / "licenses/web"
        self.sources.mkdir(parents=True)
        cargo_home = self.root / "cargo-home"
        self.registry = cargo_home / "registry/cache/index.crates.io-test"
        self.registry.mkdir(parents=True)
        self.env = {**os.environ, "CARGO_HOME": str(cargo_home), "PATH": f"{self.tools}:{os.environ['PATH']}"}
        self.archive = self.crate("dep", "1.0.0", {
            "legal/NOTICE": b"upstream notice\n", "vendor/COPYING": b"embedded C license\n",
        })
        generator = self.crate("wasm-bindgen-cli-support", "0.2.128", {"LICENSE-MIT": b"generator license\n"})
        (self.root / "Cargo.lock").write_text(
            '[[package]]\nname = "purity-wasm"\nversion = "0.1.0"\n'
            '[[package]]\nname = "dep"\nversion = "1.0.0"\n'
            'source = "registry+https://github.com/rust-lang/crates.io-index"\n'
            f'checksum = "{sha256(self.archive.read_bytes()).hexdigest()}"\n',
        )
        self.config = {
            "wasm_bindgen_generator": {
                "version": "0.2.128", "checksum": sha256(generator.read_bytes()).hexdigest(),
            },
            "upstream_texts": {},
        }
        self.write_config()
        self.command("cargo", "printf '%s\\n' 'purity-wasm v0.1.0 (workspace)' 'dep v1.0.0 (proc-macro)'")
        self.command("wasm-bindgen", "printf '%s\\n' 'wasm-bindgen 0.2.128'")
        sysroot = self.root / "rustup"
        rust_docs = sysroot / "share/doc/rust"
        (rust_docs / "licenses").mkdir(parents=True)
        (rust_docs / "COPYRIGHT-library.html").write_text("Rust library notices")
        for name in ("MIT.txt", "Apache-2.0.txt"):
            (rust_docs / "licenses" / name).write_text(name)
        self.command("rustc", f"if [ \"$1\" = --print ]; then printf '%s\\n' '{sysroot}'; else echo 'rustc test'; fi")

    def command(self, name, body):
        command = self.tools / name
        command.write_text(f"#!/bin/sh\n{body}\n")
        command.chmod(0o755)

    def crate(self, name, version, files):
        identity = f"{name}-{version}"
        path = self.registry / f"{identity}.crate"
        files = {
            "Cargo.toml": f'[package]\nname = "{name}"\nversion = "{version}"\nlicense = "MIT"\n'.encode(),
            **files,
        }
        with tarfile.open(path, "w:gz") as archive:
            for name, content in files.items():
                member = tarfile.TarInfo(f"{identity}/{name}")
                member.size = len(content)
                archive.addfile(member, BytesIO(content))
        return path

    def write_config(self):
        (self.sources / "sources.json").write_text(json.dumps(self.config))

    def run_stage(self, *arguments):
        return subprocess.run(
            [sys.executable, str(self.tools / "stage_web_notices.py"), str(self.output), *arguments],
            cwd=self.root, env=self.env, capture_output=True, text=True,
        )

    def test_native_target_uses_native_crates_and_skips_wasm_generator(self):
        self.command(
            "cargo",
            """case " $* " in
  *" -p purity-chain-backends -p purity-swap-runtime --target aarch64-apple-darwin "*)
    printf '%s\n' 'dep v1.0.0' '' 'dep v1.0.0 (*)';;
  *) exit 19;;
esac""",
        )
        self.command("wasm-bindgen", "exit 19")
        notice = b"notice for a native bundled component\n"
        (self.sources / "native-NOTICE").write_bytes(notice)
        self.config["native_upstream_texts"] = {
            "native-NOTICE": {
                "sha256": sha256(notice).hexdigest(),
                "url": "https://example.invalid/native-NOTICE",
                "packages": ["dep-1.0.0"],
            },
        }
        self.write_config()
        result = self.run_stage("--target", "aarch64-apple-darwin")
        self.assertEqual(result.returncode, 0, result.stderr)
        receipt = json.loads((self.output / "manifest.json").read_text())
        self.assertEqual(receipt["target"], "aarch64-apple-darwin")
        self.assertNotIn("wasm_bindgen_generator", receipt)
        self.assertEqual([package["name"] for package in receipt["packages"]], ["dep"])
        self.assertIn("upstream/native-NOTICE", receipt["packages"][0]["files"])
        self.assertEqual((self.output / "upstream/native-NOTICE").read_bytes(), notice)

    def test_copies_nested_notices_and_binds_the_output_to_sources(self):
        result = self.run_stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        path = self.output / "crates/dep-1.0.0/vendor/COPYING"
        self.assertEqual(path.read_bytes(), b"embedded C license\n")
        self.assertEqual((self.output / "rust/COPYRIGHT-library.html").read_text(), "Rust library notices")
        self.assertTrue((self.output / "crates/wasm-bindgen-cli-support-0.2.128/LICENSE-MIT").is_file())
        receipt = json.loads((self.output / "manifest.json").read_text())
        self.assertEqual(receipt["cargo_lock_sha256"], sha256((self.root / "Cargo.lock").read_bytes()).hexdigest())
        self.assertEqual(receipt["files_sha256"]["crates/dep-1.0.0/vendor/COPYING"], sha256(path.read_bytes()).hexdigest())
        first = (self.output / "manifest.json").read_bytes()
        self.output = self.root / "repeat"
        self.assertEqual(self.run_stage().returncode, 0)
        self.assertEqual((self.output / "manifest.json").read_bytes(), first)

    def test_rejects_a_modified_crate_before_writing(self):
        self.archive.write_bytes(self.archive.read_bytes() + b"changed")
        result = self.run_stage()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHA-256 mismatch", result.stderr)
        self.assertFalse(self.output.exists())

    def test_requires_a_recorded_source_for_a_missing_notice(self):
        old = sha256(self.archive.read_bytes()).hexdigest()
        self.archive = self.crate("dep", "1.0.0", {"README.md": b"MIT is declared in Cargo.toml"})
        lock = self.root / "Cargo.lock"
        lock.write_text(lock.read_text().replace(old, sha256(self.archive.read_bytes()).hexdigest()))
        result = self.run_stage()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("No notice source for dep-1.0.0", result.stderr)
        self.assertFalse(self.output.exists())

        text = b"verified license from upstream\n"
        fallback = self.sources / "dep-LICENSE"
        fallback.write_bytes(text + b"unexpected edit")
        self.config["upstream_texts"]["dep-LICENSE"] = {
            "sha256": sha256(text).hexdigest(), "url": "https://example.invalid/dep/LICENSE",
            "packages": ["dep-1.0.0"],
        }
        self.write_config()
        result = self.run_stage()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHA-256 mismatch", result.stderr)
        self.assertFalse(self.output.exists())
        fallback.write_bytes(text)
        result = self.run_stage()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.output / "upstream/dep-LICENSE").read_bytes(), text)


if __name__ == "__main__":
    unittest.main()
