# Local wallet recovery flat bundle v3

Status: experimental local codec contract; local codec gate passed. This format has no order/relay/swap wire meaning. It does not authorize installation, recovery activation, signing, disclosure, broadcasting, inventory release or receipt publication. Owned consumer integration is separately defined in [integration v3](recovery-flat-bundle-integration-v3.md); its local gate and full Phase 8 remain subject to their own evidence.

Normative keywords MUST, MUST NOT, SHOULD and MAY express requirements for this version. All hashes below are lowercase hex SHA256 of the exact UTF-8 bytes. JCS means the repository canonical JSON profile, including its strict Unicode and depth limits. Files MUST already be canonical: a reader MUST reject a parse whose reserialization differs from the input. Numeric protocol amounts remain subject to their original formats; this container does not reinterpret them.

## Scope and keys

A bundle contains one original archive/wallet and fixed Bitcoin Core/Bitcoin Purity profile digests. Cross-archive aggregation and key rotation are outside v3. All IDs/profile digests MUST be 64 lowercase hex characters. Possession of a backup key and a correctly authenticated container does not prove wallet ownership, chain state or source latestness.

The input backup key K0 is exactly 32 bytes. New frame keys MUST use HKDF-SHA256 with K0 as IKM, 32 zero bytes as salt and these exact UTF-8 info strings:

- manifest: `Purity/WalletRecoveryBundle/v3/manifest`
- record: `Purity/WalletRecoveryBundle/v3/record`

Each output is a 32-byte AES-256-GCM key. Old workspace/lineage carriers MUST be decrypted only under their original AES-256-GCM K0 and original AAD. New frames MUST NOT use K0 directly. No salt, info or purpose is inferred from the transport or UI.

AES-GCM IVs MUST be 12 fresh CSPRNG bytes; the authentication tag MUST be 128 bits. New encryption MUST reject an IV already retained for the same purpose, resampling at most four times before failing. Reusing an immutable, byte-identical frame does not perform a new encryption. Readers MUST reject repeated purpose/IV pairs, even with different frame hashes. This checks retained history; it does not establish global uniqueness across unrelated exports with the same key. No old IV is used to re-encrypt changed plaintext.

Frame AAD is UTF-8 JCS of `["Purity/WalletRecoveryBundleFrame/v3", purpose]`, where purpose is exactly `manifest` or `record`. There are no optional AAD fields.

## File and frames

Every object below MUST have exactly the listed fields. Unknown fields/types/versions MUST fail closed.

```text
Packet = {
  format: "purity-wallet-recovery-bundle-v3",
  root_frame_id: hash,
  frames: [{id: hash, value: CipherFrame | LegacyFrame}]
}
CipherFrame = {
  format: "purity-wallet-recovery-frame-v3",
  purpose: "manifest" | "record",
  iv: hex24,
  ciphertext: even lowercase hex including the GCM tag
}
LegacyFrame = {
  format: "purity-wallet-recovery-legacy-frame-v3",
  kind: "workspace" | "lineage",
  file_id: hash,
  packet: exact original canonical encrypted file string
}
```

`frames` MUST be strictly sorted by `id`, without duplicates. Each frame ID MUST equal SHA256(JCS(value)). `root_frame_id` MUST name a manifest frame. The actual file ID is SHA256(JCS(Packet)); it is not a manifest field. A manifest MUST NOT contain its own frame ID or current file ID as a self commitment.

A LegacyFrame MUST preserve the original packet byte for byte, verify its file ID, canonical encoding, original envelope, profile/owner labels, GCM tag and original body schema. Supported carriers are workspace v1 and lineage v1/v2. Their original byte limits and AAD remain unchanged. Authenticating the outer legacy container DOES NOT authenticate the embedded original wallet archive, full ancestry, SDK history, known secrets or ownership. Those require the existing Native consumers. The pure codec does not recursively replace these checks.

Already nested legacy carriers remain a one-time storage cost in this first codec. It does not claim to deduplicate internal files inside an old encrypted carrier. Independent exact legacy files MAY appear as separate frames. Identical LegacyFrame values deduplicate by their frame ID. New v3 packets MUST NOT be embedded as a LegacyFrame.

## Encrypted plaintext

```text
Record = {
  format: "purity-wallet-recovery-bundle-record-v3",
  key: string,
  value: JSON
}
Ref = {key: string, ref: frame_id | null}
Manifest = {
  format: "purity-wallet-recovery-bundle-manifest-v3",
  source_workspace_id, archive_id, wallet_id,
  bitcoin_profile, purity_profile,
  source_workspaces: [Ref],
  legacy_backups: [Ref],
  migration_rows: [Ref],
  recovery_rows: [Ref],
  sdk_rows: [Ref],
  prior_bundles: [{file_id, root_frame_id}],
  frame_ids: [frame_id]
}
```

All five row tables MUST be strictly sorted by key with no duplicates within a table. Keys MUST be nonempty and at most 1024 UTF-8 bytes. Tables MUST use these scopes:

- source_workspaces: exact workspace file ID; one MUST equal source_workspace_id; nonnull workspace LegacyFrame with the matching file ID.
- legacy_backups: `lineage/<file_id>`; nonnull lineage LegacyFrame with the matching file ID.
- migration_rows: `order-migration/` or `session-migration/` prefix. Full intent routing/semantics require the existing migration validators.
- recovery_rows: `<archive_id>/...` or a key whose second slash-separated segment equals archive_id, as in the original workspace contract.
- sdk_rows: a 64-hex namespace or `wallet-order:<wallet_id>/...`; namespace ownership/represented membership MUST still be checked by the Native/application consumers.

