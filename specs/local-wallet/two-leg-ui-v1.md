# Owned two-leg funding UI v1

Status: regtest reference frontend and synthetic-chain integration requirements.

Each party MUST create and retain its own original journal, writer and live watch
through READY, funding and notice actions. A stopped or cold watcher MUST NOT be
replaced to recover ordinary funding authority. Each role/market mapping MUST use
the original ORDER initiator assignment; UI helpers MUST NOT assign Initiator
permanently to maker, seller, BTC or BTC1.

The UI MUST show each selected session's authenticated Native public input-wallet
address and script for each chain. It MUST clear them when the wallet is locked
or selection is cleared. Address display is not an isolation, maturity or funds
proof. Preparation MUST still prove the selected session's actual inputs.

Initiator signing, disclosure, queueing, broadcast, notice signing and notice
sending MUST retain their independent approvals. Participant MUST consume the
authenticated original first notice, actual first funding inclusion and current
positive consumption scan before its signing approval; the manually supplied
height MUST NOT be treated as proof. Original signed/local confirmation, work,
time and fee policies MUST remain enforced. Second notice receiving MUST NOT
itself authorize revealing a secret or infer settlement.

Notice-history authentication MUST distinguish original acceptance from current
action authority. New local notice records SHOULD retain the authenticated
original journal's negotiation source. If a saved source is byte-identical in
kind and JSON to that original source, its negotiation construction MUST be
revalidated at the original authenticated journal creation time. The record
creation MUST NOT precede that time. Other legacy saved sources MUST retain their
existing validation at record creation, with no automatic rewrite or activation.

Signature/record validation MUST still reconstruct the exact original notice at
notice creation, with the original frozen candidate, READY pair and deadlines.
Every new signing or sending action MUST additionally revalidate current
protected sources, original origin, current warm SDK state and durable attempts.
Historical authentication MUST NOT renew a reservation or enable a new trade.

Synthetic mined funding uses complete Native-validated headers, txid Merkle and
witness commitments, but MUST NOT be claimed as Core consensus/mempool acceptance.
Actual Core user flows, complete negotiation UI, redemption/refunds/recovery,
inventory/receipts and final Phase8/9 gates remain independent requirements.
