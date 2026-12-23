# Encrypted browser recovery package v1

This local adapter format extends [browser journal persistence](browser-journal.md); it is not a relay message, chain proof or funding authorization. The caller MUST supply a user-controlled 32-byte backup key and an independently managed 32-byte destination journal key. Both keys MUST NOT be embedded in the package or IndexedDB. The application MUST save the namespace with the package (for example in its file name) so that loss of browser storage does not lose the decryption context. Raw-key unlocking is the library boundary; a passphrase/KDF or key-management UI is an application concern, not an implicit derivation from a wallet/identity key.

`BrowserSwapJournal.exportRecovery(backupKey)` MUST authenticate the complete current journal under its exclusive namespace lock, without advancing epoch/revision or modifying it. Export MUST encrypt `{namespace,source_epoch,source_revision,snapshot}` using AES-256-GCM, a fresh CSPRNG 12-byte IV and 128-bit tag. The snapshot MUST contain all private material including the swap secret when held, pauses, exposure knowledge, exact pending actions and observations. No plaintext recovery file MAY leave the local process. AAD MUST be UTF-8 `JSON.stringify(["Purity/BrowserRecovery/v1",namespace])`, with namespace supplied from the trusted local record. Export MUST require a current v2 journal; an authentic legacy source MUST first migrate through the existing writer takeover. Export MUST check that source counters can increment and the prospective isolated snapshot fits the same limit, refusing an unusable package without altering source storage. Export MUST recheck the exact source record and open key scope before returning; callers MUST finish their writer callback before requesting export to avoid reacquiring their own exclusive lock.

The outer envelope MUST be exactly `{format:"purity-browser-recovery-v1",iv,ciphertext}`. IV and ciphertext MUST be lowercase hex. Both outer JSON and decrypted payload MUST use sorted-key deterministic JSON with the existing journal integer/depth rules; noncanonical encodings, duplicate keys, unknown fields and unsafe numbers MUST fail. Snapshot limit remains 1 MiB; plaintext metadata allowance is 4096 bytes, ciphertext adds 16 tag bytes, and maximum envelope length is `2*(1048576+4096+16)+256` UTF-8 bytes. Both source counters MUST satisfy journal bounds, epoch positive, revision possibly zero; import MUST fail on counter exhaustion, never reset counters to bypass historical checks.

`BrowserSwapJournal.importRecovery(namespace,destinationKey,backupKey,bundle,verifier,options)` MUST bind decryption to the caller's trusted expected namespace, not to an untrusted envelope selector. It MUST authenticate and validate the original snapshot under its source counters, including existing dedicated emergency/Participant/negotiation history checks with the trusted compiled verifier where required. Source revision/epoch do not constitute a trusted external checkpoint against rollback or fabrication by a key holder.

For an active source, import MUST derive the journal-defined `recovery_origin` from the complete authenticated pre-isolation snapshot and source counters, then set `recovery_only=true`. For an already isolated source, it MUST retain the original origin exactly. It MUST preserve all other state fields, material, runtime and outbox including ACK bits; import MUST NOT upgrade confirmation observations to settled, release inventory, clear pauses/exposure, query a chain, sign, broadcast, ACK or resume an old approval. The complete isolated snapshot MUST pass the same historical validation, then be encrypted under the destination key at source epoch+1 and revision+1. Validation alone is not current chain/signer/risk policy reauthorization.

Import MUST use an exclusive destination namespace lock and strict create-only IndexedDB CAS; any existing record, including corrupt/unknown data, MUST prevent overwrite. Success MUST wait for transaction completion. Cancellation/close/storage failure before completion MUST not yield success or authorize an effect. A failure after a successful storage commit is ambiguous and MUST be resolved by opening and inspecting the isolated destination; no blind overwrite/retry is allowed. Two concurrent imports MUST have at most one durable winner. Source storage is never deleted or invalidated by export/import.

Ordinary commits MUST NOT clear recovery isolation. Only independent dedicated recovery actions with fresh chain, fee, time, signer and approval checks MAY act within isolation; full reactivation remains a separate gate. Export/import cannot prevent browser eviction without an external saved package, recover a lost backup key, prove physical power-loss persistence or detect rollback of a whole valid old package without an independent checkpoint. JavaScript plaintext strings and WASM copies are not guaranteed zeroized by wiping temporary byte buffers. HTTPS/WSS, network disappearance, hardware signing and mainnet remain separate acceptance requirements.

Maker inventory and swap recovery can be exported/restored together only through [paired market recovery](browser-market-backup.md), which retains independent Native validation and cold isolation. The existing standalone format and API remain unchanged.

## Independently retained source checkpoint

`BrowserSwapJournal.getRecoveryCheckpoint()` MUST hold the original exclusive
namespace lock, authenticate the current v2 sealed record with the configured
verifier and return an immutable object with exactly format
purity-browser-recovery-checkpoint-v1, namespace, source_epoch, source_revision,
state_digest and false funds_authorized/broadcast_authorized/
secret_exposure_authorized/recovery_reactivated. The digest MUST be the existing
Purity/LocalRecoveryState/v1 tagged JCS digest of the complete current snapshot,
not the isolated import projection. It MUST expose no private/raw material,
query/sign/send nothing and change no ciphertext/counter/state. The exact sealed
record and open key scope MUST be rechecked before return. Legacy records must
first follow existing authenticated migration; this getter is not a migration.

Import MAY receive options.expected_checkpoint. The application MUST obtain this
reference from a separately trusted user-controlled location/source, not extract
it from the same untrusted package and call that latest-state evidence. Import
MUST clone it before awaits, enforce its exact format/namespace/bounded canonical
source counters/32-byte lowercase digest/four false permissions, authenticate the
original complete package and compare every field before any destination lock/CAS,
paired validation or before_commit hook. A mismatch MUST reject without creating
or overwriting a destination; a subsequent correct import remains create-only.
A matching reference MUST NOT clear isolation, create approvals, sign/send,
release inventory or renew any deadline.

Without a reference the existing authenticated import remains recovery-only with
unknown external freshness. Neither a matching reference nor this getter proves
the independently retained location is genuinely latest, survives coordinated
rollback/loss or resists a key holder/XSS. Reference capture and package export
are separate locked reads; a concurrent source change may safely make them
inconsistent and cause refusal. This API does not implement a trusted server,
whole-store antirollback or general recovery reactivation. Application management
of independent latest-state references and all existing specialized current-chain
checks remain required.
