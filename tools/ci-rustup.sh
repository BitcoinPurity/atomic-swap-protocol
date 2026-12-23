#!/usr/bin/env bash
set -euo pipefail

if command -v rustup >/dev/null 2>&1; then
  exit 0
fi

case "$(uname -s):$(uname -m)" in
  Linux:x86_64)
    target=x86_64-unknown-linux-gnu
    checksum=b1c8cb14e30889e7e2999e6b69e62d9e9b9ffc0f4df8180564d306d9680e6c55
    ;;
  Linux:aarch64)
    target=aarch64-unknown-linux-gnu
    checksum=9f608c142e0e38a78957d0661ba1dfaf0b6fb37184cfaa4b9a0aa57af6184282
    ;;
  *) echo "Unsupported rustup runner platform" >&2; exit 1 ;;
esac

scratch=$(mktemp -d)
installer="$scratch/rustup-init"
trap 'rm -f -- "$installer" && rmdir -- "$scratch"' EXIT
curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
  "https://static.rust-lang.org/rustup/archive/1.29.3/$target/rustup-init" -o "$installer"
printf '%s  %s\n' "$checksum" "$installer" | sha256sum --check --status
chmod 0700 "$installer"
"$installer" -y --default-toolchain none --profile minimal --no-modify-path
printf '%s\n' "${CARGO_HOME:-$HOME/.cargo}/bin" >> "$GITHUB_PATH"
