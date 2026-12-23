# Legacy browser maker storage migration

REQ-006 / TASK-009. Experimental regtest persistence only. This contract changes no wire message, signed event, HTLC or wallet authority. It complements the [maker ledger](browser-maker-ledger.md) and [protected inventory commit](../../swap/v1/browser-inventory-commit.md).

## Entry and approval

`BrowserMakerOrderJournal.migrateLegacy(order_id, key_bytes, verifier, options)` returns a cold shared-store maker owner, or null on explicit refusal. Options contain a captured UTC clock, optional AbortSignal and independent `approve(request)` callback. A storage decryption key is not maker signing authority. The entry MUST use the original exclusive Web Lock `purity-order-browser-v1:<order_id>` through all source checks and writes.

Before offering consent, the client MUST parse, authenticate and Native-replay the complete legacy sealed record and its negotiation attempts. It MUST NOT remove reservations, counters, signed history, outbox or attempts. UTC MUST be canonical u64 and nondecreasing; approval MUST be literal boolean. A new attempt MUST have a fresh CSPRNG 32-byte nonce and one bounded UTC/monotonic window, at most 30 seconds. Source and target are rechecked after consent and before writes; expiry, rewind, cancellation, unsupported strict durability, changed predecessors or lost owner lifetime MUST fail without permission. Pending consent MUST reject promptly on cancellation; late consent MUST NOT revive the scope.

The immutable request is exactly:

```text
operation = MIGRATE_LEGACY_ORDER_STORAGE
order_id, maker_pubkey, source_revision
source_digest, target_digest (null if no shared key)
nonce, issued_at_utc, expires_at_utc
inventory_release_authorized = false
funds_authorized = false
recovery_reactivated = false
```

Each digest is `SHA256(SHA256(tag) || SHA256(tag) || UTF8(canonical_sealed_json))`, tag `Purity/BrowserLegacyOrderCiphertext/v1`. Sealed JSON contains the unchanged five fields `ciphertext,format,id,iv,revision` sorted lexicographically; values remain strings. This is a local approval commitment, not a wire ID or trade authorization.

## Two durable steps, no cross-database atomicity

1. A strict transaction in `purity-swap-browser-v1` / `journals` MUST compare the complete expected shared row, including key presence, then store the **exact original sealed object**, unchanged, at `order:<order_id>`. Crypto validation MUST occur outside transactions. Missing keys and stored undefined values are different. Unknown/foreign target rows MUST NOT be overwritten.
2. After verifying that exact shared copy, a strict transaction in `purity-order-browser-v1` / `orders` MUST compare the entire original sealed predecessor and write this exact old-location marker:

```text
{format:"purity-browser-order-migrated-v1", id:order_id,
 target:"purity-swap-browser-v1", source_record:original_sealed_record}
```

The original encrypted record is retained in the marker. No secret, ledger or signing key is disclosed by it. All clients MUST reject unknown marker fields, wrong ID/target or malformed source records. Original formats, revision and maker AAD MUST remain unchanged. The marker is a compatible-client barrier, not a certificate of funds ownership. Old compatible readers reject its format; new creation MUST reject a migrated marker even if the shared record is missing. Only the distinct empty-allocation fence permits fresh allocation.

Live scope MUST be checked at each write request success and again after transaction completion. These are two independent database transactions: the client MUST NOT claim atomic migration across them. A rejected or absent response MUST NOT imply neither write persisted. It MUST NOT delete the durable shared copy or original ciphertext to conceal a partial result.

## Interrupted migration and retained-history checks

If step 1 persisted but step 2 did not, `open` MUST continue cold-reading the authentic old record, even though a staged shared row exists. That old owner MUST remain excluded from protected inventory writes before swap writer acquisition. Retry requires fresh explicit approval and both complete predecessor checks. A compatible old writer MAY have appended valid history before retry. A staged row can be superseded only if its revision is no greater than the current source revision, Native validation succeeds under the same key, and its complete immutable order/limits and entries are an exact prefix of the source. Old attempt metadata MUST remain an exact prefix; an already recorded non-null delivery MUST remain unchanged, while a null delivery MAY have acquired its valid completion. Otherwise retry MUST fail and retain both observed rows.

If step 2 persisted but the response was lost, a retry MAY return a cold owner without new consent or writing. It MUST authenticate/replay the retained original source and current shared record, require current revision at least the source revision, and verify that same full history/attempt-prefix rule. This accommodates later independently approved inventory Resolution entries without rewriting the migration backup. An authenticated older shared ciphertext that omits a migrated reservation MUST fail, even at the same revision.

Every shared read backed by a migration marker MUST perform these retained-source checks. Missing shared records or invalid markers MUST fail closed; migration retry MUST NOT manufacture empty inventory from a backup marker. Complete loss or coordinated rollback of both stores cannot be detected by this local mechanism; external authenticated backup and durable anti-rollback checkpoint are separate gates.

## Authority and checks

Returned owners MUST remain recovery-only with no warm expected-record capability. Migration MUST NOT accept TAKE, send PRIVATE, construct swaps, sign/broadcast, release inventory or reactivate recovery. A later new cold inventory Resolution still requires the separate fresh dual-chain/history review, three-key proof and independent boolean approval, followed by one strict paired-record transaction. Migration consent cannot be reused as that approval.

Actual browser tests MUST cover exact ciphertext/history/attempt retention, refusal, wrong keys, malformed or ahead targets, stored undefined, source/target changes, UTC expiry/rewind, cancellation and late consent, both write aborts, strict-durability rejection at each step, post-marker lost response, concurrent migration, staged legacy progress, retained-source rollback rejection and prohibition of fresh allocation from a migrated marker. BUY/SELL × maker/taker Initiator × redeem/refund tests MUST additionally exercise migrated cold owners through the existing protected inventory path, retaining quarantine and original ciphertext. Synthetic chain fixtures MUST NOT be represented as actual Core settlement or as the full Phase 7 gate.
