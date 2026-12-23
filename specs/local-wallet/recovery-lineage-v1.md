# Portable post-migration recovery lineage v1

Status: local container/quarantine regression gate passed. Container preservation and local quarantine only; not complete workspace installation, restored trading, external latestness or Phase8–9 acceptance.

## Identities and encryption

`BrowserWalletRecoveryWorkspace.exportLineage(verifier,{signal?}?)` MUST preserve exact source workspace files, current associated order-migration intents, archive sidecars, current SDK/order ciphertext, and previous lineage backup files. It MUST NOT replace the original archive identity, old AAD, signatures or registrations. Each source workspace is still independently authenticated under its original identity. The method MUST capture verifier functions and signal before awaiting, never export private plaintext or keys, and never acquire an SDK writer or sign/query/broadcast.

Envelope exact keys: `{format:"purity-wallet-recovery-lineage-v1",source_workspace_id,archive_id,wallet_id,bitcoin_profile,purity_profile,iv,ciphertext}`. All IDs/profiles are lowercase 32-byte hex. AES-256-GCM uses the existing nonextractable backup key, fresh 12-byte IV and 128-bit tag. AAD is UTF-8 JSON `["Purity/WalletRecoveryLineage/v1",source_workspace_id,archive_id,wallet_id,bitcoin_profile,purity_profile]`. File identity is SHA256 of the exact canonical encrypted envelope, distinct from archive and source-workspace identities.

Canonical plaintext exact keys: `{format:"purity-wallet-recovery-lineage-body-v1",source_workspaces,prior_backups,migration_rows,recovery_rows,sdk_rows}`. Every list is ordered by strictly increasing key and consists of exact `{key,value}` rows. No truncation, pruning or reinterpretation of pending/unknown JSON values is allowed. Unsupported non-JSON values MUST reject backup creation rather than omit state.

`source_workspaces` retains every original workspace quarantine record belonging to the same original archive and wallet. All files MUST authenticate with the same profile pins, backup/unlock keys and Native root; their key MUST equal their exact file hash. Owned maker routes come from authenticated sessions. `migration_rows` includes intents prefixed with any captured source-workspace identity and orphan intents with an authenticated maker parent/order suffix. Presence remains an authority-reducing fence; an opaque body never authorizes installation or trading.

`prior_backups` retains existing same-archive lineage quarantine files. Prior source files MUST remain byte-for-byte present, and prior migration keys MUST remain present in the newest scope. Removed or conflicting provenance MUST reject, not silently produce an apparently complete replacement backup. Previous SDK/intent versions remain inside these prior encrypted files. Prior files are recursively authenticated; depth MUST be below 8. Exceeding depth or size requires an explicit later archival format, not dropping history.

`recovery_rows` retains every current archive-associated quarantine sidecar, including unknown/pending families. `sdk_rows` retains all namespaces declared by source workspace files and every wallet-order projection for the wallet. Missing declared namespaces MUST appear as null; this preserves missingness and MUST NOT authorize fallback to an older SDK. A missing current SDK may make later installation impossible; earlier source ciphertext is still retained.

## Bounded optimistic capture

Each readonly database scan MUST inspect at most 65536 rows. Selected data and canonical plaintext MUST be at most 64 MiB; each key at most 1024 UTF-8 bytes, all body lists together at most 65536 rows. The complete encrypted file is bounded accordingly. Ciphertext nesting can reach the limit well before the row quota; failure MUST be explicit.

Export MUST compare the complete selected workspace/container/intent scope, archive-sidecar scope and SDK scope before and after encryption, and re-read its original immutable source record. A new associated source, intent or sidecar, value change, deletion or missing-current change MUST reject without undoing the source change. This is optimistic observation across databases, not an atomic multi-database snapshot or an anti-rollback oracle. Signal cancellation and source close MUST invalidate queued and active calls; plain byte buffers MUST be cleared in finally paths.

## Atomic quarantine import

`BrowserWalletRecoveryLineage.import(settings,backupKey,unlockKey,packet,verifier,{signal?,expected_digest?}?)` MUST authenticate all canonical/encrypted files, root/profile identities, owned session routes, scopes/completeness and optional exact file digest before writes. It MUST atomically install original workspace records, prior backup records, and migration-intent fences alongside `{format:"purity-wallet-recovery-lineage-quarantine-v1",id,backup}` under `lineage/<id>` in the existing workspace quarantine store.

The one transaction MUST use strict durability. A dependency already present is accepted only if its complete value is identical. Any conflicting/unknown current value MUST reject without overwriting it. The new lineage root is absent-only; duplicate/concurrent import cannot overwrite. Cancellation or any request/synchronous enqueue/commit failure MUST abort the whole transaction where possible. An uncertain already durable group MUST remain for explicit inspection.

No SDK, active wallet, order journal or archive-sidecar database is written. Source containers and original local fences are the only restored local recovery metadata. Keeping fences is mandatory even though the SDK is not yet installed: old high-level archive APIs MUST remain blocked after import. Opaque/corrupt/expired intent values remain barriers, not permissions. Import is explicit and never expires or releases reservations.

`open`, `getSummary` and `exportEncrypted` reauthenticate the exact stored lineage root. They MUST NOT install missing dependencies, take writers, change SDK epochs, sign or contact networks. `exportEncrypted` returns the exact file, not a newly captured backup. Close invalidates keys and all queued/active calls.

## Required next gates

Summary facts are container/source-root/session authentication and counts only. `records_validated`, `runtime_restored`, `source_latestness_verified` and all funds/sign/broadcast/secret/inventory/receipt/reactivation permissions MUST remain false. Semantic intent-to-target continuity, Native order/SDK registration verification for every generation, whole wallet/taker/sidecar installation, protected-runtime authority, actual recovery UI, Core/TLS/market matrices and whole Phase8–9 acceptance remain mandatory. This preservation artifact MUST NOT be described as completed recovery.

Selected-order Native source/intent/target inspection is defined by [offline recovery group inspection](recovery-group-inspection-v1.md). It does not change the container-only meaning of the general summary or grant installation/runtime permissions.

Explicit isolated next-generation order installation is separately defined by [owned lineage installation](recovery-lineage-order-install-v1.md). Import/open/summary/export remain container/quarantine operations and do not install SDK records or activate trading.
