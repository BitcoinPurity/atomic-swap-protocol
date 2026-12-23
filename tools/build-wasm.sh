#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# LLVM's archiver preserves the WASM symbol index on macOS.
if [[ "$(uname -s)" == Darwin ]] && [[ -z "${AR_wasm32_unknown_unknown:-}" ]]; then
  host=$(rustc -vV | sed -n 's/^host: //p')
  export AR_wasm32_unknown_unknown="$(rustc --print sysroot)/lib/rustlib/$host/bin/llvm-ar"
  test -x "$AR_wasm32_unknown_unknown"
fi
cargo build --locked -p purity-wasm --target wasm32-unknown-unknown --release
wasm-bindgen target/wasm32-unknown-unknown/release/purity_wasm.wasm --target nodejs --out-dir target/wasm-node
printf '{"type":"commonjs"}\n' > target/wasm-node/package.json
wasm-bindgen target/wasm32-unknown-unknown/release/purity_wasm.wasm --target web --out-dir web/wasm
