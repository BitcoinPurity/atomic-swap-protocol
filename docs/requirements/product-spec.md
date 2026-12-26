# Product specification

Purity Atomic Swap lets peers agree on and execute an exchange between Bitcoin Core (BTC) and Bitcoin Purity (BTC1). The system combines signed order negotiation, replaceable message transport, and a locally authorized two-chain HTLC workflow.

## Supported environments

| Environment | Intended use | Interfaces |
| --- | --- | --- |
| Isolated Bitcoin Core and Bitcoin Purity regtest | Development, controlled funding and refund, and fault and recovery testing | Native runtime and browser workbench with configured Electrum services |
| Public Bitcoin Core Signet and Bitcoin Purity Signet | Test-coin workflows and the fixed two-profile demonstration | Browser Signet wallets and a same-origin Electrum gateway |
| Bitcoin Core and Bitcoin Purity mainnet | Swaps with real coins | Browser mainnet wallets and a same-origin gateway with the official Bitcoin Purity Electrum service and an operator-supplied Bitcoin Core service |

Mainnet is enabled for the browser wallet. [TASK-019](../tasks/TASK-019.md) records its validation and limits. No independent external security audit has taken place. Public release requires explicit authorization. See [the specifications status](../../specs/status.json) and the [security policy](../security.md).

## Currency names and signed market

The application uses the `BTC1/BTC` market, with BTC1 as the base asset and BTC as the quote asset. The `ticker` and `market` values participate in canonical asset and network context identities. New orders and their subsequent agreements use the corresponding new identities, as do the current-market test vectors. Internal chain identifiers `bitcoin` and `purity` and protocol field names retain their existing meanings. Historical signed records retain their original context and are reviewed under those original identities. See the [migration analysis](../migration-report.md) and [wire format](../../specs/common/wire.md).

## Orders and reservations

