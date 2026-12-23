# Protocol overview

The protocol coordinates a BTC–BTC1 swap across three independent layers. The order protocol negotiates terms and reserves inventory. A relay carries signed public events and encrypted peer messages. The swap protocol defines the HTLCs, timing policy, and chain evidence required for funding, redemption, and refund.

For encodings, validation rules, and state transitions, use the [normative specification index](../../specs/README.md). Use the [API contract](../api-contract.md) to find the runtime interfaces.

## Roles and terms

- The **maker** publishes an order and controls its inventory. The **taker** requests a fill. Either role can be the swap Initiator when the agreement allows it.
- The **Initiator** generates a 32-byte preimage, commits to its hash, and funds the first HTLC. The **Participant** funds the second HTLC after validating the first leg against the agreement.
- The first HTLC has the later refund locktime. Both legs use the same hash commitment. Amounts and fees use each chain's integer base units.

## Negotiation and settlement

1. The maker publishes a signed `ORDER` with the pair, side, amount, price, and policy. A taker sends `TAKE`. The maker sends `ACCEPT` to reserve the fill or `REJECT` to decline it. The signed agreement binds the roles, amounts, hash, HTLC parameters, confirmation thresholds, and deadlines.
2. Both peers validate the agreement and exchange `READY` records. The runtime prepares its local watch and recovery state before the supported funding workflow proceeds.
3. The Initiator signs and submits the first funding transaction with local authorization. The Participant checks the agreed outpoint, value, script, and current chain evidence before authorizing second-leg funding. `FUNDING_NOTICE` identifies a funding transaction and is checked against the original agreement.
4. The Initiator redeems the second HTLC with the preimage. The Participant extracts the preimage from the matching spend and uses it to redeem the first HTLC. The application tracks broadcast, mempool visibility, inclusion, and the applicable confirmation threshold.
5. If a leg remains unspent after its refund condition is satisfied, its funder can authorize a refund. The wallet checks the original outpoint, current spend status, and the chain's median-time-past against the agreed locktime. Funded abort and recovery remain tied to the original case.

See the [order protocol](../../specs/order/v1/README.md), [swap protocol](../../specs/swap/v1/README.md), and [settlement rules](../../specs/common/settlement.md).

## Relay and private messages

Relays are public Nostr relays. Each signed event travels whole inside a Nostr event. Clients publish with Nostr `EVENT` and read with `REQ`; a relay `OK` is publication acceptance, and stored events before `EOSE` form a snapshot followed by live deliveries. Endpoints independently check signatures, recipient and session bindings, expiry, and replay rules. Peer messages that carry private material use `PRIVATE` envelopes with HPKE. Relay acknowledgments cover relay handling. Peer receipt and chain confirmation require their own evidence.

See the [relay protocol](../../specs/relay/v1/README.md), [wire format](../../specs/common/wire.md), and [private envelope rules](../../specs/common/private.md).

## Inventory and receipts

The maker signs inventory changes with `ORDER_UPDATE` or `ORDER_CANCEL` under the order’s revision rules. Reserved amounts remain tied to the accepted fill until the applicable settlement or release condition has been verified. Receipt proposals and acknowledgments carry protocol evidence. Verifiers check the corresponding agreement, signatures, transaction family, and chain observations before applying a state or inventory change.

See [order inventory](../../specs/order/v1/README.md) and [receipt and settlement semantics](../../specs/common/settlement.md).

## Chain scope and recovery

Chain profiles bind the supported networks, consensus parameters, and identity checks. Regtest runs against isolated infrastructure. For the public Signet demo, the operator selects an Electrum service for each chain and accepts its reports for demo progress. The wallet still verifies its local transaction commitments and reconciles fresh spend and reorg observations before authorizing a dependent action.

Recovery uses the original encrypted wallet history, session records, and signed transaction bytes. If a submission result is unknown, reconcile the original transaction before offering a retry or replacement. An old backup may preserve a valid historical state whose spendability must be checked again.

See the [chain profiles](../../specs/chain-profiles/README.md), [recovery guide](../recovery.md), and [security policy](../security.md).
