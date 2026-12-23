# Browser maker inventory resolution records

REQ-006 / TASK-009. Experimental regtest only. These pure Native interfaces prepare a local document; they do not persist inventory, activate recovery, broadcast or authorize receipts. The full four-terminal browser inventory gate remains open.

## Native request and preparation

`BrowserSettlementReview.inventory_resolution_request(ledger_json, binding_json, now_utc)` MUST require the live opaque review's validated historical paths and its current freshness policy. Its actor MUST be the original maker. The original ORDER, TAKE, ACCEPT and approved asset limits MUST equal an existing unresolved Accept entry in the validated ledger. The maker may be Initiator or Participant. Signed order expiry or cancellation MUST NOT erase an accepted trade's recovery obligations.

The binding object MUST contain exactly `order_revision`, `swap_revision`, `writer_epoch`, `state_digest`, `source_digest`, `nonce`. Counters MUST be canonical decimal strings in 1..1048575; hashes and nonce MUST be lowercase 32-byte hex. The future protected producer MUST derive revisions and digests from its actual journals and generate a fresh CSPRNG nonce. The pure Native interface validates structure but cannot attest that caller-supplied metadata corresponds to active browser writers.

The request returns `{body, context, record, funds_authorized:false, broadcast_authorized:false, secret_exposure_authorized:false, recovery_reactivated:false, inventory_release_authorized:false, receipt_authorized:false}`. `record.key_proof` is null until the maker's independent proof provider supplies its BIP340 identity signature and low-S DER ECDSA signatures for its own first/second chain branch keys, as defined by the recovery ownership proof contract. No private key, transaction bytes or secret is part of this request.

The body MUST contain exactly:

```
kind = "browser-maker-inventory-resolution-v1"
context_json = original strict signed swap Context, including its historical now_utc
order_id, trade_id, take_id, accept_event_id, agreement_id
ledger_digest
binding = the exact six fields above
resolution = "Settled" | "RefundConfirmed"
keys = Native-derived maker recovery key commitment
review = complete Native settlement summary with verified recorded history
issued_at_utc, expires_at_utc
```

`ledger_digest = digest("Purity/BrowserMakerLedgerState/v1", parsed_complete_predecessor_ledger)` and `context = digest("Purity/BrowserInventoryResolution/v1", body)`, using the shared JCS/tagged-hash digest rules. These are local domains, not new wire event types. The record MUST contain exactly `{format:"purity-browser-inventory-resolution-v1", context, body, key_proof}`. All three signatures MUST cover the same context digest. Record validity MUST end no later than both issued UTC + 30 seconds and the native review expiry.

`prepare_inventory_resolution(ledger_json, record_json, now_utc)` MUST use a currently valid opaque review whose complete signed context, chain evidence, policy, history digest and outcome equal the signed record. Its UTC evaluation fields and per-leg observed/checked/expiry timestamps may advance after a fresh opaque re-read at the same tips; the observed/checked/expiry fields MUST NOT move backward. Root native expiry may advance, but preparation MUST still enforce the original signed record deadline. No timestamp change may substitute different chain evidence or renew the original approval. The record's issue time MUST equal its saved review check time. Unknown fields, noncanonical metadata, foreign acceptance, invalid keys/signatures, rewritten evidence or a changed predecessor MUST fail closed.

Preparation MUST return only a new ledger document and duplicate indicator with all six permission flags false. Identical already-applied records MAY return the unchanged document idempotently while the current opaque review is still valid. Preparation MUST NOT call a signer, write browser storage or publish a message. The borrowed callback of `withSettlementReview` remains read-only: preparing an unsigned request is permitted, but signatures, approval and persistence MUST occur outside that callback and subsequent protected application MUST obtain a fresh complete source-bound review.

## Historical ledger replay

The existing `purity-browser-maker-ledger-v1` gains an append-only local entry:

```
{kind:"Resolution", record_json: complete signed local record, recorded_at_utc: canonical UTC seconds}
```

Replay MUST reconstruct each exact predecessor from the original ORDER and all previous Accept, Control and Resolution entries. It MUST verify the original acceptance, complete predecessor digest, record domain/body digest, maker identity and two branch signatures, outcome binding and recorded UTC within the record's historical validity. It MUST NOT reject a valid historical record merely because current UTC is later than expiry. Duplicate/conflicting resolution entries and rewritten totals MUST fail closed. Local records MUST NOT enter the protocol outbox or be relayed as public fills.

Settled reduces remaining and reserved by the original fill amount. RefundConfirmed releases reserved only. Cancellation leaves the order closed while obligations can still be resolved. A caller cannot resolve CancelConfirmed or UnreleasedAborted through these paired two-redeem/two-refund interfaces; those terminals require their own positive evidence paths. TTL, absence of transactions, peer ABORT and an expired order alone MUST NOT release inventory.

Historical replay authenticates an approved local maker record and accounting continuity. It does not reconstruct an opaque chain review from JSON, prove current chain state, defeat complete storage rollback or authorize another trade. The original live Native preparation verifies chain evidence; the saved maker signature is the historical local attestation. A remote signer MUST independently review the displayed request rather than blindly approve a supplied digest.

