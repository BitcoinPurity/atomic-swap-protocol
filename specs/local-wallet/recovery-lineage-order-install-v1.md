# Owned lineage next-generation order installation v1

Status: local isolated-install regression gate passed. Isolated order/SDK migration only; not whole-wallet installation, protective-runtime activation or Phase8–9 approval.

## Owned source and unchanged formats

`BrowserWalletRecoveryLineage.migrateOrderGroup(source_workspace_id,parent,order,options)` MUST first run the owned source/intent/target analysis in [offline inspection](recovery-group-inspection-v1.md). Snapshots, keys, ledger or registrations MUST NOT be supplied by the caller. All original identity/profile/AAD commitments remain unchanged.

The target order preserved in the authenticated lineage is already a real projection, including when the original workspace used wallet-ledger reconstruction. The next import MUST use that actual sealed projection as both original/current projection, and the exact authenticated target SDKs as both original/current SDK sources. It MUST retain the complete ledger, transport, funding/exposure/secret knowledge, candidate/attempt/delivery, outbox and registration history. It MUST NOT synthesize an empty projection or reset to the original archive's older SDK.

The source `workspace_id` for this new migration is the exact lineage file ID. Existing v1 group basis, scope/context and registration-history rules apply unchanged; the original workspace ID still identifies the earlier source inside that file. Existing registration entries remain preserved and the new entry binds the new source checkpoints and lineage file. The real source projection revision increases by one.

## Shared durable migration engine

Original workspace and new lineage entry points MUST use the same migration engine, strict intent storage, attempt-chain validation and SDK atomic group import/cold-open rules. Lineage APIs are `migrateOrderGroup`, `retryOrderGroup`, `openMigratedOrderGroup`, and `reconcileOrderGroup`, with `(source_workspace_id,parent,order,options)`. Options capture original signal, clock and approval callback before awaiting.

The existing intent slot is `order-migration/<lineage_id>/<parent>/<order>`, using the unchanged v1 sealed migration document/AAD and operation names. The approval request's `workspace_id` binds the entire authenticated lineage file. The original archive ID and wallet/session identities remain intact. No separate mutable source index is introduced.

After explicit independent approval, the engine MUST strictly persist the complete prepared intent before any target SDK/order write. The existing absent-only SDK transaction MUST install the complete new projection and all members together. It MUST reject existing targets and never clear or overwrite a source/target store to make restoration succeed. Completion is a separate strict write after cold Native validation. This is not an atomic transaction spanning both databases.

Refusal or failure before prepared commit installs nothing. Failure during SDK staging/commit MUST leave either the entire SDK group absent or the entire durable group preserved. A completion-write failure leaves prepared intent and the complete isolated group for explicit inspection. No failure is permission to discard an intent, secret, reservation or source file.

`retryOrderGroup` requires a prepared last attempt and every SDK/order target absent under the existing lock. It MUST ask separately, append a unique nonce with the exact predecessor/source history, and retain all previous prepared attempts. It MUST NOT automatically retry or overwrite a present partial/complete target.

`openMigratedOrderGroup` is cold/read-only: authenticate source, intent, complete target and completion lower bounds without SDK epoch increments or intent updates. `reconcileOrderGroup` requires a prepared complete group, a separate approval bound to exact current order/checkpoints, and a second cold open after approval. Any changed checkpoint/revision MUST reject instead of completing a different group. Reconciliation writes only the completion record; it MUST NOT re-sign, re-install or increment SDK epochs.

All operations retain the existing UTC/monotonic 30-second budget, cancellation, bounded Native/source inputs and strict durability. Immutable source records are re-read before/after approval and commit. Closing a source MUST abort queued/active calls and close every delivered order/SDK handle, including cold/reconciliation handles. The low-level handles remain owner-key capabilities; this API does not revoke other holders of the user's keys or older software.

## Local cross-copy source isolation

Different encrypted workspace/backup files can represent the same maker order. An absent local SDK MUST NOT let an older copy silently replace a newer generation. The existing order-migration keys are therefore also source fences; no second marker store or TTL is allowed.

For a source workspace v1, any matching same-parent/order migration key other than its own exact intent slot MUST block migration/retry/cold/reconciliation. Its v1 file does not contain authenticated ancestor workspace intents. A new complete lineage is required to preserve and analyze such history.

For a lineage source, the only permitted other same-order keys are the exact ancestor intent rows already preserved inside its immutable file. They MUST all remain present with complete values exactly equal to the preserved rows. An unknown key, missing ancestor, changed/corrupt/null/future value relative to that file, lookup failure, quota exhaustion or cancellation MUST reject. The current source's own slot is separately authenticated and protected by the existing intent CAS. An ancestor that was already null/opaque in the file remains a barrier, not a permission; the owned source analysis still requires its actual selected source intent to validate.

Checks MUST use a readonly bounded order-migration prefix cursor, at most 65536 scanned keys, original parent/order matching and complete value comparison. They MUST run after owned source collection, at the existing before/after approval and prepared/completion/SDK return refresh boundaries. Same-parent different-order and unrelated-family keys remain independent. Failed checks MUST preserve the changed data and never pretend it is absent.

Pure archived/lineage file reviews remain available and describe the preserved file rather than global latestness. These fences govern updated high-level APIs and retained local records; they do not prove external latestness, recover deleted unbacked knowledge, revoke keys, or prevent deliberate low-level SDK/key use.

## Results and remaining gates

The migration report is `purity-wallet-lineage-order-migration-review-v1`, including new lineage workspace route, original source workspace reference/status, exact sealed-source digest, attempt history, current order/checkpoints and unrepresented trades. `workspace_migrated`, `records_validated`, `runtime_restored`, `source_latestness_verified` and all funds/signing/broadcast/secret/inventory/receipt/reactivation permissions MUST remain false. Local completion describes this isolated data group only; prior prepared source intents remain preserved and are not automatically completed.

`exportEncrypted` still returns the exact immutable source file; it does not silently include post-import intents or new targets. Current full-source export must preserve the new intent, new target and source lineage file. Subsequent generation export and selected-order analysis are defined in [lineage generations](recovery-lineage-generations-v1.md). Whole-wallet/taker/sidecar installation, protected funds runtime, recovery UI, cross-archive/key rotation, long-term archival and full Core/TLS/browser-market/accessibility matrices remain mandatory before Phase8 completion.

## Test transport

The local Playwright static server may use HTTP/1.1 persistent connections with correct full lengths and a bounded larger listen queue. It remains loopback-only with the same static web root/port. This is test infrastructure, not a required trading backend or a protocol retry policy. Module-load failures MUST be reported separately from functional REDs; risk/Native/approval timeouts MUST NOT be relaxed to hide them.
