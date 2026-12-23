# Existing wallet projection / SDK group recovery v1

Status: projected-source SDK group primitive passed its finite local gate. Not complete workspace recovery, source ownership verification, external latestness or Phase8–9 approval. Regtest only.

## Source branch and validation

`BrowserMakerOrderJournal.importWalletProjectionGroup(wallet,parent,order,key,original_projection,current_projection,sources,verifier,options)` and `openWalletProjectionGroup` use the same source-entry/options and isolated-return contracts as [ledger group recovery](recovery-ledger-group-v1.md). The projected branch MUST NOT convert an existing projection into an unprojected ledger basis or discard transport. Missing/null/opaque originals/currents, wrong routes/keys, lower revisions or different ciphertext at the same revision MUST fail. Current source revision MUST allow one further revision within the existing counter limit.

Both projection records MUST authenticate with original wallet-order AAD `["Purity/BrowserWalletOrderProjection/v1",wallet,parent,order,revision]`, exact record schema and nonextractable AES-256-GCM key. Internal fixed decoding MUST reuse the existing Native ledger and negotiation-storage validators, including every private transport attempt and delivery relationship. No fake database, generic plaintext callback, private SDK snapshot or key output is permitted. Existing quotas remain; complete source-record JSON and all original/current SDK/initial input data MUST fit the shared 64 MiB input budget.

Original ledger and transport MUST remain an identical retained prefix in current storage under the existing retention rule; a prepared attempt with null delivery may gain its final result, but completed attempts MUST NOT be rewritten. Every original SDK MUST match the ORIGINAL projection, and every current SDK the CURRENT projection; the implementation MUST NOT require a new resolution/control to have existed in the original SDK. The opt-in `inspectSealedRecoveryOrderPair(...,{retain_history:true})` MUST also authenticate and retain original→current SDK history/counters/known secrets using the same strict predicate as the ledger-source bridge, and report history_retained=true. Its default readonly report shape stays compatible.

The current plaintext ledger digest keeps the existing plain SHA256 canonical-array algorithm `["Purity/WalletRecoveryLedger/v1",wallet,parent,order,ledger_json]`. Digest and projection decoding MUST remain fixed internal routines; callers receive no arbitrary plaintext consumers.

## Projected group basis and registration

Sources are uniquely identified and sorted exactly as in ledger-group recovery. Original/current projection digests are tagged SHA256 with tag `Purity/WalletProjectionRecoverySource/v1` over canonical JSON of the exact sealed projection records. Tagged construction is `SHA256(SHA256(tag)||SHA256(tag)||UTF8(JCS(value)))`.

The group basis is canonical JSON `{format:"purity-wallet-projection-group-basis-v1",workspace_id,wallet_id,parent_session_id,order_id,ledger_digest,original_order_revision,original_projection_digest,source_projection_digest,source_order_revision,sources}`. Each source metadata entry uses the same exact fields as ledger-group recovery. Group digest uses tag `Purity/WalletProjectionRecoveryGroup/v1`.

Each member scope uses tag `Purity/WalletProjectionRecoveryGroupScope/v1` and payload `[wallet,parent,order,namespace]`. Context is canonical JSON with exact fields format=`purity-wallet-projection-group-recovery-v1`, workspace_id, wallet_id, parent_session_id, order_id, namespace, ledger_digest, group_digest, group_size (decimal string), original_checkpoint, source_checkpoint, original_order_revision, original_projection_digest, source_projection_digest, source_order_revision, target_order_revision and projection_transport_preserved=true.

Target order revision MUST be the actual CURRENT projection revision + 1, not zero or an invented old revision. Target document and all current transport attempts/deliveries MUST be preserved exactly. Original wallet sidecars outside the SDK projection remain separate mandatory workspace records. Existing unprojected group tags, basis bytes, null/zero revision semantics and default return shape MUST remain unchanged.

## Atomicity, consent and cold open

Reuse the existing branded staging scope and one strict absent-only transaction for the projection plus every prepared SDK. Original SDK registrations, funds/exposure/knowledge/outbox are retained and each SDK counter incremented under the existing import rules. No target may be installed before the single explicit consent operation `IMPORT_WALLET_PROJECTION_GROUP`. Consent binds the complete public source metadata, current ledger/group digests, both projection digests, original/current/target order revisions, unrepresented trade IDs, fresh nonce, UTC budget and seven false permissions. Source/time/signal capture, deterministic locking and complete-group failure/uncertain-completion behavior are unchanged.

Cold open MUST recompute the same projected basis and match every member's latest exact group registration/source checkpoint with strict SDK retention. Every target MUST be present and isolated. Target projection revision MUST be at least source current revision + 1. At that exact import revision, its whole document/transport storage MUST equal the current source storage. Higher valid revisions must retain the complete source ledger/transport prefix. Current projection/SDK inventory checkpoints MUST correspond. Both readonly whole-group observations must compare equal; no repair, epoch acquisition, approval, signing, chain I/O or broadcast is allowed.

Return extends isolated group metadata with order_source=`sdk-projection`, original_order_revision, source_order_revision, original_projection_digest, source_projection_digest and order_revision (the actual stored revision on cold open). Native ledger outbox remains transport-unauthorized; complete workspace_migrated/source_latestness and seven permission flags remain false.

## Remaining consumer requirements

The workspace consumer MUST select the correct original/current source branch, authenticate original wallet ownership and all sessions/records, preserve unknown/pending obligations and all SDK/projection source ciphertext across future backups, and enforce durable intent/cold reconciliation and legacy-source fallback prevention. This primitive is not a complete backup/install/UI workflow. Actual Core/TLS/browser market matrices and Phase8–9 whole gates remain mandatory.
