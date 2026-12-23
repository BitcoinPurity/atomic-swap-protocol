# Initiator public-secret target reader and dispatch

Status: local product adapter contract for the [Native Initiator plan](browser-initiator-redeem.md). This is a local browser API, not a wire message, new permission or Phase 7 approval.

## Fixed preparation scope

`BrowserChainBackend.withCheckedInitiatorRedeem(snapshot, context, own_first_request, actor, frozen_at_utc, public_knowledge, second_notice, parameters, creation_height, fee_policy, consume, signal?)` MUST select the Initiator's own first funding and the second settlement target. Application code MUST NOT choose a leg or override role through this API.

The snapshot MUST have been produced by the same backend instance. The actor and own funding MUST pass the Native frozen-funding validator. The signed second notice MUST be independently verified before any additional target scan/query. Its READY event IDs MUST equal the original first request pair, in order; Native preparation MUST also verify the exact READY objects. Notice creation MUST NOT exceed preparation UTC or the signed funding cutoff. The backend profile MUST equal the signed second chain profile. Missing Native capabilities, invalid consumer, foreign snapshot or malformed notice MUST fail before target IO.

The adapter MUST construct the Native plan using a complete owned second-outpoint scan. It MUST require the fixed Initiator plan format before invoking the consumer. Existing Participant APIs MUST retain first-target semantics and signatures. Public knowledge MUST be validated by Native code; source-chain disappearance MUST NOT require a fresh source read.

The checked assessment MUST contain the Native plan, same-tip positive Core chain and mempool outpoint hints, raw-free fee policy hints, explicit bounded fee policy, effective integer sat/kvB and conservative required fee. It MUST NOT contain the secret, source carrier raw or actual redeem witness. All three funds/broadcast/secret-exposure authorization flags MUST be false. Core versions MUST match the signed chain implementation baseline (BTC 310100, BTC1 290400); required replacement policy MUST reject unknown RBF capability. Fee and UTXO hints MUST NOT replace the owned Native scan.

The handle MUST be usable only during `consume`. UTC rollback, expiry, changed target tip, cancellation or an escaped/hanging consumer MUST invalidate it. `revalidate()` MUST reread current target hints, fees and tip. Runtime MUST call it before and after signer/approval callbacks and before protected persistence. Callback completion MUST NOT grant a future signature, upload or recovery permission.

## Target-only dispatch

`dispatchInitiatorRedeem(snapshot, record, fee_policy, node_version, require_full_rbf, before_upload, before_broadcast, check_local, signal?)` MUST accept only Initiator plan/record formats with false authority flags. The caller MUST reconstruct and independently validate the complete Native record against its original frozen funding, public knowledge and saved notice before calling this transport facade; the facade MUST NOT claim historical signature validation or journal ownership.

Dispatch MUST use the second plan's exact outpoint/profile/tip and fixed preparation/expiry window, complete owned current unspent proof, current pool/fee/RBF hints and exact preflight/broadcast bytes. `before_upload` MUST succeed before the first raw preflight query; it is the protected runtime's obligation to durably save the exact attempt. If that save fails, no raw MUST be uploaded. `before_broadcast` and `check_local` MUST retain independent live-writer/approval checks. Target state and fees MUST be rechecked after preflight; a changed target MUST prevent broadcast while preserving the saved unresolved attempt.

Accepted/rejected/unknown delivery MUST NOT mark a trade settled, ACK ordinary outbox, release inventory, erase public knowledge or clear quarantine. This facade supplies none of those permissions. No source-chain read is required after public knowledge has been verified.

## Acceptance boundary

Reader tests MUST cover both assets, both Initiator parties, mempool/confirmed source, foreign ownership, cancellation/time rollback/expiry, malformed or conflicting notice/READY, fixed-role format, positive target/fee/RBF policy, handle escape and before-upload failure. Browser execution MUST verify actual WASM interoperability and callback/signer confidentiality. These synthetic checks MUST NOT substitute for encrypted journal/checkpoint lineage or actual Core second-leg reorg/cold recovery.
