# Encrypted recovery workspace v1

Status: container/export and read-only quarantine API; semantic restoration, next-generation migration, UI and full Phase 8–9 remain incomplete. Regtest only. Authentication MUST NOT be presented as completed recovery or externally proven latestness.

## Identity and encryption

`BrowserWalletRecoveryArchive.exportWorkspace({signal?}?)` MUST preserve the exact original v1 encrypted archive, every locally associated recovery-store row and the current associated SDK ciphertext records. It MUST use the original separately held backup key and a fresh 12-byte IV, AES-256-GCM with a 128-bit tag. The original unlock key authenticates the original root; neither key may be stored in or returned with the package.

The envelope is `{format:"purity-wallet-recovery-workspace-v1",archive_id,wallet_id,bitcoin_profile,purity_profile,iv,ciphertext}` with exact keys. IDs/profiles are lowercase 32-byte hex; IV is 12-byte lowercase hex. AAD is UTF-8 JSON of `["Purity/WalletRecoveryWorkspace/v1",archive_id,wallet_id,bitcoin_profile,purity_profile]`.

`archive_id` remains the SHA256 of the exact original v1 archive. Existing signatures, sidecar routes, AAD and SDK recovery registrations MUST keep this identity. A new `workspace_id` is SHA256 of the exact canonical encrypted workspace envelope and only identifies this file/quarantine record. It MUST NOT replace archive_id in historical domains.

Canonical plaintext is `{format:"purity-wallet-recovery-workspace-body-v1",base_archive,recovery_rows,sdk_rows}`. base_archive is the exact original canonical v1 encrypted file, including root, session rows and original SDK source records. The nested file MUST authenticate under the same backup/unlock keys and match all outer identity/profile commitments.

## Capture and bounds

Rows are exact `{key,value}` objects in strictly increasing lexical key order. Recovery rows include keys prefixed `archive_id/` or with archive_id as their second slash-separated component; the original root record itself is preserved by base_archive. All associated families, including unknown, orphan, incomplete, failed and ambiguous records, MUST be preserved without pruning or treating them as valid actions.

Current SDK rows include every key declared by the original archive and every `wallet-order:<wallet_id>/` row. Declared records missing locally MUST appear explicitly with null values; omission MUST reject. New unrelated namespaces or another wallet's projections MUST NOT be included. Original source rows remain preserved inside base_archive even when a current row is missing. Missing current data is not evidence of absent funds or permission to fall back automatically to an older generation.

Each database scan MUST be one readonly transaction, bounded at 65,536 scanned rows; selected rows MUST be bounded at 65,536 and 64 MiB. Canonical complete plaintext MUST be at most 64 MiB, including the nested original ciphertext; exceeding any limit MUST reject, never truncate. Unsupported non-JSON values, invalid Unicode/depth or malformed routes MUST reject. This new container may refuse a maximal-size original archive rather than silently omit updates.

SDK writers are independent. Export MUST capture recovery rows and current SDK rows, encrypt, capture both complete scopes again and compare all keys/values plus the complete original archive record. Additions, deletion and changes during those observations MUST reject without rolling back any source change. This is optimistic comparison across separate databases, not an atomic global snapshot or external anti-rollback/latestness guarantee. Export MUST NOT acquire an SDK writer, change epochs, sign, query networks, broadcast or grant permissions.

The original cancellation signal MUST be captured before awaiting; mutation of options cannot replace it. Close/abort MUST invalidate queued lock acquisition and active work. Failure MUST NOT be reported as a complete backup. Plain buffers MUST be cleared in finally paths; plaintext, keys, raw transactions and secrets MUST NOT be returned.

## Read-only quarantine

`BrowserWalletRecoveryWorkspace.import(settings,backupKey,unlockKey,workspace,verifier,{signal?,expected_digest?}?)` authenticates canonical envelope/body, domains, both keys, Native root, row scope/completeness and optional workspace digest. All initial settings/callback/signal/digest values MUST be captured before awaiting.

Import MUST add only `{format:"purity-wallet-recovery-workspace-quarantine-v1",id:workspace_id,workspace}` to `purity-wallet-recovery-workspaces-v1` / `workspaces`, in an absent-only strict transaction. Duplicate/concurrent import MUST NOT overwrite. Cancellation before commit MUST abort where possible; uncertain durable records MUST remain. It MUST NOT install original archive sidecars, active root/session/order/swap records or promote current SDK ciphertext.

`open(id,settings,backupKey,unlockKey,verifier,options?)` reauthenticates from stored exact ciphertext. `getSummary({signal?}?)` MUST compare the complete stored record before/after authentication, without writes or SDK leases. `exportEncrypted({signal?}?)` MUST return exactly the stored canonical encrypted workspace. Close MUST invalidate keys and queued/active calls; a closed summary call MUST reject before requesting a lock.

Summaries contain only identities/profiles, original public wallet metadata and row/missing-current counts, with workspace/base/root authentication facts. They MUST include `records_validated:false`, `runtime_restored:false`, `source_latestness_verified:false`, `recovery_only:true`, and false funds/signing/broadcast/secret-exposure/inventory/receipt/reactivation permissions. The class MUST expose no transaction or generic plaintext API.

## Required follow-up

A later restoration path MUST authenticate known sidecars and current SDK state against the original owned session, origin, historical registration/checkpoint and paired order history. It must preserve unknown and uncertain records, reject conflicts, and migrate an isolated next generation with atomic order/swap pairing where required. Preserved old archive identity and complete original/current ciphertext make this possible; opaque preservation alone does not implement it. Missing/foreign/unverifiable current records cannot be installed or silently replaced by old records. Explicit source/ownership/risk approvals remain necessary before protective actions. UI, full backup-to-recovery demonstrations, Core/TLS and full Phase 8–9 acceptance remain open.
