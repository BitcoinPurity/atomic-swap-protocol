# Locally restore wallet root and read-only handle v1

Status: Phase 8 pre-component. Not a complete wallet installor or funds restoration authorization. REQ-006 / REQ-009 / TASK-010.

## Coding and Commitments

Restore root MUST with `purity-local-wallet-recovered-v1`, the exact field is `format,id,bitcoin_profile,purity_profile,iv,ciphertext`. Id/profile as lowercase 32 - Byte hex, two profile. MUST Different. IV It's random 12-byte hex. AES-256-GCM Key MUST is not exported CryptoKey with permission to encrypt/decrypt.

AAD MUST is UTF-8 (JSON.stringify(["Purity/RecoveredWallet/v1 ", id, bitcoin_profile, purity_profile]]). Express MUST is JCS object `{format:"purity-local-wallet-recovered-body-v1",root,metadata}`. MUST Reject unknown fields or non-standard bytes. Express ceilings 65536 bytes. Root MUST accurately retain the original `purity-local-wallet-v1` envelope, its original AAD, secret and session. root_hash MUST NOT Rewrite. Codec does not verify original root's seed or SDK.

Metadata exact field is source_kind  (archive/workspace/lineage),  source_id,  archive_id,  installation_id and session_manifest,  recovery_manifest,  sdk_manifest. Four ID both lowercase 32 -byte hex. Each detail is precise as `{count,digest}`, count is the lowercase of the decimal string 0... 65536, digest is SHA256 hex. They are source statements, MUST NOT interpreted as SDK certification of completion of verification or installation.

session_manifest.digest = SHA256 (UTF-8 (JCS (rows)), rows are strictly incremented `{key,value}` arrays by key. MUST Keep accurate values and unknown ancillary records, rejecting repetition keys. I have a route of 1 equal to wallet_id or 2 equals wallet_id. Encoding cap 32 MiB. Unknown subsidiary records only make bytes commitments and do not claim semantic approval.

## Wallet Read Borders

`BrowserLocalWallet.open` MUST Refusal to restore root, `list` MUST notation `recovery_only:true`. `openRecovered` MUST returns independent Branded `BrowserRecoveredWallet`, unable to return normal wallet instance.

MUST Capture unlock, program and authentication functions, authenticate the original root's Native public derivative and all basic sessions. Before and after each operation MUST re-check the current rooting accuracy object and all of its own session_rows. Close or add or delete MUST Reject result. Different IndexedDB Library checks do not constitute atomic snapshots or confirm the state of the art of external copies.

The only way to do it is by `getPublic`,  `listSessions`,  `getSession`,  `getBinding`,  `getSwapJournalInfo`,  `getRecoveryInfo`,  `exportEncrypted` and `close`. Read-only and Reflect.apply MUST capture at module initialization, not return internal instance at late or normal getter. Normal ted write path for internal restoration instance MUST denied execution. Normal root export MUST rejected, only precise packaging root can be exported from the outer layer.

`getRecoveryInfo` Declarations only metadata_authenticated, session_manifest_verified. Source_file_revalidated,  sdk_state_revalidated,  installation_verified,  records_validated,  source_latestness_verified MUST to false. Funds, signatures, broadcasts, secret exposures, release of inventory, receipts and restoration of activation rights MUST All false. `exportEncrypted` is the export of packaging roots, MUST NOT means complete backup.

## Subsequent complete installation obligation

Installer still has to authenticate the full source, cold-group check the migration SDK/order history, accurately retain all session/recovery attachments and encrypt intent, absent-only / accurate reuse, source and target CAS, visible retry/cold/reconcile processing cross-cub failed. Root Final Release. No cover or automatic release of the original wallet. Current API processes are not realized and funding authority is not granted. Full recovery UI, full recording of new backup and protection running still pending.
