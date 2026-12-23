# Regtest and Electrum scenario tests

Run the commands from the repository root after installing the tools in the [development guide](../../docs/development.md). The current scenario drivers use local Electrum protocol fixtures. The native runtime, gateways, relays, or browser clients connect to those fixtures as required by each case. Public Signet test-coin acceptance uses a [separate runbook](../../docs/signet-manual-acceptance.md).

The [regtest CI job](../../.github/workflows/check.yml) is the complete runnable matrix. It includes build targets and option combinations for each driver. Use a fresh report path for each run you want to retain. CI uses `CARGO_PROFILE_DEV_OPT_LEVEL=2` for CPU-intensive helpers while keeping artifacts under `target/debug`.

## Two-chain HTLC smoke test

~~~sh
cargo build --locked -p purity-chain-backends --bin purity-chain-access --example regtest_htlc_proof
cargo build --locked -p purity-swap --example regtest_fixture
python3 tests/regtest/htlc_cycle.py --report target/regtest-report.json
~~~

This checks both chain orders, redemption, reorg handling, and refund maturity. The report identifies the source as Electrum and the mode as loopback protocol fixtures. The same fixtures also drive `signed_two_leg.py`, `funding_witness.py`, and `backend_probe.py`. For their build targets and parameters, use the workflow and each script's `--help`.

## Native negotiation and funding observation

~~~sh
cargo build --locked -p purity-swap --example regtest_agreement_fixture
cargo build --locked -p purity-swap-runtime --bin purity_swap_regtest_agent --bin purity_swap_regtest_negotiator
python3 tests/regtest/native_negotiation.py --report target/electrum-native-negotiation.json
python3 tests/regtest/native_negotiation.py --reverse --report target/electrum-native-negotiation-reverse.json
~~~

The negotiation driver starts the relay fixtures and negotiator processes. Use the following current drivers for the related scenarios. The workflow provides prerequisite builds for each.

| Scenario | Current driver |
| --- | --- |
| Counterparty funding evidence, restart, and reverse chain order | [durable_peer_funding.py](durable_peer_funding.py) with `--role initiator` or `--role participant` |
| Independent watch review and reorg | [durable_watch_review.py](durable_watch_review.py) with `--scope` |
| Funding preparation and durable notices | [funding_preparation.py](funding_preparation.py) and [continuous_negotiation.py](continuous_negotiation.py) with the explicit Electrum scenario flags in the workflow |
| Funding CPFP and dispatch recovery | [cpfp_runtime.py](cpfp_runtime.py) and [durable_cpfp_dispatch.py](durable_cpfp_dispatch.py) |
| Funding cancellation and fee approval | [abort_cancel_runtime.py](abort_cancel_runtime.py) and [cancel_quote_freshness.py](cancel_quote_freshness.py) |
| Refund preparation, signing, and dispatch | [durable_refund_preparation.py](durable_refund_preparation.py) |

Use explicit scenario flags with `continuous_negotiation.py`. For example, this runs the first-leg stalled-reveal case after the workflow's prerequisite builds.

~~~sh
python3 tests/regtest/continuous_negotiation.py --native-secret --prepare-funding --settle \
  --stall-before-reveal first --report target/electrum-stalled-reveal-first.json
~~~

Historical Core RPC modes are retired. Current fixtures exercise their named cases under the recorded conditions. Keep historical results tied to their original runner and configuration.

## Browser gateway checks

Build the gateway and browser artifacts before running the browser suite.

~~~sh
cargo build --locked -p purity-chain-backends --bin purity-chain-access
cargo build --locked -p purity-swap --example regtest_agreement_fixture
bash tools/build-wasm.sh
npm run web:build
npm run test:fee-browser-probe-contract
npx playwright install chromium firefox webkit
npm run test:browser -- --config=playwright.matrix.config.mjs real-chain-access.spec.mjs
~~~

The gateway tests use loopback services and verify browser handling of chain evidence. For native recovery CLI commands and the meaning of preserved case records, see the [recovery guide](../../docs/recovery.md).
