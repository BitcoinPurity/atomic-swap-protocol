# Owned wallet first redeem queue v1

`WalletWatchActions.queueFirstRedeem(options)` MUST run inside the original active
Initiator wallet watch callback. It MUST NOT reactivate a cold, paused,
recovery-only, settled or stopped session. The options contain exact
`risk_request_json`, secret-free `spend_request_json`, the existing SDK
`FirstRedeemPolicy`, and separately captured `approveSigning` and `approveReveal`
callbacks. Mutating the caller's options after invocation MUST NOT substitute
policy or consent.

The wallet MUST authenticate the current session, signed agreement, negotiation
predecessors, journal origin and original frozen funding. Those sources MUST be
rechecked around signing, reveal approval and both SDK journal commits. The
operation is bounded by cancellation, UTC monotonicity and a real monotonic
30-second budget; the SDK's independently checked evidence expiry still applies.

The existing SDK MUST validate both original FUNDING_NOTICE events and READY
pair, current full-chain outpoint proofs, signed and local risk minima, remaining
time, fees and node capability hints. A policy hint alone MUST NOT establish
chain inclusion or spend status. Missing or mismatching evidence MUST reject
before requesting a signature.

`approveSigning` MUST approve the exact wallet `SIGN_HTLC_SPEND` request, Native
transaction template, reveal plan and fee assessment. The signing request MUST
NOT contain the secret preimage or an assembled redeem witness. The wallet MUST
persist its strict signing intent before signing and completed signature before
returning only the DER signature to the SDK. A refused signature MUST NOT invoke
reveal approval. A refused reveal MAY retain the completed signature, but MUST
NOT create an exposure marker or redeem queue.

`approveReveal` MUST independently approve the SDK's exact `REVEAL_SECRET`
request. Before witness assembly, the SDK MUST commit its monotonic
`secret_exposure_possible` marker and bound dual-chain evidence to the encrypted
swap journal. The wallet source guard MUST run before and after that commit.
Failure after a durable marker MUST retain it and MUST NOT continue assembly.
Only after rechecking the durable marker and current chain evidence may the SDK
assemble the witness using the local secret and commit the exact redeem/outbox.
Queue persistence failure MUST retain any earlier durable exposure marker.

The wallet database and swap journal are separate stores. These checks MUST NOT
be described as cross-database atomicity or external rollback detection. A
failure after persistence MUST NOT erase prior signatures, markers or queues.
Cold reopen MUST preserve existing exposure history and remain observation-only.

The result contains only `action_id`, `txid`, `secret_exposure_possible: true`,
`funds_authorized: false` and `broadcast_authorized: false`. This operation MUST
NOT upload signed raw transactions, disclose the preimage to chain services or
relays, broadcast, acknowledge the outbox, release inventory or activate recovery.
A separate delivery operation requires fresh source/chain checks and independent
service disclosure and broadcast approval. Once a redeem reaches any network
service, exposure cannot be equated with confirmation or reversed by a reorg.
