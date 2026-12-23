# Browser journal persistence

This is a local browser adapter format, not a wire version or full recovery authorization. The IndexedDB database remains `purity-swap-browser-v1`, version 1, store `journals`, keyed by the independently generated 32-byte lowercase-hex namespace. Keys MUST remain user-controlled and MUST NOT be stored in this database. Secure context, Web Locks, WebCrypto and strict IndexedDB durability are required.

New encrypted records MUST be exactly `{format:"purity-browser-journal-v2",epoch,revision,iv,ciphertext}`. Counters MUST be canonical decimal strings in 0..1048575, with positive epoch. AES-256-GCM MUST use a random 12-byte IV and 128-bit tag; IV and ciphertext are lowercase hex. AAD MUST be UTF-8 `JSON.stringify(["Purity/BrowserJournal/v2",namespace,epoch,revision])`. Complete snapshot plaintext MUST be encrypted atomically, at most 1 MiB and JSON depth 64. Existing snapshot/state/outbox validation remains mandatory.

## Protected local provenance

Ordinary create MUST reject `private_material.recovery_origin` and `emergency_refunds`, including empty or correctly shaped caller claims. Ordinary commits MUST NOT add, modify or remove either field. Existing ordinary private fields remain immutable. The [dedicated isolated refund staging API](browser-emergency-refund.md) is the only emergency append entrypoint. Persisted v2 emergency history MUST pass its independent validation with the trusted compiled verifier; without that verifier it MUST fail closed.

On first isolation, only the adapter MUST derive `recovery_origin` from the authenticated current record, before changing any snapshot field. The value is exactly `{format:"purity-browser-recovery-origin-v1",source_revision,source_epoch,state_digest}`. Source counters bind the pretransition sealed record; epoch MUST be positive, revision MAY be zero for an unfunded journal, and neither MAY exceed current counters. `state_digest = TaggedHash("Purity/LocalRecoveryState/v1", JCS(complete_pretransition_snapshot))`, using SHA256(tag) twice before canonical bytes. Browser snapshots exclude floating-point and unsafe numeric values. Digest is 32-byte lowercase hex and MUST NOT expose plaintext.

An isolation commit MUST validate the caller's ordinary transition before internal provenance insertion. A writer takeover MUST authenticate, derive provenance where absent, set recovery_only and CAS-save before invoking the caller. Source metadata MUST NOT be invented from failed authentication, a network claim or a caller tag. First provenance insertion and isolation increment revision once; subsequent observation/reopen MUST preserve original provenance. A v2 isolated record without valid provenance, or active record with provenance, MUST fail closed. No current browser API clears isolation.

This local record authenticates an adapter isolation boundary. It MUST NOT claim successful external backup import, an original lost source revision, rollback resistance, positive funding evidence, key ownership or funds permission. A zero source revision MUST NOT satisfy a future funded-recovery gate. Independent reactivation and emergency refund reviews MUST perform their own current chain, signer, time, fee and dedicated journal-authority checks. They MUST NOT infer permission from this digest alone.

## Legacy migration

Authentic v1 records use the exact former AAD `JSON.stringify(["Purity/BrowserJournal/v1",namespace,epoch,revision])`. The adapter MAY decrypt them only with that domain. Merely relabeling v1/v2 MUST fail authentication. A v1 snapshot containing either protected field MUST be rejected before any callback/write, even with authentic encryption. The original ciphertext MUST remain unchanged; the adapter MUST NOT delete such claims or silently sanitize them.

A clean authenticated v1 record MUST migrate under exclusive Web Lock and strict CAS to v2, increment epoch and revision, enter recovery_only and bind its actual preceding record as local provenance. It MUST preserve all original private material, secret/exposure flags, pauses and exact outbox payloads/ACK flags. Retained outbox is historical, not active dispatch authority. A legacy record already isolated still requires first provenance insertion and a revision increment. This migration is not `import_recovery` and MUST NOT use its historical restore exception.

## Commit boundary and limits

Crypto MUST complete before starting the IndexedDB write transaction. Complete old ciphertext and current writer/key scope MUST be checked inside the transaction, including after the write. Success MUST be returned only after transaction completion. Close, lost writer, stale revision, counter exhaustion, oversize plaintext, crypto failure or CAS/storage abort MUST NOT yield a successful commit or authorize a subsequent effect. No unawaited operation may survive callback scope as a valid writer.

Encryption cannot prevent a key holder/XSS from fabricating ciphertext, or detect rollback of an entire previously valid database without an independent checkpoint. Storage eviction resistance remains an application concern. External encrypted recovery-package export/import is defined in [browser backup](browser-backup.md); it does not grant current funds permission. This format provides no signer, broadcast, inventory-release, relay or settlement authority.
