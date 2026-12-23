# Owned flat recovery bundle integration v3

Status: owned existing-session integration local gate passed; not whole-wallet, Phase8/9 or mainnet approval. This contract extends the [codec](recovery-flat-bundle-v3.md), [owned lineage migration](recovery-lineage-order-install-v1.md) and [taker bootstrap](recovery-taker-bootstrap-v1.md). Existing transaction/signing/chain rules do not change.

## Key lifetime and exact identity

`RecoveryBundleKey.import(raw32)` MUST derive the existing nonextractable manifest/record/legacy CryptoKeys from a captured copy, clear temporary raw bytes and return an opaque local capability. It MUST NOT expose raw keys or arbitrary signing. `close()` invalidates the capability. Codec open/create MAY accept this capability instead of raw32, but MUST recheck its lifetime after asynchronous work; closing it MUST prevent a new handle being returned. Already authenticated immutable data handles remain separate from the capability.

`readSnapshot(file_id?)` and `getFileInventory(file_id?)` MUST only select the current file or an authenticated retained v3 ancestor. The latter returns original owner/profile/source labels, root/frame IDs and prior descriptors for local integration; those are sensitive decrypted metadata, not public wire indices. Consumers MUST NOT invent a v2 packet, hash or AAD to reuse an old API. Every native continuation and migration scope uses the actual SHA256 of the original v3 file.

## Native logical source view

`BrowserWalletRecoveryLineage.import/open` MUST accept legacy v1/v2 or v3 through an explicit format branch. A legacy v1/v2 file MUST NOT embed v3 packets inside its old prior_backups list. Old size and eight-level container recursion limits stay unchanged. The v3 codec separately validates its bounded graph and every historical file reconstruction.

The consumer MUST authenticate every original workspace/archive using the original backup/unlock keys, exact old AAD, pinned chain profiles, original wallet derivation and session identity. The same source namespace, maker/taker route and required current-SDK membership validation MUST serve both formats. Legacy ancestors continue through the original reader; v3 ancestors are authenticated logical views from retained manifests, not repeated serialized packages.

Every parent MUST match wallet/archive/profiles, preserve exact original workspace records and retain all parent migration keys. Maker/taker analysis MUST still run original Native SDK/order/registration/counter/secret validation and original intent/source fences. Current null/missing SDK MUST NOT fall back to an embedded older SDK. Existing S intent stripping and added R registration checks stay mandatory. The logical selected-source path is bounded to 128 nodes; old physical container-depth checks remain independent.

The original durable migration engine MUST be reused: independent approval, strict prepared intent, absent-only SDK/order import, separately durable completion, explicit retry/reconciliation and cold no-epoch/no-activation rules. Reports MUST keep all existing funds/signing/broadcast/secret/inventory/receipt/reactivation flags false. Authenticating workspace ownership does not mean all sidecars or all sessions were installed.

## Local immutable storage

The existing `purity-wallet-recovery-workspaces-v1/workspaces` store is reused. No active wallet/SDK is installed by file import.

```text
lineage/<actual_file_id> -> {
 format: "purity-wallet-recovery-bundle-quarantine-v3",
 id, source_workspace_id, archive_id, wallet_id,
 bitcoin_profile, purity_profile, root_frame_id,
 frame_ids: sorted unique full inventory including root
}
bundle-frame/<frame_id> -> {
 format: "purity-wallet-recovery-bundle-stored-frame-v3",
 id: frame_id,
 value: exact CipherFrame | LegacyFrame
}
```

Root metadata MUST have exactly these fields, valid hashes, sorted nonempty bounded inventory and an included root. These local routing labels are untrusted until the exact reconstructed packet and encrypted manifest agree. They are not extra fields in the downloadable packet and do not create a public unencrypted manifest.

Import MUST atomically install original workspace/legacy records, all inherited root descriptors, unique frame rows, migration rows and the new root in one strict transaction. Existing equal immutable rows MAY be reused; any conflict, malformed storage row, quota failure or duplicate new root MUST abort the entire transaction and preserve preexisting data. Frame rows MUST NOT contain whole serialized v3 packages. Legacy ciphertext may still occur both in its old local record and an immutable carrier; this bounded initial duplication is not eliminated by this rollout.

Opening/reading a stored v3 root MUST re-read the exact descriptor and every declared frame in a readonly transaction, reconstruct canonical Packet bytes, enforce the encoded bound and verify the actual file hash before returning source bytes. Missing/changed frame content, descriptor change or cancellation MUST fail. Root and frame immutability checks are mandatory at the existing source-refresh boundaries. When no packet bytes are returned, taker migration and whole-wallet installation MAY compare the complete root and all frame values in a fresh readonly transaction to the exact values authenticated within that operation. Whole-wallet installation MUST still check the migration markers and target stores at its existing checkpoints. Each refresh MUST fail on missing or changed content, cancellation or operation expiry. The authenticated values MUST NOT be reused across operations.

## Complete new exports

Workspace and lineage handles MUST expose `exportBundle`; UI current-complete-backup download MUST use it. Original exportEncrypted MUST still return exact original bytes and ID. Legacy exportLineage stays legacy for legacy handles with no retained v3 roots; it MUST reject if an owned v3 ancestor would otherwise be omitted. For a v3 handle exportLineage MAY delegate to v3 export.

A new export MUST capture and authenticate every same-archive/wallet workspace, legacy file, flat root and referenced frame, all related migration/unknown recovery rows and current related SDKs. Missing represented SDKs become explicit null. Referenced flat frame rows and inherited root descriptors MUST match the authenticated file inventories exactly. The generic codec may preserve structurally valid unknown rows; it does not grant Native semantic permission.

Flat exports use the v3 encoded resource budget for immutable container/frame capture; old writers retain the old aggregate budget. Current recovery/SDK row capture keeps its existing per-capture limit. After encryption, the exporter MUST re-read the complete applicable containers/migrations, referenced frame rows, recovery rows and current SDK rows and compare exact canonical values, including additions/deletions. It MUST also refresh the original source root. Change, cancellation, close or failure MUST produce no complete download and MUST NOT mutate source/SDK state. It MUST NOT extend an existing approval/risk window.

All authenticated prior v3 handles contribute their exact immutable frames and manifest descriptors. A new export MUST NOT embed any prior full v3 file string. Growth follows newly unique record ciphertext and bounded indices; there is still an explicit history/resource ceiling and no truncation fallback.

## Browser and acceptance

The UI MUST recognize v3 explicitly, use its separate encoded limit, retain expected actual-file-ID checking, explicit source selection/review and independent migration/retry/reconcile approvals. Changing selection, keys, file, settings, closing or locking MUST cancel/revoke the original operation. Current-file download names and ID displays MUST bind actual bytes; original-file download remains exact. No main wallet activation is implied.

Acceptance MUST include normal maker/taker recovery and subsequent fresh-device generations, realistic funded data above the old aggregate limit, exact full protected state/known-secret preservation, null/rollback/source changes, conflict/atomic-failure/cold/cancel paths, UI downloads and legacy compatibility. Passing only the pure codec or one taker API case is insufficient. Complete wallet/protective runtime and full market/Core/TLS/browser matrices remain separate Phase8 gates; Phase9 requires its own completion evidence.
