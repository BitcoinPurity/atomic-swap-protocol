#!/usr/bin/env bash
set -euo pipefail

if command -v go >/dev/null 2>&1; then
  exit 0
fi

case "$(uname -s):$(uname -m)" in
  Linux:x86_64)
    archive=go1.24.7.linux-amd64.tar.gz
    checksum=da18191ddb7db8a9339816f3e2b54bdded8047cdc2a5d67059478f8d1595c43f
    ;;
  Linux:aarch64)
    archive=go1.24.7.linux-arm64.tar.gz
    checksum=fd2bccce882e29369f56c86487663bb78ba7ea9e02188a5b0269303a0c3d33ab
    ;;
  *) echo "Unsupported Go runner platform" >&2; exit 1 ;;
esac

scratch=$(mktemp -d)
trap 'rm -rf -- "$scratch"' EXIT
curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location \
  "https://go.dev/dl/$archive" -o "$scratch/$archive"
printf '%s  %s\n' "$checksum" "$scratch/$archive" | sha256sum --check --status
mkdir -p "$HOME/.local"
tar -C "$HOME/.local" -xzf "$scratch/$archive"
printf '%s\n' "$HOME/.local/go/bin" >> "$GITHUB_PATH"
