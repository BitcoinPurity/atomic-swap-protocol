# Browser journal-bound paired settlement review

REQ-006 / TASK-009, experimental regtest. This extends the [complete local source catalogue](browser-settlement-source.md) and [native historical review](browser-settlement-history.md). It grants no action permission.

## Public contract

`BrowserSwapWatcher.withSettlementReview(parameters, consume, signal?)` MUST be single-use and MUST derive its catalogue from its actual current writer. It MUST NOT accept caller-selected histories, funding bindings, peer notices or start heights. A final optional retainedSource MAY carry a previously captured complete source only under the strict [Native source binding](browser-native-settlement-source.md); it MUST be cloned before awaits and is not authority. Parameters are the existing local SettlementParameters; their recent reorg depths are explicit policy declarations, not proof of network-wide reorg history. The method MUST clone parameters before asynchronous I/O.

The operation MUST pin the full original journal snapshot, journal revision, writer epoch and complete state/source digests. It MUST derive both Native funding bindings and watch birthdays from that catalogue. Every supported currently stored source MUST be projected as specified below before Native historical validation. A missing source or inconsistent history MUST fail closed, without returning a partial review.

## History projection

For each leg the projection MUST retain independent `{tip_hash,tip_height,tip_chainwork,observed_at_utc}` observations from:

- the current watch's last scan and immutable known-spend first_tip;
- every signed ordinary recovery review's chain tip, candidate scan, confirmed contract and pool-contract tip;
- every signed locally-unfunded recovery review's chain tip, candidate scan and confirmed script scan;
- every signed watch-resume record's complete preserved watch and risk chain tip/discovery, in addition to its underlying recovery review;
- all sequential own funding confirmation records, own spend funding observations and the current own funding observation.

Pool/mempool tips are historical tip observations only; an unconfirmed pool spender MUST NOT become a confirmed inclusion anchor. Confirmed scan matches MUST become anchors only when their outpoint equals the Native agreement-bound funding outpoint. Archived contract observations MUST retain the exact bound outpoint. Historical non-reference spends MUST remain recorded for inclusion/risk verification even if a later current spend has a valid reference branch. Unrelated script outputs remain in the source catalogue but do not become this agreement's spend anchors.

Tips MUST be deduplicated only by tip hash + recorded UTC; identical hashes MUST have identical height/work. Anchors MUST be deduplicated only by spending txid + spending block + tip hash + recorded UTC; their height MUST agree. Every observation time MUST be no later than the source's checked UTC. Distinct observations MUST NOT replace older ones. Each tip/anchor collection is limited to 256 entries per leg; exceeding the native proof/schema quotas MUST fail closed.

Legacy known spends without first_tip MUST contribute a unique txid/block unanchored count even when another source anchors the same spender. They MUST NOT be retroactively filled in. Current or archived watch errors/reorg flags, saved CHAIN_REORG/CHAIN_READ_FAILED/FUNDING_CONFIRMATION_LOST/LEGACY_UNKNOWN causes, and own funding observation errors/loss MUST retain an observation_fault on the applicable leg. A null-leg chain/unknown cause applies to both legs. A paused watch without any saved cause MUST remain unknown on both legs. Explicit LOCAL_ABORT/PEER_ABORT causes alone MUST NOT invent a chain-reorg floor. Every archived watch uses its own saved causes. Funding risk rounds are watch counters and MUST NOT be interpreted as block-depth evidence.

The projection uses each leg's anchors, prior_tip=null, prior_tips containing all independent retained tips, prior_reorg_depth="0", observation_fault and unanchored_spend_count. A zero carried depth does not waive the Native verifier's removed-path/uncertainty lower bound or the caller's declared risk depth. The projection MUST be deeply immutable. Native MUST authenticate all paths/inclusion blocks and compare its resulting lower bounds with the original local policy before invoking consume.

## Scope and output

One outer window of at most thirty UTC and monotonic seconds MUST cover source derivation, both current snapshots, current scans, all historical proof reads and the consumer. UTC MUST be canonical u64, nondecreasing and reject expiry overflow. Cancellation MUST propagate through readers. Exact snapshot/revision/epoch/current-writer checks MUST surround source selection, snapshot reads, the consumer and successful return. Both current chain tips MUST be rechecked by the paired reader before successful return. All native control/scan/leg/review handles MUST be freed on every exit.

The callback receives the borrowed opaque Native review and a deeply immutable summary:

```
format = "purity-browser-journal-settlement-review-v1"
trade_id, agreement_id, local_author_pubkey
journal_revision, writer_epoch, state_digest, source_digest
checked_at_utc, expires_at_utc
history = {first, second}
assessment = existing Native SettlementAssessment with verified recorded history
funds_authorized = false
broadcast_authorized = false
secret_exposure_authorized = false
recovery_reactivated = false
inventory_release_authorized = false
receipt_authorized = false
```

Expiry MUST be the earlier of catalogue expiry and Native review expiry. Identity MUST match the catalogue; assessment MUST contain the immutable recorded_history_digest and reorg_history="verified_supplied_recorded_paths". The Native history_scope remains "supplied_records_only": Native verifies the supplied observations while this producer binds selection of the supported complete currently saved local journal. Neither asserts unseen global reorgs, deleted history or full storage rollback resistance.

consume MUST remain read-only and MUST NOT sign, upload, broadcast, release inventory or persist a terminal decision. The review and JSON summary MUST NOT be treated as permissions or transferable capabilities. Final freshness checks cannot undo side effects performed by a consumer. No journal mutation, transaction upload, private key access, recovery activation or receipt production occurs in this operation. Publicly observed witnesses/metadata MUST remain local. Future inventory approval MUST independently bind current risk and source, obtain explicit approval and use protected/recoverable persistence; current two-redeem/two-refund review does not complete mixed/one-leg terminal handling.

Native complete snapshot/source binding MUST run after chain/history verification and before consume. Inventory approval MUST retain its first complete source across fresh reviews, preserving original source digest and expiry. See browser-native-settlement-source.md.
