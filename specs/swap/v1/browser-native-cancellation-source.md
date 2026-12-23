# Native cancellation journal commitment and history projection

REQ-006 / TASK-009. Experimental regtest only. This extends the [journal source](browser-journal-cancellation-review.md) and [pure cancellation inventory preparation](browser-cancellation-inventory.md). It is a local read-only boundary, not a protected inventory write capability.

`BrowserCancellationReview.verify_journal_source(snapshot_json, source_json, now_utc)` MUST require a current cancellation review with verified supplied-record history. Native MUST independently parse the complete snapshot and source with duplicate/depth/size checks, recompute the complete snapshot and catalogue tagged JCS digests, and enforce the exact source schema. Source issue UTC + 30 seconds MUST equal source expiry; current UTC MUST stay inside that original interval. Returned format MUST be purity-browser-native-cancellation-source-v1 with trade/agreement/actor, journal_revision, writer_epoch, state_digest, source_digest, candidate_context, independently derived history, original checked_at_utc/expires_at_utc and six false permissions.

Native MUST recover the signed Context/control identity and historical monotonic state flags. A recovery-only flag may differ from recovered control only under the existing isolation projection; it does not reactivate the state. Native MUST bind both watch profiles/scripts to the signed HTLCs, validate watch clock/round and canonical loss/pause metadata, reconstruct original frozen funding and its exact READY pair, and reconstruct and verify every retained fee candidate's signatures. Ordered candidate revisions/epochs, candidate digest, first cancellation termination and exact selected six-field request MUST remain bound. Unknown financial record prefixes and financial outbox payloads without an exact retained transaction/kind/action MUST fail. Transaction byte parsing alone MUST NOT be represented as signature validation of other financial families.

Before accepting a source binding, Native MUST also invoke the independent
[control/origin](browser-native-control-history.md), [PRIVATE/terminal](browser-native-private-history.md),
[ordinary funding](browser-native-funding-history.md) and [funding-fee](browser-native-funding-fee-history.md)
history validators with the exact same complete snapshot, source revision and
epoch. Presence of ordinary refund queue/attempt/delivery, emergency-refund,
first-reveal/first-redeem queue/attempt/delivery, or Participant-redeem family fields
MUST invoke their corresponding independent Native history validators. Empty or
orphan family members MUST NOT bypass validation. Rehashing the snapshot or
catalogue MUST NOT substitute for those semantic checks. This does not widen the
existing financial-family allowlist; unsupported Initiator/managed/inventory
history remains subject to its existing rejection and separate integration gates.

Every exported watch, authorization, fee candidate/attempt/delivery, funding status and sequential funding confirmation/spend MUST equal its corresponding retained snapshot value. Native MUST revalidate supplied recovery/watch authorizations using the existing key proofs and signed Context, and funding spend records using the existing signature verifier. Unknown opaque nonfinancial metadata MUST remain committed by the full snapshot digest even when it is not exported. Neither digest establishes that a supplied snapshot is a genuine held journal.

Native MUST independently implement the root-input history projection defined by the journal source specification. It MUST preserve insertion order, tip/anchor deduplication, quotas, original funding anchors, quote timestamps, legacy uncertainty and observation faults. Its projected history MUST produce exactly the recorded-history digest already verified by the cancellation review against chain paths/blocks. A correctly verified reduced history MUST therefore fail to bind a snapshot whose projection contains additional history. Rebinding an opaque review to a different source MUST fail without replacing the original binding.

After a successful binding, inventory request/preparation MUST require the exact bound swap revision, writer epoch, state digest and catalogue digest. Native MUST clip the inventory review expiry to the original source deadline. A pure source-free cancellation review retains its old pure preparation contract; it MUST NOT be used as protected journal authority.

The browser journal review MUST call this Native method after chain/history verification and before the consumer. `withCancellationReview` MAY receive an optional final retainedSource argument, cloned before awaits. It MUST still verify the source against the complete current snapshot with Native, exact candidate/revision/epoch and the current chain proof. Retention does not grant trust to caller JSON. The approval producer MUST capture one original complete source and reuse it during all fresh chain reviews; fresh observations MUST NOT silently replace its signed source digest or extend its deadline.

## Parsing limits

Native source/snapshot parsing MUST be bounded at 8,388,608 bytes. `purity_wire::parse_archive_strict` MUST retain duplicate-key rejection and the existing depth limit. Only integer tokens directly under a field named code MAY be accepted for retained local RPC rejection metadata, with absolute value at most 9,007,199,254,740,991. Fractional/exponent numeric tokens and other numeric fields MUST fail. The wire parser stays at 32,768 bytes with no numeric tokens; the existing local parser stays at 1,048,576 bytes with no numeric tokens. The approval producer's existing complete-snapshot hashing quota is unchanged.

## Remaining gate

This verifies complete exported source equality and independently projects its root-input history. It now independently repeats the above declared Native family checks. Other application-policy, managed/inventory and unsupported family composition remain incomplete; the existing journal/getter checks remain mandatory. Genuine owner authentication, protected paired persistence, complete Native protected-source integration, late original-funding monitoring, release-after-reorg and actual Core cancellation lifecycle acceptance remain required. Cold imports stay quarantined; mainnet and complete Phase 7–9 remain unapproved.
