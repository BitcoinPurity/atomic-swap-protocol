# Paired browser market recovery v1

REQ-006 / TASK-009. Experimental regtest local persistence, not a wire message or current-chain authorization. This extends [swap backup](browser-backup.md), [maker ledger](../../order/v1/browser-maker-ledger.md), [retained maker migration](../../order/v1/browser-order-migration.md) and [protected inventory commit](browser-inventory-commit.md).

## Export

`BrowserMakerOrderJournal.exportPairedRecovery(swap, backup_key)` MUST use the actual live maker and swap adapters. `BrowserSwapJournal.recoveryNamespace()` exposes only the actual adapter's namespace and MUST reject a closed owner. The export MUST hold the original maker lock, read/authenticate the complete ledger and negotiation attempts, then invoke the actual swap's existing exclusive-lock export. Lock order is maker before swap; callers MUST leave their swap writer callback before requesting export. An authentic legacy maker MAY export its cold history; current-store maker reads still validate their compatibility/migration marker.

The two sources MUST refer to the same original ORDER, TAKE, ACCEPT, approved asset limits and maker actor. The maker MUST have the exact accepted obligation in its replayed history. If the maker has a Resolution for this trade, the swap MUST have its corresponding protected checkpoint, and that complete checkpoint ledger MUST be an exact prefix of the maker's current ledger. If the maker has no such Resolution, the swap MUST have no inventory checkpoint. A discrepancy MUST prevent export rather than silently omit one side.

Export MUST NOT change either source or advance counters. It creates a consistent historical point while the maker lock is held and the swap performs its own exact-record export; it does not promise that the swap cannot progress after its internal export lock is released. It MUST recheck the exact maker sealed predecessor and active owner before returning. Counter exhaustion MUST prevent an unusable export. A backup of a past point is not a trusted latest-state checkpoint.

The canonical outer envelope is exactly `{format:"purity-browser-market-recovery-v1",iv,ciphertext}`. Its decrypted payload is exactly:

```text
{order_id, namespace, source_revision,
 storage:{document_json:complete_original_native_ledger_string,
          attempts:complete_original_negotiation_attempts},
 swap_bundle:original_canonical_purity-browser-recovery-v1_string}
```

`source_revision` is the maker counter. The nested swap bundle retains its own source revision/epoch, full private material including a held swap secret, pauses, possible-exposure flags, exact outbox and recovery/control/chain histories. It remains independently authenticated under the existing swap backup AAD and same user-controlled backup key. Wallet/signer backup is separate; no wallet, identity or destination encryption key is embedded.

Outer encryption MUST be AES-256-GCM, fresh CSPRNG 12-byte IV, 128-bit tag, lowercase hex, with UTF-8 AAD `JSON.stringify(["Purity/BrowserMarketRecovery/v1",order_id,namespace])`. Both expected IDs MUST be locally retained with the package. Both JSON layers MUST use deterministic sorted-key JSON; duplicate/unknown fields and noncanonical encoding MUST fail. Signed document strings and attempt ordering MUST remain unchanged. Outer plaintext limit is 4 MiB; envelope UTF-8 limit is `2*(4194304+16)+256`. Existing maker 1 MiB / native ledger 512 KiB and swap 1 MiB / backup metadata 4096 limits remain enforced independently. Temporary crypto byte buffers MUST be zeroized; JavaScript cannot guarantee erasure of all object/string copies. Plaintext packages MUST NOT leave the local process.

## Restore and independent consent

`BrowserMakerOrderJournal.importPairedRecovery(order_id, namespace, destination_order_key, destination_swap_key, backup_key, bundle, verifier, options)` returns `{order,swap}`, both cold, or null on independent refusal. Raw keys are user-controlled 32-byte values; keys MUST be imported non-extractable and temporary copies zeroized. Expected IDs MUST bind outer and nested decryption, rather than being selected from an untrusted envelope.

The entry MUST authenticate/Native-validate all maker history/attempts and the original swap snapshot at original source counters, including dedicated control/recovery/inventory-checkpoint validation. The pair agreement/checkpoint rules above MUST also pass before consent. A key holder can fabricate ciphertext; encryption and source counters do not substitute for signature/history validation or an external latest-state checkpoint.

Options MUST capture a trusted UTC clock, optional AbortSignal and an independent strict-boolean approval callback before asynchronous work. One original 30-second monotonic window MUST include decryption, validation, both lock queues, approval and storage. UTC MUST be canonical u64 and nondecreasing; original signed expiry, clock rewind, cancellation, owner loss or window exhaustion MUST invalidate the operation. Lock queues and pending consent MUST reject on cancellation/timeout without awaiting eventual approval. Late consent cannot revive a scope.

