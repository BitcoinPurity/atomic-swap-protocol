# Unmigrated owned taker lineage recovery v1

Status: local isolated recovery regression gate passed; complete Phase8-9 and nested backup capacity repair remain incomplete. This is an extension to the experimental local recovery interfaces; wire messages, signature domains and encrypted lineage versions do not change.

## Pure sealed history proof

`BrowserSwapJournal.inspectSealedRecoveryHistory(namespace,key,current,initial,verifier,{original_source,check?})` MUST authenticate both exact sealed SDK records with the original Native snapshot validation and owned immutable initial material. It MUST enforce nondecreasing epoch/revision; equal counters MUST imply the identical sealed record. Complete retained security history uses the same strict rules as the existing order-group inspectors: monotonic funding/exposure, known secret knowledge across mempool/confirmed representations, outbox and ACK, protected records/registrations/origin, watch outputs/spends/reorg/pause and historical sources MUST NOT be lost. The proof does not assert that a new migration registration exists.

Inputs, key and callbacks MUST be captured before asynchronous work. The copied key MUST be cleared. No database, writer, encryption write or network operation is permitted. Output contains public source/current checkpoints, validated source/current registration scope lists, history_retained:true and false authority/latestness flags; no snapshot, private material or secret is returned.

## Ordinary workspace progress

The owned workspace collector MUST apply the same pure retained-history proof to original/current SDKs. Ordinary valid progress without added registrations is permitted. When the registration list grows, the existing exact original archive R scope/context/source-checkpoint proof remains mandatory. Any already-present taker S scope requires its lineage graph and MUST reject through the standalone workspace path. No fallback may bypass an invalid added registration or drop earlier knowledge.

## Bootstrap selection

An owned taker lineage MAY take the bootstrap path only when the selected wallet/session has zero matching session migration rows. The source file ID is the authenticated envelope's declared source_workspace_id, not a lexicographic or inferred latest source. Existing rows, including malformed/null/unknown rows, MUST continue through the existing strict graph rules; errors MUST NOT fall back to bootstrap.

Every original workspace retained by the same archive MUST authenticate the owned wallet/session/origin and signed TAKE identity. All original/current SDK records MUST exist. The final SDK in the current lineage MUST retain the complete history of every workspace's original/current SDK and of the same namespace in every recursively included prior lineage. Every record MUST pass Native validation against the same owned immutable initial material. Missing, null, opaque, counter rollback, inconsistent equal-counter records or known-secret/history loss MUST fail. No record may silently fall back to an older snapshot.

The deterministic taker migration registration scope is the existing scope from recovery-taker-session-v1. If any source/current/prior record already contains that scope while no matching migration rows exist, bootstrap MUST fail: absence of an intent cannot erase a known earlier migration. Original archive registrations and ordinary valid SDK progress are permitted when all retained-history checks pass; they do not grant runtime authority.

The review MUST explicitly report bootstrap:true, status:unmigrated, intent_validated:false, validated_migration_ids:[], lineage_depth:0 and the validated original/prior file IDs. Its checkpoint binds the actual final SDK state. It MUST NOT claim a fabricated old migration intent or global latestness.

## Installation and subsequent generations

Installation MUST use the unchanged original taker migration engine: current lineage root binding, own-source fences, independent exact IMPORT_TAKER_SESSION approval, strict prepared intent, absent-only SDK import, Native registered isolated target validation and independent completion. Retry, cold inspection and reconciliation keep their existing independent gates and deadlines.

When that first installation is exported, its session intent is keyed by the prior lineage file ID. A graph node may therefore reference a prior lineage with zero same-session dependencies, but only the taker graph permits this root form. Recursion MUST fully validate that prior as the bootstrap case above. Nonempty dependencies retain exact predecessor and path coverage requirements; an unchanged old source MUST never become proof of an installed target. Maker graph rules are unchanged.

The existing static UI uses the resulting candidate and original API; no automatic selection, approval, wallet activation, signing, broadcasting, inventory release or secret exposure is added. Complete wallet/sidecar installation and protected runtime remain separate Phase8 work.
