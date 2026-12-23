# Joint browser recovery observation review

This regtest-only local interface combines [authenticated historical candidates](browser-recovery-catalogue.md) and [confirmed/current-pool contracts](browser-recovery-contract.md) for complete recovery authorization. It MUST NOT itself reactivate, sign, enqueue, send, reveal a secret, release inventory or permit new trades. Mainnet remains disabled.

## Historical and peer binding

`BrowserSwapWatcher.getRecoveryReview(peer_notice_json,signal?)` MUST be single-use under a live writer. The full catalogue MUST be derived internally through existing historical schema, signature, template, lineage and outbox validation, never supplied as a caller-selected candidate list. The original journal snapshot/revision and writer epoch MUST match the catalogue and a repeated journal read before chain queries. Both profiles MUST use the same approved verifier as the watcher.

This interface requires an installed READY watch, both persisted READY bindings and an exact own frozen funding record. The own leg MUST be first for Initiator and second for Participant. Its binding MUST be derived exclusively from that frozen record. The peer notice MUST be passed to the existing strict native binding parser without first parsing/reserializing away duplicate fields. Native membership, agreement, role, signature, amount, script, outpoint and historical time validation remain mandatory. Its READY pair MUST exactly match the frozen funding request, in Initiator/Participant order. Participant MUST require the exact first_notice retained in its own funding request. An Initiator with recorded first-reveal exposure MUST require the exact second_notice in the validated signature_record.risk_request_json. A caller may supply a signed peer notice before that notice is retained in revelation history, but cannot replace a known historical binding.

An unfrozen or missing-notice trade cannot use this particular contract-review interface; it remains isolated and available to the existing catalogue and observation APIs. This limitation MUST NOT justify assuming never-funded, inventory release or new trades. Locally-unfunded recovery is the separately specified [explicit scope](browser-unfunded-recovery.md), with full script observations and authenticated local eligibility rather than a missing-notice fallback.

## Common window

The operation MUST capture initial UTC, monotonic time and writer epoch before history validation. At asynchronous boundaries UTC MUST not rewind or exceed initial UTC by 30 seconds, elapsed monotonic time MUST be less than 30 seconds, caller cancellation MUST be honored and the writer MUST remain live at the captured epoch. A composed abort signal and timer MUST propagate to all chain operations. These checks do not force a non-returning caller-provided local writer or fetch implementation to settle; conforming journal/network adapters retain their own cancellation behavior. No partial review may return after expiry or cancellation.

Both owned Electrum snapshots MUST be acquired before per-chain observations. For each chain review the authenticated candidates, confirmed contract and pending transactions scoped to the contract script. After both observations finish, recheck each tip and the same script’s mempool commitment.

Current Electrum evidence MUST use `node_version=null`, `mempool_sequence=null` and `rbf="unknown"`. All contract, pool and candidate evidence MUST remain fresh through the final journal check. Historical approved records can retain their original source metadata.

Journal revision and entire snapshot MUST be rechecked after both chain rechecks and again after all asynchronous digest operations, immediately before returning. The latter check MUST prevent a journal mutation during crypto hashing from escaping as a current review. Native controls MUST be freed and timers/listeners removed on every successful or failing outcome. No candidate raw, local secret, full snapshot or selected transaction bytes may be uploaded or returned in the review.

## Immutable local result

The deeply immutable `purity-browser-recovery-review-v1` result MUST contain trade_id, agreement_id, local_author_pubkey, role, journal_revision, writer_epoch, state_digest, reviewed_at_utc (initial UTC), expires_at_utc (initial UTC + 30), preserved_state and chains. `state_digest` MUST retain the catalogue's `TaggedHash("Purity/LocalRecoveryState/v1",JCS(full snapshot))`. preserved_state MUST be the original journal state, not a newly synthesized Native recovery state.

Each chain MUST contain its tip, confirmed contract, pool contract, candidate scan and pool descriptor `{node_version,rbf,mempool_sequence,digest}`. The digest is lowercase `SHA256(JCS(script mempool descriptor))` and commits to the script, tip and ordered transaction and witness identities.

Unknown/unagreed contract branches and local absence remain explicitly unresolved observations. An authorization controller MUST reject insufficient evidence, preserve every pause/ABORT/exposure/history, verify agreed ownership keys, obtain independent explicit approval, repeat independent observations and perform its protected checkpoint. This review is not that controller and does not reconstruct an active outbox. Later funding/redeem/refund/fee actions still require their own current permissions and chain gates.
