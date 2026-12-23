# Recovery workspace session SDK continuity review v1

Status: read-only prerequisite for full workspace restoration; regtest only. This contract does not validate recovery sidecars or paired-order ancestry and MUST NOT authorize migration or protective actions.

## Owned context

`BrowserWalletRecoveryWorkspace.reviewSessionSdk(session_id,verifier,{signal?}?)` MUST authenticate the exact stored encrypted workspace and nested original archive, root and profiles. It MUST reconstruct the original owned session and created negotiation origin through the existing Native validators. Session ID MUST be a lowercase 32-byte hex value. SDK key material MUST remain internal and be wiped after use.

The original and current SDK records MUST both exist at the authenticated original namespace. A null/missing current record MUST fail; the implementation MUST NOT use the original in its place. The original maker projection ciphertext, when present, contributes its exact digest to the existing migration context. This binds the registration to the original projection but does NOT validate the current projection.

## SDK inspection

`BrowserSwapJournal.inspectSealedRecoveryContinuation(namespace,key,current,initial,verifier,{original_source,registration:{scope,context},check?})` MUST capture original/current/initial/registration and verifier functions before asynchronous work. Both sealed SDK snapshots MUST pass existing decryption, structural and applicable Native history validation against the owned initial material. This API MUST NOT open or modify an SDK database, acquire a writer, increment epoch, sign or use a network.

The migration scope MUST be SHA256 of the canonical JSON array `["Purity/WalletRecoveryMigration/v1",wallet_id,session_id]`. The canonical context MUST exactly match the existing migration context: `{archive_id,wallet_id,session_id,namespace,paired_key,projection_digest}`. A present original projection uses its original SDK key and SHA256 of its canonical sealed record; both values are null when absent.

If original/current canonical sealed ciphertext records are identical, the result MUST explicitly say `continuation:"unchanged"`. This only authenticates the package's equal records; it is not evidence that no newer copy exists.

Otherwise, the result MAY say `continuation:"registered"` only after verifying the latest registration at that scope has exactly the expected context and original checkpoint (including state digest, original epoch/revision and namespace). Current epoch/revision MUST be strictly greater than the original. Existing monotonic READY/watch/funding/exposure flags MUST NOT regress. Every original outbox action MUST remain with the identical immutable body; acknowledgement MAY advance from false to true and MUST NOT regress. An existing original recovery origin MUST remain identical. When the original has no recovery origin, the current origin MUST exactly equal the original checkpoint epoch/revision/state digest in the recovery-origin schema; a correct registration does not excuse a different origin. Duplicate actions and malformed registration histories MUST fail existing snapshot validation.

The review authenticates the current SDK's internally validated history and its registration claim against the exact nested source. It does not prove every historical runtime field is an append-only extension, independent latestness, current chain inclusion, settlement, or that a backup holder cannot fabricate a different authenticated package. Paired-order prefix and sidecar review remain mandatory before any restoration.

## Public result and cancellation

The public workspace report includes workspace/archive/wallet/session/namespace/role identifiers, original/current checkpoints, `continuation`, funding/exposure/settled/source-isolation flags and authentication facts. It MUST NOT return seed, keys, preimage, raw transaction, private snapshot or signature requests. Counts of unreviewed recovery rows are package-wide, not a claim about this session's ownership.

It MUST retain `records_validated:false`, `runtime_restored:false`, `paired_order_validated:false`, `source_latestness_verified:false`, `recovery_only:true` and false signing/funds/broadcast/exposure/inventory/receipt/reactivation permissions. `sdk_history_authenticated:true` only covers applicable existing SDK validators, not the package's complete records.

Original signal/functions MUST be captured before awaits. Closed/aborted calls MUST reject before requesting a lock. Close MUST cancel queued/active work. The exact stored workspace record MUST be compared before and after review; a changed source MUST fail without undoing the source change. No active wallet, original recovery store or SDK store is installed or opened by the workspace review.

## Remaining restoration gate

Known sidecar authentication, unknown/pending obligation accounting, current paired-order ancestry, explicit isolated next-generation import, cross-database pending/reconciliation, complete UI and Core/TLS/browser matrices remain required. No report from this API is a migration permission or a reason to skip those gates.
