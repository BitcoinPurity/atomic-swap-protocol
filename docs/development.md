# Development guide

Run these commands from the repository root. The browser tools support isolated regtest and public Signet test coins. For the protocol and service boundaries, see the [architecture](architecture.md) and [API contract](api-contract.md).

## Toolchain and build

Use Node.js 24 or later, Python 3.11 or later, Rust 1.96.0, and a C toolchain with Clang available for the WASM build. The Rust compiler and `wasm-bindgen-cli` versions below match the [CI workflow](../.github/workflows/check.yml).

~~~sh
rustup toolchain install 1.96.0 --profile minimal --component rustfmt,clippy --target wasm32-unknown-unknown
rustup override set 1.96.0
cargo install wasm-bindgen-cli --version 0.2.128 --locked
npm ci --ignore-scripts
~~~

On macOS, install Rust's LLVM tools for the WASM archiver.

~~~sh
rustup component add llvm-tools-preview
~~~

Build the browser application and its native test services. Install the local Nostr relay used by development and tests; it needs Go 1.24 or later.

~~~sh
go install github.com/fiatjaf/nak@v0.22.3
cargo build --locked -p purity-chain-backends
bash tools/build-wasm.sh
npm run web:build
~~~

The WASM build writes browser bindings to `web/wasm/` and Node bindings to `target/wasm-node/`. The TypeScript build writes modules to `web/dist/`. Rebuild the affected artifacts after changing their sources.

## Start the local app

The browser demo uses the public relay `wss://relay.bitcoinpurity.org` by default, so it needs only the web server. To work against a local relay, run it and the web server in separate terminals.

~~~sh
nak serve --hostname 127.0.0.1 --port 8787
~~~

~~~sh
npm run web:serve
~~~

The local relay accepts `ws://127.0.0.1:8787/ws` and keeps events in memory only. Open the [protocol lab](http://127.0.0.1:8080/) or [trading workbench](http://127.0.0.1:8080/trading.html), and enter the local relay URL in its relay settings. Check the relay with:

~~~sh
curl --fail --silent --show-error -H 'Accept: application/nostr+json' http://127.0.0.1:8787/
~~~

If the browser shows an older build, check which checkout the process serves and rebuild from that checkout. The local server sends `Cache-Control: no-store`.

## Open double Signet

`npm run web:serve` enables the same-origin Electrum gateway for Bitcoin Core Signet and Bitcoin Purity Signet using the preset service for each chain. The tips endpoint should return a JSON object with `bitcoin` and `purity` heights.

~~~sh
curl --fail --silent --show-error -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8080/electrum/signet/tips
~~~

For a local test of the static export, start with freshly built browser artifacts and stop the first web server before reusing port 8080. The staging command creates the output directory.

~~~sh
signet_stage_parent="$(mktemp -d "${TMPDIR:-/tmp}/atomicswap-signet.XXXXXX")"
signet_stage="$(cd "$signet_stage_parent" && pwd -P)/site"
npm run web:stage -- "$signet_stage"
python3 tools/browser_static_server.py 8080 --directory "$signet_stage" --signet-electrum
~~~

The staging command includes the project `LICENSE`. For a distribution that includes third-party notices, generate them separately with [stage_web_notices.py](../tools/stage_web_notices.py). Its destination is a new directory and it reads pinned crate archives and the Rust toolchain license files. Keep the staged directory layout and serve `.wasm` as `application/wasm`. A deployed Signet app needs HTTPS, a reachable WSS relay, and a same-origin `/electrum/signet/` gateway. The bundled Python server and its gateway are for loopback development. See the [gateway contract](api-contract.md#public-signet-browser-gateway).

### Double window live presentation

Open the [maker demo](http://127.0.0.1:8080/trading.html?demo=maker) and create or unlock a Signet wallet. Use a separate browser profile and wallet for the taker. Publish the demo offer in the maker profile and open the complete invitation in the taker profile. Follow the [Signet runbook](signet-manual-acceptance.md) to prepare test coins, verify each funding leg, and exercise redemption, refund, or recovery.

## Regtest chain access

For a regtest workbench, use separate Bitcoin Core and Bitcoin Purity Electrum services with the corresponding runtime profiles. Start one `purity-chain-access` gateway per chain. For one chain, substitute your Electrum address and runtime profile in the following command.

~~~sh
PURITY_ELECTRUM_URL=tcp://127.0.0.1:50001 \
PURITY_RUNTIME_PROFILE_PATH=/absolute/path/to/runtime-profile.json \
PURITY_ACCESS_BIND=127.0.0.1:8788 \
PURITY_ACCESS_ORIGINS=http://127.0.0.1:8080 \
cargo run --locked -p purity-chain-backends --bin purity-chain-access
~~~

Use a different port, Electrum address, and profile for the second chain. Enter both `/v1/query` URLs in the workbench's chain settings. The local profile and service must describe the same chain. See the [chain-access service](../swap/chain-access/README.md) and [regtest runtime profile](../specs/chain-profiles/regtest-runtime.md).

## Run checks

### Repository and workspace

~~~sh
npm run check
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
~~~

`npm run check` includes document integrity, protocol vectors, and Node and Python tests. Regenerate vectors only when changing their specified inputs or expected results. See the [vector guide](../test-vectors/README.md).

### Integration and browser

Build the native services, WASM bindings, and browser modules, and install `nak`, first. Playwright starts its own local web server and Nostr relays.

~~~sh
npm run test:integration
npx playwright install chromium
npm run test:browser
~~~

To run the three browser engines, install them and select the matrix configuration. To run a single browser test file, pass its name after `--`.

~~~sh
npx playwright install chromium firefox webkit
npm run test:browser -- --config=playwright.matrix.config.mjs
npm run test:browser -- signet-demo.spec.mjs
~~~

### Two-chain Electrum fixtures

Run the HTLC cycle to check both chain orders, redemption, reorg handling, and refund maturity against loopback Electrum fixtures. Use a fresh report path for each run you want to retain.

~~~sh
cargo build --locked -p purity-swap --example regtest_fixture \
  -p purity-chain-backends --example regtest_htlc_proof
cargo build --locked -p purity-chain-backends --bin purity-chain-access
python3 tests/regtest/htlc_cycle.py --report target/regtest-report.json
~~~

The script starts local fixture services and writes a JSON report with `source: electrum` and `mode: loopback protocol fixtures`. See the [regtest suite](../tests/regtest/README.md) for other scenarios and the [workflow](../.github/workflows/check.yml) for exact CI build flags and commands. The workflow runs integration and regtest in separate jobs. The full Playwright browser suite runs locally.

### Fuzz and dependency checks

The workflow pins the nightly toolchain and `cargo-fuzz` release. The following runs a one-minute smoke check for the wire target. The workflow lists additional targets and their input limits.

~~~sh
rustup toolchain install nightly-2026-09-22 --profile minimal
cargo install cargo-fuzz --version 0.13.2 --locked
python3 tools/seed-fuzz.py
cargo +nightly-2026-09-22 fuzz run wire -- -max_total_time=60 -max_len=32769
~~~

Run `cargo audit` with `cargo-audit` installed and `npm audit` to check reported dependency vulnerabilities. Use the [testing guide](testing.md) for validation coverage and the [security policy](security.md) for release gates.
