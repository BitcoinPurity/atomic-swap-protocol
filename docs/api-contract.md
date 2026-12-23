# API contract

The [normative specifications](../specs/README.md) define versioned protocol bytes, validation, and state transitions. This page identifies the protocol entry points and the current runtime interfaces. The [architecture](architecture.md) describes which component owns each decision.

## Signed messages

| Interface | Contract |
| --- | --- |
| Common event envelope | [Wire format](../specs/common/wire.md), [JSON schemas](../specs/common/messages.schema.json), and [unsigned bodies](../specs/common/unsigned-body.md) |
| Order and inventory | [Order v1](../specs/order/v1/README.md) covers `ORDER`, `TAKE`, `ACCEPT`, `REJECT`, `ORDER_UPDATE`, and `ORDER_CANCEL` |
| Peer swap state | [Swap v1](../specs/swap/v1/README.md) covers `READY`, `FUNDING_NOTICE`, `ABORT`, `ABORT_ACK`, and `RECEIPT_PROPOSE` |
| Private transport | [PRIVATE envelope](../specs/common/private.md) defines HPKE encryption, authentication, and recipient binding |
| Settlement evidence | [Settlement rules](../specs/common/settlement.md) define receipt and chain-evidence semantics |

Recompute event IDs from the RFC 8785 canonical unsigned value and verify BIP340 signatures as specified. Enforce protocol version, context, expiry, and role before applying an event. A recovered historical event may remain valid evidence after its action window has expired.

## Asset and market context

The Bitcoin Core asset descriptor uses `ticker: "BTC"`, and the Bitcoin Purity descriptor uses `ticker: "BTC1"`. New context bodies use `market: "BTC1/BTC"` and bind the BTC1 base asset and BTC quote asset to their corresponding chain profile IDs. Compute `asset_id` and `network_context` from the actual canonical bodies using the [wire hash definitions](../specs/common/wire.md). The chain identifiers `bitcoin` and `purity` and the existing protocol field names are unchanged. Historical signed bodies and identities are retained for original-context interpretation. The Signet WASM API exports `public_signet_market_profile()` for the current market and `public_signet_market_profile_for_context(network_context)` for either exact supported context. An unknown context is rejected. The browser uses the original context when replaying wallet records and the current context when discovering new Signet orders.

## Relay WebSocket

Relays speak Nostr NIP-01. The browser demo defaults to `wss://relay.bitcoinpurity.org`; development and tests run a local Nostr relay at `ws://127.0.0.1:8787/ws`. A client wraps each signed event in a Nostr event, publishes it with `EVENT`, and treats `OK` as the relay’s handling of the submission. It reads with `REQ`, taking stored events before `EOSE` as a snapshot and later events as live delivery. Clients accept permessage-deflate from a relay that negotiates it. Read the [relay transport specification](../specs/relay/v1/README.md) for the wrapping, filters, the local session interface, cursors and limits.

## Electrum chain state migration

Online chain queries and submission use Electrum. The regtest gateway exposes `POST /v1/query` per configured chain via `purity-chain-access`. It accepts the operations defined by the [chain-access service](../swap/chain-access/README.md) and the [regtest runtime profile](../specs/chain-profiles/regtest-runtime.md). Native regtest entry points and the recovery CLI use [runtime adapters](../swap/runtime/README.md). Historical records retain their original format for offline validation.

### Public Signet browser gateway

With `--signet-electrum`, the [local web server](../tools/browser_static_server.py) exposes `GET /electrum/signet/tips`, which returns JSON heights keyed by `bitcoin` and `purity`. It accepts JSON `POST` requests under `/electrum/signet/`. The chain field is `bitcoin` or `purity`. The bundled gateway uses the Electrum endpoints configured in its source and the browser recognizes that same preset pair. A request selects the chain by name.

| Operation | Required fields |
| --- | --- |
| `fee`, `window` | `chain` |
| `positions` | `chain`, `height`, `tip_hash`, `heights` |
| `spend-time` | `chain`, `height`, `tip_hash`, `spend_height`, `spend_hash` |
| `headers` | `chain`, `known_tip`, `known_height`, `tip_only` set to `true` |
| `outputs` | `chain`, `scripthash` |
| `transaction` | `chain`, `txid`, `height` |
| `coinbase` | `chain`, `height` |
| `ancestry`, `ancestry-walk` | `chain` set to `purity`, `txid` |
| `raw` | `chain`, `txid` |
| `position` | `chain`, `txid`, `scripthash` |
| `status` | `chain`, `txid`, `scripthash`, `vout` |
| `mempool` | `chain`, `scripthash` |
| `history` | `chain`, `scripthash`, `height` |
| `broadcast` | `chain`, `txid`, `raw`, `height`, `tip_hash` |