A maker publishes a signed BUY or SELL order. Orders and peer messages travel through public Nostr relays; see [message relays](#message-relays). A taker requests a full or partial fill. The maker checks the current revision and available amount before accepting and reserving that fill, or rejects the request. Amounts, prices, and fees use integer arithmetic. Accepted fills preserve the exact terms and roles. Revisions, cancellation, and reservation release follow the [order protocol](../../specs/order/v1/README.md).

## Funding, redemption, and refund

The wallet verifies the agreement and prepares watch and recovery records. The Initiator authorizes the first HTLC funding. The Participant validates the original first-leg evidence before authorizing the second leg. The Initiator redeems the second HTLC and reveals the preimage, which the Participant can use to redeem the first HTLC. The first leg has the later refund locktime. A funder may authorize an applicable refund once current chain evidence satisfies the contract’s locktime and spend conditions.

The UI distinguishes signature, submission, relay acceptance, mempool observation, inclusion, and final settlement. An uncertain dispatch is reconciled using the original transaction. Approval binds the transaction identity, amount, relevant fee and timing policy, and current context. See the [swap protocol](../../specs/swap/v1/README.md) and [settlement rules](../../specs/common/settlement.md).

## Open a double Signet browser transaction

Browser users can create or unlock a local wallet, negotiate, fund, redeem, refund, and restore supported original-case records on both Signets without running nodes. The reader and wallet preserve signed inputs, evidence identity, and original deadlines. They reevaluate fresh chain evidence before a funds action. Supported read-failure recovery can refresh observations for the original transaction and preserve the existing agreement and authorization history.

Encrypted portable wallet backups retain the wallet and supported swap records. The Signet trade recovery bundle supports 32 MiB of plaintext, including the seed, and up to 4,096 journal rows. The encrypted JSON file can be larger. New obligations (orders, takes, acceptances, controls, rejections, READY, funding signatures, funding notices, receipts and their signing intents) are refused beyond the limit. Protective and closing records (watch observations and evidence, ABORT and ACK, funding cancellation and its observations, inventory resolution, completion of reserved intents, and isolation reconciliation) are still written beyond it, so funds already at risk stay protected. Reads never fail because of the limit. The wallet reports its usage and warns at 75 % of either limit. Export beyond the limit fails with an explicit error, and only the seed backup can then be exported. Recovery validates records within the receiving version’s supported capacity and rechecks current eligibility for a subsequent action. See the [Signet wallet specifications](../../specs/local-wallet/) and [recovery guide](../recovery.md).

## Live Signet demo

The demo uses two independent profiles with local encrypted wallets. The maker sells 0.00005 BTC1 for 7,500 BTC satoshis, generates the preimage, and funds Bitcoin Purity first. The taker receives an invitation containing only the order ID and funds Bitcoin Core second.

The app guides the operator through wallets, negotiation, preparation, funding, redemption, refund, and progress. After agreement binding and local watch preparation, the demo handles READY automatically. The operator approves wallet funding and spend actions. Each new demo agreement uses the following thresholds and deadlines.

| Condition | Value |
| --- | --- |
| Funding confirmations | Bitcoin Purity 4, Bitcoin Core 1 |
| Settlement confirmations | Bitcoin Purity 4, Bitcoin Core 2 |
| First-leg funding deadline | 120 minutes from signed TAKE |
| Second-leg funding deadline | 150 minutes from signed TAKE |
| Reveal deadline | 159 minutes from signed TAKE |

The taker can use a preimage from the verified original Bitcoin Core mempool spend for the Bitcoin Purity leg. Both settlement thresholds still apply. A resumed demo continues under the original agreement. See the [two-profile Signet runbook](../signet-manual-acceptance.md).

## Swaps on mainnet

The user selects mainnet explicitly; the page opens on Signet otherwise. A mainnet wallet has its own keys, `bc1` addresses, browser database and backups, and it refuses orders, records and backups from another network. The interface shows the network at all times, names the chain next to every address, and states before funding that real funds are at risk and that the software has not been externally audited.

Order forms on mainnet require the maker to choose confirmations, chain work and deadlines. The fixed demo is not available.

Each user also sets a local minimum of added chain work before second funding, before the first redemption, and in settlement reviews. It can require the work of many mainnet blocks. The chain work in an order cannot, because one mainnet block already exceeds its largest value.

The wallet uses one Electrum service per chain. The local gateway uses the official Bitcoin Purity service by default. The person who runs the gateway supplies the Bitcoin Core service and can replace the Bitcoin Purity service. The wallet verifies block headers from a fixed checkpoint and requires a Merkle proof for every confirmed transaction. A service can still withhold blocks or transactions.

Bitcoin Core and Bitcoin Purity share their history up to height 961631 without replay protection. The wallet funds a swap only with coins that descend from a coinbase mined after Bitcoin Purity activation. A user whose coins lack such an ancestor first needs one qualifying coin to combine them with. See the [chain evidence specification](../../specs/local-wallet/mainnet-chain-evidence-v1.md).

## Message relays

Signed public events and encrypted peer messages travel through public Nostr relays. Each Purity event is carried whole inside a Nostr event, and every client verifies it end to end. A relay can delay, drop or withhold messages, but it cannot forge, alter or decrypt them. The demo uses `wss://relay.bitcoinpurity.org` by default, and users can configure other relays. The project ships no relay of its own. See the [relay transport](../../specs/relay/v1/README.md).

## Trust selected Electrum chain service

The public Signet browser gateway uses one preset Electrum service per chain. The demo accepts reports from those services under its demo trust policy. The browser settings recognize that preset pair. Local signing, original transaction binding, current input and spend checks, and reorg handling apply before dependent funds actions. Electrum is the online backend for the other supported runtimes as well. Each runtime retains its own evidence requirements, including the applicable ancestry and recovery checks. See the [chain access contract](../api-contract.md#electrum-chain-state-migration).

## Requirement traceability

| Requirement | Product or engineering contract |
| --- | --- |
| [REQ-001](../../input/requirements.md#req-001-repository-and-ownership) | Private project and explicit release decisions |
| [REQ-002](../../input/requirements.md#req-002-engineering-workflow) | Scoped changes, validation, and synchronized [task traceability](../tasks/README.md) |
| [REQ-003](../../input/requirements.md#req-003-implementation-and-network-scope) | Independent layers, Rust/WASM and TypeScript, and supported networks |
| [REQ-004](../../input/requirements.md#req-004-orders-and-inventory) | Signed orders, fills, revisions, and inventory |
| [REQ-005](../../input/requirements.md#req-005-htlcs-and-transaction-authority) | Two HTLCs and locally authorized funds movement |
| [REQ-006](../../input/requirements.md#req-006-transport-infrastructure-and-recovery) | Replaceable infrastructure, including public Nostr relays that may negotiate WebSocket compression, private messages, and encrypted recovery |
| [REQ-007](../../input/requirements.md#req-007-security-and-privacy) | Documented [threat model](../threat-model.md), evidence, and privacy assumptions |
| [REQ-008](../../input/requirements.md#req-008-validation-and-release-gates) | [Validation suites](../testing.md) and release gates |
| [REQ-009](../../input/requirements.md#req-009-experimental-implementation) | Experimental implementation and distinct acceptance decisions |
| [REQ-010](../../input/requirements.md#req-010-reviewed-protocol-baseline) | Frozen draft-v3 baseline and recorded Phase 0 approval |
| [REQ-011](../../input/requirements.md#req-011-browser-swaps-on-two-public-signets) | Public Signet browser trading and original-case recovery |
| [REQ-012](../../input/requirements.md#req-012-live-signet-demo) | Fixed two-profile Signet live demo |
| [REQ-013](../../input/requirements.md#req-013-electrum-chain-access) | Electrum online access and live demo trust boundary |
| [REQ-014](../../input/requirements.md#req-014-currency-names-and-protocol-market) | Unified names, new signed market identities and historical evidence preservation |
| [REQ-015](../../input/requirements.md#req-015-browser-swaps-on-mainnet) | Mainnet browser swaps with authenticated chain evidence |