Nonlegacy references MUST name record frames whose decrypted key equals the reference key. A null reference denotes an explicitly missing current record, not permission to fall back to a previous snapshot. All nonnull generic records MUST be outer-encrypted, including unknown data and SDK-looking ciphertext. A format label alone MUST NOT exempt a value from encryption.

`prior_bundles` MUST be strictly sorted by file_id, unique and contain at most 128 descriptors. It contains the transitive closure of retained v3 ancestors. It does not contain raw packet strings. All manifests MUST agree on archive_id, wallet_id and profiles; their source workspace IDs MAY differ if represented in their own source tables.

`frame_ids` MUST be the strictly sorted, exact set of every reachable frame except the manifest itself. Reachability includes the current tables and all frames reachable from prior manifests. No missing, orphaned, extra, cyclic or multiply interpreted frame is accepted. Every ancestor manifest MUST have fewer retained frames than its descendant. Every ancestor descriptor MUST be present in its descendants' prior_bundles. Every ancestor row key MUST remain represented in each descendant; immutable workspace/legacy rows MUST retain their exact values. Omitted dynamic rows become explicit null in a new snapshot. This structural retention rule does not replace semantic/counter/secret retention checks.

To reconstruct a prior file, serialize the original root_frame_id and exactly its authenticated frame inventory plus that original root frame with the Packet serialization rule. Its actual SHA256 MUST equal the prior file_id. A reader MUST validate every prior reconstruction before returning a handle. Reconstructing historical bytes MUST NOT call encryption.

## Resource limits

These limits are separate from, and do not raise, the old workspace/lineage 64 MiB plaintext limit:

| Resource | Limit |
| --- | ---: |
| Encoded UTF-8 v3 file | 268435456 bytes (256 MiB) |
| One decrypted generic record | 67108864 bytes (64 MiB) |
| One decrypted manifest | 8388608 bytes (8 MiB) |
| Sum of decrypted new-frame plaintext in a bundle | 134217728 bytes (128 MiB) |
| File frames including root | 65536 |
| All five table rows combined, per manifest | 65536 |
| Ancestor descriptors (current root excluded) | 128 |
| Each old packet/plaintext | Its original format limits |

Readers MUST verify frame lengths before decrypting and MUST account for every decrypted new frame, including historical frames. Writers MUST apply the same limits and validate the completed packet before returning it. There is no eviction or truncation fallback when a limit is exceeded. Old recursive expansion remains subject to the old Native reader's limits during later integration.

This is an in-memory browser codec. Encoded limits are not promises about peak memory or mobile support. Memory profiling, streaming/historical legacy-path deduplication and longer history are still open work; unlimited history is not supported.

## Local API and safety boundary

`RecoveryBundle.create(snapshot, backupBytes, {priors?, check?})` captures a clone of the input, key bytes, prior list and check callback before asynchronous work. It merges retained immutable frames, replaces only explicitly supplied dynamic row values, encrypts changed records, writes a new manifest and validates the entire result with the reader. Current dynamic records omitted from supplied rows become null. Conflicting immutable rows MUST fail.

`RecoveryBundle.open(packet, backupBytes, pins, {check?})` captures key/pins/callbacks, authenticates the bounded complete graph and checks cancellation after the final file digest. Failure MUST NOT return a partial handle. Temporary key/plaintext byte copies MUST be cleared in finally blocks; JS object/string lifetime remains managed by the runtime.

A live handle provides exact `exportEncrypted()`, decrypted local `readSnapshot(file_id?)`, local `getFileInventory(file_id?)`, exact `readLegacyFile(file_id)`, asynchronous `reconstructPrior(file_id)`, `getSummary()` and `close()`. Snapshot/inventory may select only the current file or an authenticated retained v3 ancestor. Inventory returns source/owner/profile labels, exact root/frame IDs and prior descriptors; these are decrypted local metadata, not extra public packet fields. A nonextractable `RecoveryBundleKey` capability may replace raw bytes as defined by the integration contract. Callers MUST treat readSnapshot as sensitive local material. Closing invalidates future operations. An immutable data handle retains no encryption keys after validation and performs no database, lock, chain, network, signer or inventory action.

Summary `container_authenticated:true` means this container contract only. `native_history_validated`, `records_validated`, `runtime_restored`, `source_latestness_verified` and all seven existing authority flags MUST remain false. No hash, summary or decrypted record supplied by this API substitutes for original Native ownership/history checks, held-writer/source fences, independent approvals, strict migration intents, absent-only installation or cold reconciliation.

Frame count, size, immutable frame reuse and raw legacy envelope labels remain observable. Current manifest fields/keys/values are encrypted. The format does not claim complete metadata privacy.

## Verification and rollout

The public test-only vector is `test-vectors/local-wallet/recovery-flat-bundle-v3.json`. It was constructed with Node crypto and the independent canonicalize package, with known test keys and fixed IVs. These MUST NOT be used for actual backups. Node and Chrome MUST read identical file bytes, validate the expected file ID and reconstruct old generations exactly.

Consumer rollout MUST separately integrate Native logical-source traversal, quarantine persistence, full-source capture/rechecks, legacy compatibility, UI detection/download and fresh-device funded recovery. Pure codec success or an exact old-file round trip does not close the original export capacity defect or Phase 8.