`outputs` accepts optional boolean `include_positions`. Bitcoin Core `transaction` requests above the configured fork height can set `ancestor_lookback` to `true`. The gateway limits JSON bodies to 512 bytes, or 800,512 bytes for broadcast. The local gateway requires its loopback host and accepts only same-origin requests: a request must carry the exact local `Origin`, or `Sec-Fetch-Site: same-origin` when the browser omits `Origin`, and any other `Sec-Fetch-Site` value is refused. Broadcast requires an explicit matching origin. Tip reads are cached for 3 seconds. Responses distinguish invalid requests (`400`), host or origin failures (`403`), unsupported POST paths (`404`), read timeouts (`408`), and failed service observations (`502`).

The browser’s local wallet validates and approves funds actions before using the broadcast route. A successful response records submission to the selected service. Mempool or chain observations determine subsequent state. A timeout or ambiguous response requires reconciliation of the original transaction.

### Mainnet browser gateway

The local web server opens `/electrum/mainnet/` only when `--mainnet-electrum-bitcoin` is given as `ssl://host:port`. The repository presets no Bitcoin Core mainnet service. Bitcoin Purity mainnet uses the official service `ssl://electrum.bitcoinpurity.org:50002`, which `--mainnet-electrum-purity` replaces. The routes take the same requests as the Signet routes with these differences:

- `window`, `positions`, `spend-time`, `ancestry`, `ancestry-walk`, `mempool` and the `ancestor_lookback` request are not available. The browser takes this data from authenticated headers and proven rows.
- `header-page` takes `chain`, `start` and `count` (at most 2016) and returns consecutive raw headers with the current tip.
- `history` returns every confirmed transaction that touches the script, including payments from strangers. It fails when the script has more than 16,384 rows or the raw transactions exceed 7,900,000 hex characters. The browser verifier also refuses a history whose rows with their proofs exceed 8,000,000 bytes.
- `outputs` rows carry no proof and are hints only. A coin must pass a proven read before it can fund a swap.
- Every other confirmed transaction row carries `merkle`, an object with the zero-based `position` and the `branch` hashes returned by `blockchain.transaction.get_merkle`. When a node pair on the branch has the form of a 64-byte transaction, `merkle` also carries `coinbase`, an object with the `tx_hex` and `branch` of the first transaction of the block.
- The gateway checks the block hash at the activation height before it serves a connection. The browser repeats this check.

The gateway forwards data only. The browser verifies headers and Merkle branches under [mainnet chain evidence](../specs/local-wallet/mainnet-chain-evidence-v1.md).

## Browser and wallet interfaces

The browser uses [Rust/WASM verification](../bindings/wasm/) and TypeScript orchestration. The wallet owns keys, signed records, and user approval. The reader provides observations, and the watcher tracks the swap. Each wallet action must satisfy the matching versioned contract.

| Surface | Contract |
| --- | --- |
| Market and peer orders | [Signet market UI](../specs/local-wallet/signet-market-ui-v1.md) and [order transport](../specs/local-wallet/signet-order-transport-v1.md) |
| Preparation | [Signet READY](../specs/local-wallet/signet-ready-ui-v1.md) |
| Funding | [Signet funding packages](../specs/local-wallet/signet-funding-packages-v1.md) and [funding UI](../specs/local-wallet/signet-funding-ui-v1.md) |
| Spend and settlement | [Signet wallet terminal actions](../specs/local-wallet/signet-wallet-terminal-v1.md) and [settlement](../specs/local-wallet/signet-settlement-v1.md) |
| Recovery | [Recovery workspace](../specs/local-wallet/recovery-workspace-v1.md) and [flat recovery bundle v3](../specs/local-wallet/recovery-flat-bundle-v3.md) |

### Open Signet certificate read

Evidence imported from a wallet history is scoped to its original chain, transaction or outpoint, and observation context. Apply each operation’s [Signet watch evidence rules](../specs/local-wallet/signet-watch-evidence-v1.md). A fresh read can update eligible observations for the same signed operation. Before the next funds action, the wallet rechecks the evidence required for that action, including any reorg or spend change. The [recovery guide](recovery.md) covers reuse of historical records and supported recovery formats.
