# Purity Atomic Swap

Purity Atomic Swap is an experimental peer-to-peer swap between Bitcoin Core (BTC) and Bitcoin Purity (BTC1). A maker publishes a signed offer, a taker requests a fill, and both parties negotiate the terms before locking funds in hash time-locked contracts (HTLCs) on their respective chains. Each participant signs locally. Relays carry messages, and Electrum services supply chain observations and submit approved transactions.

The project supports isolated regtest development and a browser demo on Bitcoin Core Signet and Bitcoin Purity Signet. **Mainnet is disabled.** Use Signet test coins for the public demo.

## Run the browser demo locally

Install Node.js 24 or later, Python 3.11 or later, the Rust toolchain, and the WASM build prerequisites from the [development guide](docs/development.md). In the repository, build the browser artifacts.

~~~sh
npm ci --ignore-scripts
bash tools/build-wasm.sh
npm run web:build
~~~

Start the web server. The demo relays messages through the public Nostr relay `wss://relay.bitcoinpurity.org` by default.

~~~sh
npm run web:serve
~~~

Open [the maker demo](http://127.0.0.1:8080/trading.html?demo=maker). Create or unlock a Signet test wallet, publish the offer, and open its taker invitation in a separate browser profile with a separate wallet. The demo exchanges 0.00005 BTC1 for 7,500 BTC satoshis. Follow the wallet, order, preparation, funding, and redemption screens. Use the refund screen for a timed-out contract and the wallet backup for recovery. Review each wallet approval before authorizing an action. The [Signet runbook](docs/signet-manual-acceptance.md) covers setup, independent profiles, funding and refund checks, and recovery.

The [protocol lab](http://127.0.0.1:8080/) exercises messages and relay behavior. The [trading workbench](http://127.0.0.1:8080/trading.html) provides the general browser entry point. For an isolated two-chain setup, use the [regtest runtime guide](docs/development.md).

## Repository guide

| Path | Purpose |
| --- | --- |
| [shared/wire](shared/wire/) | Signed event encoding and shared wire types |
| [order-protocol](order-protocol/) | Negotiation, order amendments, and inventory |
| [swap](swap/) | HTLCs, chain adapters, signing boundaries, runtime, and recovery |
| [bindings/wasm](bindings/wasm/) and [web](web/) | Rust verification bindings and browser applications |
| [specs](specs/) and [test-vectors](test-vectors/) | Normative specifications, schemas, chain profiles, and interoperability vectors |
| [tests](tests/) | Specification, unit, integration, browser, and regtest coverage |

## Documentation

- Start with the [protocol overview](docs/protocol/README.md) for the swap sequence and trust boundaries.
- Use the [architecture](docs/architecture.md) to find component boundaries and the [API contract](docs/api-contract.md) to find supported interfaces.
- Read the [requirements](input/requirements.md), [product specification](docs/requirements/product-spec.md), and [task index](docs/tasks/README.md) for scope and traceability.
- See the [security policy](docs/security.md), [threat model](docs/threat-model.md), and [recovery guide](docs/recovery.md) for operational limits and recovery procedures.

## Validate changes

Run the repository checks and Rust workspace tests from the repository root.

~~~sh
npm run check
cargo test --locked --workspace
~~~

The [testing guide](docs/testing.md) describes the additional integration, browser, and funded regtest suites. Public Signet acceptance is a separate exercise using test coins. See the [release requirements](input/requirements.md#req-008-validation-and-release-gates).

## License

Project code is licensed under the [MIT License](LICENSE). See the [web dependency licenses](licenses/web/) and [upstream vector notices](test-vectors/upstream/NOTICE.md).
