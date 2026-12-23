# Subsequent recovery lineage generations v1

Status: selected-order local regression gate passed; experimental regtest implementation. No funds authority or Phase8–9 approval.

## Fresh export and unchanged original

`BrowserWalletRecoveryLineage.exportLineage({signal?}?)` MUST produce a new encrypted lineage snapshot through the same capture implementation as `BrowserWalletRecoveryWorkspace.exportLineage(verifier,options)`. `exportEncrypted` MUST continue to return the exact immutable imported file, without silently adding post-import data.

A fresh capture MUST retain every associated original workspace, prior lineage file, migration intent, recovery sidecar (including unknown/pending rows), current SDK and order projection. The envelope's `source_workspace_id` remains the original primary workspace ID; individual migration intents identify the exact source workspace or lineage file. Archive, wallet, profile identities and existing AAD/signature/registration domains MUST remain unchanged. Missing declared SDKs remain explicit null barriers. Source, intent, SDK and sidecar sets MUST be re-read after encryption and the owning root checked before returning; any change or cancellation MUST reject without deleting the changed data. Exports MUST NOT take a SDK writer, increment its epoch, sign or contact chain services.

Import still performs strict absent-only quarantine retention, never active SDK installation. Container authentication is not semantic validation of all records. Existing limits remain: 64MiB canonical plaintext, 65536 rows, 1024-byte keys, eight nested lineage containers. Exceeding a limit MUST fail visibly, not prune history. Repeated exact prior containers MAY be decoded once per operation, keyed by SHA256 of their exact canonical encrypted file; every reference's actual depth MUST still satisfy the limit. No cached decoded state survives the operation.

## Complete selected-order ancestry

Owned review and all migration/retry/cold/reconciliation entry points MUST apply the same ancestry analysis to the selected parent/order. Their source argument MAY identify an original workspace or a prior lineage file. The caller MUST NOT provide replacement keys, snapshots, histories or ledger.

1. Collect every preserved migration row with that exact parent/order suffix. Each key MUST be exactly `order-migration/<source_id>/<parent_session_id>/<order_id>`, with three lowercase 32-byte hex identifiers. Unknown/malformed/opaque matching rows remain barriers. At most 128 selected-order nodes are allowed.
2. Every source ID MUST identify exactly one authenticated original workspace or prior lineage file. Unresolved/orphan sources MUST reject.
3. A prior lineage source MUST contain nonempty same-order dependency rows. Every dependency MUST exist in the current file with the complete sealed value unchanged. Self references, missing or changed predecessors MUST reject.
4. There MUST be exactly one terminal source ID not referenced as a dependency. An explicitly selected source MUST equal it. An older valid group MUST NOT be selected when a newer preserved intent exists.
5. Recursively validate the selected prior file's own unique terminal. At the original workspace, authenticate the original wallet/session/origin and all maker children with the existing collector. At each lineage step, use the prior verified actual target SDKs/projection as the next original/current sources. Never synthesize an empty order projection.
6. Authenticate the current source's sealed migration intent using its unchanged route/AAD and complete attempt chain. Recompute all source/session/member metadata, ledger/group/projection digests, order revisions and unrepresented trades using the existing pure Native group inspector. Completed intents require target counters at least their completion lower bounds and unchanged origin digest. Prepared intents remain prepared.
7. The resulting ordered path MUST cover every current same-order node exactly once. Competing branches, hidden sibling intents, cycles, unresolved predecessors, stale targets or forgotten history/secrets MUST reject before approval or target writes.

The current operation's original UTC/monotonic 30-second budget and cancellation cover the entire recursive analysis. Temporary key copies MUST be cleared on all success/failure paths. Pure review reads only the immutable owning lineage root before/after analysis; mutable local intent rows are used separately by existing installation fences, never as semantic ancestry proof.

## Public facts and authority

The owned review adds `validated_migration_ids` (oldest to newest) and `lineage_depth`. These facts authenticate only the complete selected-order path preserved in this file. They do not prove global/cross-device latestness or unrelated wallet/sidecar validity. Summary `order_migration_routes` exposes syntactically parsed route candidates only; it MUST NOT be treated as a validated path or permission.

Existing report formats and wire/backup formats remain v1. All funds/signing/broadcast/secret/inventory/receipt/reactivation permissions and `records_validated`, `runtime_restored`, `source_latestness_verified` remain false. Actual installation continues through the original durable prepared → atomic SDK/order group → separate completed engine, its local source fences, explicit retry and independent reconciliation rules.

Whole-wallet/taker/sidecar installation, protected recovery runtime, full user interface and Core/TLS/market/accessibility matrices remain required Phase8 work. Cross-archive/key rotation and scalable long-term archival are not provided by this bounded nested format. Independent audit/release gates remain Phase9 requirements.
