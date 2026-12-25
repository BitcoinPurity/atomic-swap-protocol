#!/usr/bin/env bash
set -euo pipefail

if [[ "$(node --version 2>/dev/null || true)" == v24.* ]]; then
  exit 0
fi

case "$(uname -s):$(uname -m)" in
  Linux:x86_64)
    release=node-v24.24.0-linux-x64
    checksum=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937
    ;;
  Linux:aarch64)
    release=node-v24.24.0-linux-arm64
    checksum=b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8
    ;;
  *) echo "Unsupported Node.js runner platform" >&2; exit 1 ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
curl --proto '=https' --tlsv1.2 --fail --silent --show-error \
  "https://nodejs.org/dist/v24.24.0/$release.tar.gz" -o "$scratch/$release.tar.gz"
printf '%s  %s\n' "$checksum" "$scratch/$release.tar.gz" | sha256sum --check --status
mkdir -p "$HOME/.local"
tar -C "$HOME/.local" -xzf "$scratch/$release.tar.gz"
printf '%s\n' "$HOME/.local/$release/bin" >> "$GITHUB_PATH"
