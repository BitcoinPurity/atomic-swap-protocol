# Browser recorded settlement history

REQ-006 / TASK-009, experimental regtest. This supplements the [opaque current settlement review](browser-settlement-review.md); it does not release inventory.

## Observation retention

Every newly observed confirmed watch spend in the ordinary watch loop MUST append immutable `first_tip={tip_hash,tip_height,tip_chainwork,observed_at_utc}` to that spend's existing outpoint/txid/block/height record, using the same verified scan. Repeated observations MUST retain the original tip. Confirmed outputs and spend arrays MUST remain append-only exact prefixes. Watch identity, chain profile, script and birthday height MUST remain fixed; the first birthday block hash MUST remain fixed once present; `reorg_seen=true` MUST never be cleared by ordinary transitions. Ordinary encrypted journal transitions MUST enforce these rules, including while paused or recovery-only.

Restored legacy spends without first_tip MUST remain readable without retroactively adding a first tip to them. Their history is explicitly unanchored; new records use the new schema. Validation MUST reject malformed tips, tip heights below the spend inclusion height, invalid u256 work and inconsistent UTC fields. Retention is not a new signing or funds permission.

The native watch-resume authorization verifier MUST accept and validate the optional first_tip in its preserved_watch with the same exact fields, canonical hashes/work/integers, tip_height >= spend height and observation UTC <= preserved watch checked UTC. Legacy entries without that field remain valid; removing it is not a compatibility conversion because it changes the signed body.

A dedicated, independently approved protected watch-resume checkpoint MAY project a new current watch according to its existing specification. It MUST retain the full pre-resume watch in the immutable signed authorization history. Current records alone are therefore not a complete history catalogue; future inventory verification MUST include all prior protected checkpoint watches as well as current watch and private spend records. This change does not replace that separate authorization mechanism.

## Native history review

The opaque review retains both current Electrum tips and their local profiles. `review.verify_recorded_history(history_json,proofs_json,now_utc)` MUST check current freshness, strict schema/integers and same fixed chain profile/anchor. History is `{first,second}`; each leg is `{anchors,prior_tip,prior_reorg_depth,observation_fault,unanchored_spend_count}` with optional `prior_tips` (an array of at most 256 tip objects). An absent prior_tips means an empty array; null or malformed values MUST fail. `prior_tip` is null or a tip object. An anchor is `{spending_txid,spending_block,spending_height,tip}`; tip is `{tip_hash,tip_height,tip_chainwork,observed_at_utc}`. Integers are decimal strings, hashes/work are lowercase 64-character hex. Anchors MUST be unique by spending txid + block + tip hash + observation UTC, at most 256 per leg. Repeated observations of the same spend MUST match the indexed tip at every recorded height. Independent prior_tip/prior_tips entries MUST be unique by tip hash + observation UTC. Prior depth/count fit u32. Tip UTC MUST be no later than now.

Proofs are `{first,second}`, with one to five Electrum position batches per leg. Each batch MUST have the same approved profile, observation timestamp and current tip as its settlement leg. Each retained tip hash, height and fixed regtest work MUST match the indexed position. A retained spend anchor MUST match the current settlement transaction ID, block and height. An orphaned or unavailable recorded tip or spend anchor MUST leave history approval pending.

The verified reorg floor is the carried prior depth, raised to at least one for an observation fault or unanchored count. The declared recent depth MUST meet that floor and its original policy. A declaration cannot substitute for a missing or disputed indexed observation.

History JSON is bounded to 262,144 bytes and proof JSON to 16,002,048 bytes. Canonical decoding MUST reject duplicate/unknown fields and noncanonical integers. The history digest uses `Purity/BrowserSettlementRecordedHistory/v1` tagged hash of `{context_id,local_author_pubkey,history}`. After success the native review MUST keep that digest immutable; retrying the identical history is allowed, changing it is rejected. Failures MUST not install partially checked history.

Returned/finished current review adds `recorded_history_digest`, `first_verified_reorg_floor`, `second_verified_reorg_floor`, both unanchored counts and `history_scope="supplied_records_only"`; `reorg_history="verified_supplied_recorded_paths"`. All funds/broadcast/exposure/recovery/inventory/receipt permission flags remain false. Native verification covers the supplied records and the exact indexed settlement spend. A future protected inventory producer MUST derive and pin the full catalogue from its actual current journal/revision/epoch, compare this digest and independently approve risk. It MUST NOT accept caller-selected JSON as a substitute for that source binding.

## Reader

`withSettlementReview` accepts optional `recorded_history` after the signal. It clones that history before I/O, reads the indexed positions of the recorded tips under the current Electrum tip and calls the native verifier before the consumer callback. It shares the joint deadline, cancellation, byte quota and final tip recheck. The result and borrowed handle remain read-only and are released by the enclosing scope.