The immutable public request is exactly:

```text
operation = IMPORT_PAIRED_BROWSER_RECOVERY
order_id, namespace, maker_pubkey, trade_id, agreement_id
source_order_revision, source_swap_revision, source_swap_epoch
bundle_digest, nonce, issued_at_utc, expires_at_utc
funds_authorized = false
inventory_release_authorized = false
recovery_reactivated = false
```

`bundle_digest = TaggedHash("Purity/BrowserMarketRecoveryEnvelope/v1", UTF8(JSON.stringify(bundle)))`; bundle is the exact canonical outer string, so JSON quoting is intentional. Nonce MUST be fresh CSPRNG 32-byte lowercase hex. The request MUST contain no secret, private key, snapshot or transaction bytes. Literal false returns null without any restoration; any other nonboolean fails. File restore consent is not three-key inventory ownership or funds approval.

## Compatibility barrier and atomic shared restoration

The source maker counter MUST remain bound; the destination maker record uses source revision+1, with unchanged maker format/AAD. The swap MUST follow existing backup isolation rules, preserving original recovery provenance when present or deriving it from the authenticated pre-isolation source, then using source epoch+1 and revision+1. No counter may reset or wrap.

Under maker-before-swap exclusive locks, before the shared pair is written, the old `purity-order-browser-v1` / `orders` location MUST contain the exact retained-source migration marker defined by maker migration. Its source record is the complete original recovered ledger/attempts encrypted under the destination maker key at the original source revision. It prevents a compatible old client or fresh allocation from silently creating an empty order after an interrupted import. A missing old key or exact empty-allocation fence MAY be replaced with this marker through strict complete-predecessor CAS. A real legacy obligation, unknown value or stored undefined MUST NOT be overwritten. A retry may reuse an existing migration marker only when its authenticated source revision and complete storage equal the package source under the destination key. A foreign source or key MUST fail.

The compatibility-marker transaction is in a different database; it MUST NOT be described as atomic with the shared pair. Failure after marker durability MAY leave that encrypted source backup in place, without either shared record. Retry requires fresh restore consent and full validation. The marker MUST never permit fresh empty allocation. Ordinary cold opening with no shared record fails; it MUST NOT invent a restored swap or inventory from the marker alone.

One strict `journals` transaction MUST check both destination keys are absent (including rejecting stored undefined), then write both pre-encrypted maker and swap records. All crypto/history work MUST precede the transaction. A caller-supplied plaintext, arbitrary storage port or forged import scope MUST NOT authorize this pair writer; the maker mints a private-token scope after actual validation. Scope, owner, clocks and cancellation MUST be checked before and after each write success and again after durability. Unsupported strict durability or any write failure MUST abort both shared writes. Known finished-transaction abort errors MUST NOT escape as unhandled events.

Any existing shared key prevents overwrite, including a previous valid restore or a stale/corrupt record. Concurrent imports have at most one durable winner. After pair durability, cancellation or lost response MAY reject even though both records persisted. Reopen and inspect with the destination keys; do not blindly overwrite or treat a missing response as rollback. A marker-only retry and a completed-pair retry are different: completed pairs are not re-imported.

## Isolation, rollback limits and required tests

Both returned adapters MUST remain recovery-only. Restore MUST NOT adopt a warm expected maker record, accept orders, send PRIVATE, sign/broadcast, resume an old approval, reveal a secret, release inventory or generate receipts. A new cold inventory decision still requires current complete dual-chain/history review, independent three-key proof and separate strict-boolean approval. A saved valid Resolution/checkpoint remains a historical no-new-permission duplicate and retains its protected quarantine.

This mechanism cannot detect eviction, total loss, a coordinated rollback of both stores, or choosing an authentic old package in a genuinely empty destination. It MUST NOT be advertised as persistent anti-rollback protection or a complete recovery gate. External latest-state checkpoints, actual-node recovery/inventory acceptance, wallet backup and later reorg handling remain separate requirements.

Actual browser tests MUST cover exact ledger/attempt/private/outbox retention, new destination keys/counters, both owner modes remaining cold, eight side/role/terminal mappings with independent post-restore proof/consent, protected checkpoint round-trip, wrong keys/IDs, Native-invalid authenticated payloads, duplicate encoding, exhaustion, refused/nonboolean consent, original deadlines/rewind/cancellation, both lock queues, both shared write aborts, strict durability in each database, marker-only retry, existing undefined records, concurrency and post-durability lost response. Synthetic proofs MUST NOT count as actual Core or full Phase 7 acceptance.
