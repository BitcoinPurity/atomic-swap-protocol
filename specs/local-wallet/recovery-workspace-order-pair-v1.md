# Recovery workspace order/swap pair review v1

Status: read-only semantic prerequisite, regtest only. This does not restore records, prove external latestness or grant migration/funds permissions. Recovery sidecars and full Phase 8–9 remain incomplete.

## Pure wallet projection inspection

`BrowserMakerOrderJournal.inspectWalletProjectionPair(wallet_id,parent_session_id,order_id,order_key,original_order,current_order,swap_snapshot,verifier,{clock?,check?}?)` MUST capture both records, snapshot, clock/check and verifier functions before asynchronous work. All route IDs MUST be lowercase 32-byte hex. `order_key` MUST be a non-extractable AES-256-GCM key with exactly encrypt/decrypt usages. This method MUST NOT open databases, acquire locks/writers, change revisions, sign or query a network.

Both records MUST satisfy the existing exact sealed order schema and size/revision bounds. AAD MUST be the original wallet route `["Purity/BrowserWalletOrderProjection/v1",wallet_id,parent_session_id,order_id,revision]`. Decrypted buffers MUST be wiped in finally paths. Fatal UTF-8 decoding, existing Native order-ledger validation and existing negotiation-storage validation MUST authenticate both histories. Clock values MUST be canonical UTC seconds in u64; time MUST NOT rewind between the original/current decodes. Check callbacks MUST be synchronous and return undefined; cancellation/source failures MUST propagate after cryptography and Native processing.

Current revision MUST NOT precede the original. Equal revisions MUST have identical canonical sealed records; a different IV/ciphertext at that revision MUST fail even if it decrypts to the same ledger. The result is `order_continuation:"unchanged"` only for identical records, otherwise `"extended"`.

The existing retained-prefix rule MUST preserve original order identity, maker, ORDER JSON and asset limits, every original ledger entry and transport attempt at the same index. Attempt immutable fields MUST remain equal. Null delivery MAY advance to an authenticated delivery, but an already recorded delivery MUST remain identical. Native validation MUST reject invalid signatures, amounts, inventory arithmetic or transport bindings independently of prefix checks.

The existing `marketPair` rule MUST match the supplied snapshot's original signed ORDER/TAKE/ACCEPT/limits to an Accept in the ledger and the local maker. A resolution for this trade MUST be unique and match the SDK inventory checkpoint, including its saved ledger prefix. No resolution permits no checkpoint; a checkpoint without its ledger resolution MUST fail. This pure projection API only verifies pairing to the caller-supplied snapshot; it MUST NOT claim that snapshot was authenticated as a sealed SDK record.

Output MUST contain only public route IDs/storage key, source/current revisions, continuation, entry/transport counts and validation facts. It MUST NOT return ledger JSON, negotiation messages, keys, seed, snapshot, raw transactions or signing material. Funds/signing/broadcast/exposure/inventory/receipt/reactivation permissions and external latestness MUST remain false.

## Sealed original/current SDK bridge

`BrowserSwapJournal.inspectSealedRecoveryOrderPair(namespace,swap_key,current_swap,initial,verifier,{wallet_id,parent_session_id,order_id,order_key,original_swap,original_order,current_order,clock?,check?})` MUST capture all supplied records/functions, copy the swap key and wipe that copy on completion/failure.

It MUST authenticate BOTH original and current SDK snapshots against the same owned initial context using existing SDK validators. It MUST first pair the original order with the authenticated original snapshot, and then verify the original/current order prefix and pair the current order with the authenticated current snapshot. Current pairing alone is insufficient: an original order without the relevant Accept MUST fail even if the current order adds it later. Authentic original/current SDK checkpoints MUST be returned so the caller can bind this result to the independently reviewed migration registration/continuity. The bridge itself does not verify migration registration; callers MUST also perform that check.

The bridge MUST NOT expose either decrypted snapshot or provide an arbitrary caller callback with plaintext. It delegates to the fixed projection verifier and returns public original/current SDK checkpoints, `source_pair_matches:true` and `sdk_history_authenticated:true` with the projection's public report and false permissions. It MUST NOT access SDK/order stores, writers or leases.

## Workspace session API

`BrowserWalletRecoveryWorkspace.reviewSessionPair(session_id,verifier,{signal?}?)` MUST run original owned-session/origin authentication and the existing SDK continuity review, including exact original registration/context/checkpoint and recovery-origin rules. Original SDK-only `reviewSessionSdk` MUST retain its prior result shape and `paired_order_validated:false` behavior.

The new API MUST determine the maker from the authenticated initial signed ORDER and the owned session identity, and require that this agrees with the authenticated maker-origin route. A maker MUST have both original and current non-null projection records at that exact route. It MUST invoke the sealed bridge and require BOTH returned SDK checkpoints to equal the continuity review's source/current checkpoints. Missing records MUST NOT fall back to original data or an unrelated projection.

A taker MUST report `paired_order_required:false`, `pair_status:"not-applicable"`, `paired_order:null`, `paired_order_validated:false`. It must not invent or require a taker maker-inventory projection. A successfully reviewed maker reports `paired_order_required:true`, `pair_status:"verified"`, `paired_order_validated:true` and the public paired report. These are record-validation facts, not permissions.

The complete stored workspace MUST match before/after the review under its existing workspace lock. Original signal/verifier functions MUST be captured, close must abort queued/active work, and closed/aborted calls MUST reject before acquiring a lock. No original recovery or active SDK/order/wallet records may be installed, and no epoch may be acquired. Reports MUST retain `records_validated:false`, `runtime_restored:false`, `source_latestness_verified:false`, `recovery_only:true` and false signing/funds/broadcast/exposure/inventory/receipt/reactivation permissions. Unknown/pending package rows remain preserved and unreviewed; counts are package-wide.

## Required follow-up

Known recovery-sidecar authentication, unknown/pending obligation accounting, explicit next-generation isolated paired import and cross-database uncertainty/reconciliation remain mandatory before restoration. Complete backup/recovery UI, actual Core/TLS/browser matrices and independent hardening/audit remain open. Pair review MUST NOT clear isolation, release inventory or authorize any trade action.

A legitimate older maker archive may predate creation of any SDK wallet-order projection while retaining an authenticated wallet ledger. This strict projected-pair API MUST reject such a source, not fabricate an original ciphertext or treat the maker as a taker. Full workspace restoration MUST additionally support explicit reconstruction from that authenticated wallet ledger and new isolated pairing/registration; it MUST NOT permanently restrict supported recovery to already projected archives. That reconstruction is not implemented by this API.

2026-10-19 Purely tied to identity: each snapshot.trade_id is exactly the same as two IDs in signed ACCEPT.payload that match the actual signature of ids. Original/current Ledger pairs belong to the same MUST trade/agreement. Multiple parts are individually reviewed. The original interface returns the shape, Native complete ledger/transport/inventory check, calls input capture and maintains all false privileges. The pure interface still does not certify wallet ownership or seal SDK, and the packaging layer is immutable initial binding maintained.
