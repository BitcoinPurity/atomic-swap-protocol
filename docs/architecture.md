# Architecture

Purity Atomic Swap separates signed protocol data, message transport, chain access, and local authority. Rust implements shared validation and the native runtime. TypeScript coordinates the browser application, with Rust verification exposed through WASM. The [product specification](requirements/product-spec.md) defines the supported use cases. The [API contract](api-contract.md) identifies their interfaces.

## Components

| Component | Responsibilities |
| --- | --- |
| [Wire](../shared/wire/) | Canonical messages, event identity, signature verification, Nostr wrapping, and common data types |
| [Order protocol](../order-protocol/) | Order and fill validation, role binding, reservation, and inventory transitions |
| [Swap core](../swap/core/) | HTLC scripts, transaction semantics, timing, and settlement checks |
| [Backends](../swap/backends/) | Chain-specific validation, Electrum access, and the regtest gateway |
| [Runtime](../swap/runtime/) | Native regtest coordination, persistent records, guarded transaction actions, and recovery |
| [WASM](../bindings/wasm/) | Browser-facing Rust verification and typed interfaces |
| [Web](../web/) | Protocol lab, trading workbench, Signet wallets, demo, and user approval screens |

The [specifications](../specs/README.md) define the wire and validation boundaries shared by these components. The [browser architecture](browser-architecture.md) covers local wallet, reader, and watcher details.

## Currency and market identity

Bitcoin Core (BTC) and Bitcoin Purity (BTC1) are the two chain display names and tickers. The shared wire format binds the signed `BTC1/BTC` market to its asset and chain profile IDs. Runtimes and browser clients use that context when selecting orders and validating agreements. The runtime chain identifiers remain `bitcoin` and `purity`. Stored recovery evidence retains its original signed market and profile IDs. See the [wire format](../specs/common/wire.md) and [migration analysis](migration-report.md).

## Authority and data flow

A browser or native client validates a signed agreement and stores its immutable terms. A public Nostr relay transports signed public events or encrypted messages, each wrapped whole in a Nostr event. The recipient verifies the original event, session, and role before applying a state transition. Transport acknowledgments, peer records, and chain observations are tracked as separate facts.

The wallet retains local signing material and private recovery records. A funding or spend action binds its approval to the network, original agreement, exact transaction, and relevant policy. The signer produces the local signature. The runtime stores a dispatch attempt before network submission and reconciles an unknown result against the original transaction.

Observation updates follow a separate path. Chain readers resolve transaction, output, and tip evidence through Electrum. The application distinguishes unavailable reads, unconfirmed observations, confirmation, conflicts, and reorgs. The signer and wallet apply their own validation and authorization rules to each action that would move funds.

## Electrum chain access

| Mode | Path | Trust and validation |
| --- | --- | --- |
| Public Signet browser | Same-origin `/electrum/signet/` gateway with one preset Electrum service per chain | The live demo uses those reports for its acceptance observations. It still binds approvals and signatures locally and refreshes spend and reorg facts. |
| Mainnet browser | Same-origin `/electrum/mainnet/` gateway with one Electrum service per chain: the official Bitcoin Purity service by default and an operator-supplied Bitcoin Core service | The browser authenticates headers from a fixed checkpoint and requires a Merkle proof for each confirmed transaction. See [mainnet chain evidence](../specs/local-wallet/mainnet-chain-evidence-v1.md). |
| Regtest browser | Chain-specific `purity-chain-access` service and configured Electrum endpoints | The browser verifies applicable chain and transaction evidence against its configured profiles and swap terms. |
| Native regtest and recovery | Runtime adapters and configured Electrum services | Native verification applies profile, transaction, ancestry, and recovery rules as required by the operation. Historical records can be checked offline. |

See the [gateway and adapter contract](api-contract.md#electrum-chain-state-migration) and the [chain profiles](../specs/chain-profiles/README.md).

## Local state and recovery

The browser keeps wallet state in its own profile. Encrypted records preserve the agreement, signed transactions, approval and dispatch state, and required observation history. Restoration imports records under the supported schema and validates the available evidence. Current chain observations govern the next eligible action. The native runtime similarly carries original case identity across restart and recovery.

See the [recovery guide](recovery.md) and the [recovery bundle specification](../specs/local-wallet/recovery-flat-bundle-v3.md).

## Static sub-routing acceptance

`npm run web:build` compiles the TypeScript modules. `npm run web:stage -- <empty-output-directory>` stages the static application, browser modules, WASM artifacts, and project `LICENSE`. Distribution dependency notices use the separate [notice generator](../tools/stage_web_notices.py). Preserve the generated directory layout and serve WASM with `application/wasm`. Verify both page entry points, module and WASM loading, and the configured relay under the deployment prefix. Public Signet chain access also needs its same-origin gateway. See the [development guide](development.md).
