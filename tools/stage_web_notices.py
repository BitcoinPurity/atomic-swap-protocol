import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile
import tomllib


def read_verified(path, expected):
    data = path.read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch for {path.name}")
    return data


def crate_notices(cache, package, fallback, files):
    name, version = package["name"], package["version"]
    identity = f"{name}-{version}"
    archive_name = f"{identity}.crate"
    if not re.fullmatch(r"[a-zA-Z0-9_.+-]+", archive_name):
        raise ValueError(f"Invalid crate name or version: {identity}")
    candidates = sorted(cache.glob(f"index.crates.io-*/{archive_name}"))
    if not candidates:
        raise ValueError(f"Missing cached crate {archive_name}")
    data = read_verified(candidates[0], package["checksum"])
    prefix = identity + "/"
    paths = list(fallback)
    with tarfile.open(fileobj=BytesIO(data), mode="r:gz") as archive:
        metadata = tomllib.load(archive.extractfile(prefix + "Cargo.toml"))["package"]
        if (metadata["name"], metadata["version"]) != (name, version):
            raise ValueError(f"Metadata disagrees with lock for {identity}")
        declared_file = metadata.get("license-file")
        if declared_file:
            archive.getmember(prefix + declared_file)
        for member in archive:
            if not member.name.startswith(prefix) or not member.isfile():
                continue
            source = member.name.removeprefix(prefix)
            path = PurePosixPath(source)
            named_notice = path.name.lower().startswith(("license", "licence", "copying", "notice", "unlicense", "copyright"))
            if not named_notice and source != declared_file:
                continue
            if not path.parts or ".." in path.parts or path.is_absolute() or "\\" in source:
                raise ValueError(f"Invalid notice path in {identity}: {source}")
            destination = f"crates/{identity}/{path}"
            files[destination] = archive.extractfile(member).read()
            paths.append(destination)
    if not paths or (declared_file and f"crates/{identity}/{declared_file}" not in paths):
        raise ValueError(f"No notice source for {identity}")
    return {
        "name": name,
        "version": version,
        "source_sha256": package["checksum"],
        "license": metadata.get("license"),
        "authors": metadata.get("authors", []) if fallback else [],
        "files": sorted(paths),
    }


def main():
    wasm_target = "wasm32-unknown-unknown"
    macos_target = "aarch64-apple-darwin"
    parser = argparse.ArgumentParser(description="Stage the distribution's third-party notices")
    parser.add_argument("--target", choices=(wasm_target, macos_target), default=wasm_target)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    destination = args.directory.resolve()
    root = Path(__file__).resolve().parents[1]
    os.chdir(root)

    def command(*args):
        return subprocess.check_output(args, text=True).strip()

    lock_bytes = Path("Cargo.lock").read_bytes()
    lock = tomllib.loads(lock_bytes.decode("utf-8"))["package"]
    packages = {(row["name"], row["version"]): row for row in lock}
    if len(packages) != len(lock):
        raise ValueError("Ambiguous package identity in Cargo.lock")
    is_wasm = args.target == wasm_target
    roots = ("-p", "purity-wasm") if is_wasm else (
        "-p", "purity-chain-backends", "-p", "purity-swap-runtime",
    )
    tree = command("cargo", "tree", "--locked", "--offline", "--color", "never", *roots,
                   "--target", args.target, "--edges", "normal,build", "--prefix", "none", "--format", "{p}")
    included = set()
    for line in tree.splitlines():
        if not line.strip():
            continue
        match = re.fullmatch(r"([a-zA-Z0-9_-]+) v(\S+)(?: .*)?", line)
        if not match or match.groups() not in packages:
            raise ValueError(f"Unexpected cargo tree line: {line}")
        included.add(match.groups())
    crates = [packages[key] for key in sorted(included) if "source" in packages[key]]
    if not crates or any(row["source"] != "registry+https://github.com/rust-lang/crates.io-index" for row in crates):
        raise ValueError(f"Expected crates.io packages in the locked {args.target} dependency graph")

    upstream = Path("licenses/web")
    configuration = json.loads((upstream / "sources.json").read_bytes())
    generator_metadata = {}
    upstream_texts = configuration["upstream_texts"]
    if is_wasm:
        generator = configuration["wasm_bindgen_generator"]
        if command("wasm-bindgen", "--version") != f"wasm-bindgen {generator['version']}":
            raise ValueError("wasm-bindgen version does not match recorded generator source")
        crates.append({"name": "wasm-bindgen-cli-support", **generator})
        generator_metadata["wasm_bindgen_generator"] = generator
        scope = "Wasm normal and build dependency graph, generated JavaScript glue and Rust library notices"
    else:
        upstream_texts = {**upstream_texts, **configuration["native_upstream_texts"]}
        scope = "macOS arm64 service and regtest binary normal and build dependency graph and Rust library notices"

    cargo_home = Path(os.environ.get("CARGO_HOME", str(Path.home() / ".cargo")))
    cache = cargo_home / "registry/cache"
    files = {}
    fallbacks = {}
    provenance = {}
    for name, source in sorted(upstream_texts.items()):
        if Path(name).name != name:
            raise ValueError(f"Expected plain upstream file name: {name}")
        path = f"upstream/{name}"
        files[path] = read_verified(upstream / name, source["sha256"])
        provenance[path] = source["url"]
        for identity in source["packages"]:
            fallbacks.setdefault(identity, []).append(path)

    metadata = [
        crate_notices(cache, row, fallbacks.get(f"{row['name']}-{row['version']}", []), files)
        for row in crates
    ]
    rust_docs = Path(command("rustc", "--print", "sysroot")) / "share/doc/rust"
    for path in ("COPYRIGHT-library.html", "licenses/MIT.txt", "licenses/Apache-2.0.txt"):
        files[f"rust/{path}"] = (rust_docs / path).read_bytes()

    used = {name for row in metadata for name in row["files"]}
    for path in provenance.keys() - used:
        raise ValueError(f"Unused upstream license source: {path}")
    manifest = {
        "scope": scope,
        "target": args.target,
        "cargo_lock_sha256": sha256(lock_bytes).hexdigest(),
        "rustc": command("rustc", "--version"),
        **generator_metadata,
        "packages": metadata,
        "upstream_sources": provenance,
        "files_sha256": {name: sha256(data).hexdigest() for name, data in sorted(files.items())},
    }
    files["manifest.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    destination.mkdir()
    for name, data in sorted(files.items()):
        path = destination / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("xb") as output:
            output.write(data)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError, KeyError) as error:
        raise SystemExit(str(error)) from None