## Independent browser approval producer

`prepareBrowserInventoryApprovalSession(writer, order_reader, verifier, options)` MUST derive its signed Context and maker actor from the actual swap reader, and the complete predecessor from the actual maker reader. A cold, changed, closed or foreign maker owner MUST fail. The producer MUST derive the full swap-state digest and both revisions, retain the writer epoch, and generate a fresh CSPRNG nonce. Callers MUST NOT choose a subset of watch or archived recovery history. `BrowserSwapWatcher.withSettlementReview` MUST derive the complete source catalogue and verify both current chains and all recorded history before producing the unsigned request.

The producer MUST capture the backend references, clock, proof and approval callbacks and clone the policy before asynchronous work. One UTC and monotonic 30-second scope MUST encompass initial reads, source sampling, key proof, approval and every subsequent review. UTC rewind, cancellation, a changed writer epoch, revision, complete snapshot, order ownership or chain evidence MUST invalidate the session. The signed deadline MUST NOT exceed the original scope's UTC deadline, even when initial sampling consumes time. Restricting the Native-generated expiry MUST recompute the complete body digest and be accepted by fresh Native preparation before approval.

The ownership request MUST contain `{purpose:"local-inventory-resolution-ownership", body, context, keys, expires_at_utc}`. The complete public body MUST be recursively frozen and contain no secret, private key or transaction bytes. The proof provider MUST review that body and prove the three Native-derived keys over its exact context digest. An invalid proof MUST prevent the approval callback. The independent approval callback MUST receive `{operation:"APPROVE_INVENTORY_RESOLUTION", body, context, keys_verified:true}` and return a strict boolean. False returns no approval; any other type MUST fail. Proof and approval MUST run outside the borrowed Native review callback. Cancellation or scope timeout MUST settle a pending callback without awaiting its eventual response; a late proof or consent MUST NOT revive the session.

The complete catalogue's source digest includes sampling timestamps. Fresh reviews at unchanged state and tips MAY therefore produce a different time-scoped source digest. The producer MUST retain the originally signed source digest and MUST rederive the complete source from the identical full predecessor state, not accept a caller-selected replacement or skip the review. Native preparation MUST compare all chain, outcome, policy and history commitments under the monotonic timestamp rules above. Both full journal readers MUST be checked before and after every review and callback.

After strict approval, the producer MUST perform another complete current review and freeze the exact resulting ledger document. A retained session's `revalidate()` MUST repeat all current checks and return that same document. Its synchronous `check()` MUST enforce the signed record deadline as well as the original monotonic scope; a shorter Native risk expiry MUST NOT be relaxed to 30 seconds. A later Native preparation's Resolution timestamp MAY advance, but the producer MUST preserve the already chosen timestamp, independently validate its historical ledger and reject any other difference. `close()` MUST invalidate the retained session. Readers and later persistence MUST NOT interpret a returned session or readable evidence as a fenced journal writer.

The session returns the exact original reader snapshots, fixed `ledger_json`, evidence and scoped check/revalidate/close methods. `prepareBrowserInventoryApproval` is a read-only convenience that returns the evidence and immediately closes the session. Evidence has format `purity-browser-inventory-approval-v1`, the signed record, and all six action flags false. Neither API MUST write either journal, publish protocol messages, broadcast, reveal a secret, reactivate cold recovery, release inventory or authorize a receipt.

## Remaining protected writer requirement

Before real inventory release, the browser runtime MUST independently approve the complete displayed terminal assessment, revalidate the complete current source after approval, fence both writers, and durably coordinate order and swap journals with a recoverable exact predecessor protocol. The independent approval producer covers the approval and fresh-review parts only; it does not fence both databases. Cold recovery MUST remain quarantined; later reorgs MUST retain risk history and prevent reuse of old approvals. Neither pure preparation, read-only approved evidence nor fixture-installed encrypted records satisfy that gate. Optional dual-signed receipts remain a separate protocol step.

The [protected inventory commit](browser-inventory-commit.md) specifies current shared-storage atomic persistence for warm paired-terminal owners. It does not complete the four-terminal or cold/migration/reorg acceptance gate. Pure preparation and standalone read-only approval retain all six false flags.

The independent producer MAY prepare evidence from an explicitly cold source with strict boolean ownership flags; its output still grants no permissions. The dedicated recovered writer entry described in [protected persistence](browser-inventory-commit.md) supplies the actual cold owner scope, rechecks both sealed predecessors and does not activate trading. A source mode change during either callback MUST invalidate the approval.


A separate [pre-READY unreleased source path](browser-unreleased-inventory.md) defines UnreleasedAborted for the original held activity before any READY/funding candidate. It MUST NOT be substituted for these paired chain-spend reviews or a cold source gate. Post-READY unreleased and CancelConfirmed still require their own positive source paths.

The separate [cancellation inventory preparation and approval](browser-cancellation-inventory.md) defines CancelConfirmed opaque review and historical record validation. Its read-only producer does not yet implement the protected source/persistence lifecycle and MUST NOT grant inventory authority.
