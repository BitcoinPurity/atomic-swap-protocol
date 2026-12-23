# Owned wallet journal settlement read-only review v1

`WalletWatchActions.reviewSettlement(parameters)` MUST operate only in the
original current wallet watch callback. Parameters are the original SDK
`SettlementParameters` and MUST be cloned before asynchronous work. An escaped
callback, stopped watch, locked wallet or competing raw operation MUST fail.

The authenticated session, original binding/negotiation predecessors, created
journal origin, namespace and exact SDK revision/epoch/snapshot MUST remain
current before and after all reads. The wrapper MUST use the SDK's journal source
catalogue, recorded history projection and Native dual-chain settlement review;
it MUST NOT infer an outcome from accepted service responses, txids or a runtime
boolean. Native policy, exact script/payment, mixed outcomes, confirmation,
recorded reorg paths and complete immutable peer notice checks remain mandatory.

One monotonic UTC and real-time 30-second scope, cancellation and Native evidence
expiry MUST bound the operation. Wallet source changes or SDK revision changes
MUST refuse the current result. The operation MUST NOT write the wallet or swap
journal, ask a signer, assemble/upload a transaction, publish messages, resolve
inventory or manufacture a receipt.

The return value is the SDK `BrowserJournalSettlementReview` plus `session_id`
and `cold_observation`. It contains only public contract/payment/history/tip
metadata and commitments. It MUST NOT contain raw spending transactions or the
preimage. All six flags remain false: funds, broadcast, secret exposure, recovery
reactivation, inventory release and receipt authority. The review is a statement
under the declared fixed-path risk assumptions, not a permanent finality claim.

Cold or paused observation MAY obtain a current read-only review if the SDK can
validate its complete retained history and current proofs. This MUST NOT clear
quarantine, reactivate recovery or select a historic signing/broadcast candidate.
The cold flag MUST reflect the actual retained journal state, not a caller hint.
Failed and partial reviews MUST preserve all original funding/recovery obligations.

Maker inventory authorization, key proofs, paired checkpoint/ledger persistence,
receipt privacy consent and user-facing terminal UI remain separate interfaces.
A read-only outcome MUST NOT be reused as their authority; each must obtain fresh
proofs and its own approvals before committing.
