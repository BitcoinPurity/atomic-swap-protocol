# Authenticated wallet-ledger recovery basis v1

Status: read-only reconstruction of a legitimate unprojected maker's order basis, regtest only. This does not create a projection, install records, restore a runtime or authorize funds/inventory. Full migration, sidecar review and Phase 8–9 remain incomplete.

## Source selection

`BrowserWalletRecoveryWorkspace.reviewSessionOrder(session_id,verifier,{signal?}?)` MUST preserve the original owned session/origin and SDK-continuity checks. It MUST validate the migration registration/context and original/current checkpoints, including the recovery-origin invariant. It MUST NOT invent an old projection digest or rewrite an old registration.

When the original maker projection exists, the new API MUST use the existing strict projected-pair path and require the current projection. A null original/current projection MUST NOT fall back to a wallet ledger. When the original projection is absent, reconstruction MAY use the authenticated original wallet ledger only if there is NO current row at the exact route, including an explicitly null or opaque row. A current row with no original projection requires additional lineage review; it MUST NOT be silently ignored or deleted. Other orders' rows are not a substitute for the selected exact route.

The old `reviewSessionPair` MUST continue rejecting unprojected makers; the old SDK-only API MUST retain its original shape and validation boundary. A taker MUST remain explicitly not-applicable and MUST NOT acquire a maker inventory basis.

## Archive-only wallet replay

Reconstruction MUST instantiate only an internal archive reader over the authenticated original root and complete original session rows, with the original unlock key and Native verifier. The reader MUST NOT access live wallet/session/SDK/order stores, acquire a writer or sign. No reader or plaintext callback may escape publicly.

The selected owned maker child, its original parent, ORDER and binding MUST pass the existing Native wallet validations. The complete maker state MUST be replayed through existing original ACCEPT, order-control and inventory-resolution validators, retaining exact original ledger-before/after and signed event relationships. All scans MUST use the existing archive-aware row boundary. They MUST NOT consult an empty or stale active database when an archive view exists.

Every ACCEPT scan key MUST equal `accept/<wallet_id>/<session_id>` from the sealed envelope. Duplicate aliases are invalid even if they copy a valid ciphertext and the actual signed ACCEPT is already in the state history. Inventory scan keys MUST equal the fully validated resolution slot; sealed body/source/parent relationships MUST match. Controls MUST retain their nonce/AAD routing checks. Existing quotas, pending intent protections and Native ledger arithmetic MUST remain in force; quota overflow or malformed/unknown records in recognized families for the selected maker's relationships MUST fail. This selected basis review does not authenticate all other maker orders in the wallet.

Missing maker-state with signed children, omitted/reordered signed history, bad wallet ciphertext, forged controls/inventory, route aliases or inconsistent replay MUST reject. `control_pending` and `inventory_pending` may be reported as their existing validated flags, but MUST NOT be presented as complete accounting of every pending package obligation. Unknown and other sidecar records remain preserved and require the later whole-workspace semantic gate.

## Pure ledger and sealed SDK checks

`BrowserMakerOrderJournal.inspectWalletLedgerPair(wallet_id,parent_session_id,order_id,ledger_json,original_snapshot,current_snapshot,verifier,{clock?,check?}?)` MUST clone supplied snapshots and capture functions before asynchronous work. It MUST enforce lowercase 32-byte hex routes, existing 1 MiB ledger bound, canonical u64 UTC clock, exact existing Native ledger serialization and declared order ID. It MUST apply existing market-pair checks to BOTH supplied snapshots: original/current ORDER, TAKE, ACCEPT and inventory checkpoint must agree with the ledger. A valid current Accept cannot compensate for a missing original match. This pure API does not authenticate ownership or sealed SDK snapshots by itself.

Its digest MUST be SHA256 over UTF-8 canonical JSON of `["Purity/WalletRecoveryLedger/v1",wallet_id,parent_session_id,order_id,ledger_json]`, where ledger_json is the exact Native-validated string, not a newly serialized ledger object. The temporary encoded digest buffer MUST be wiped. The result contains only public routes, digest, entry count, validation facts and false permissions, with `order_projection_present:false`. It MUST NOT invent ciphertext, projection revision, signature, order transport history or migration registration, and MUST NOT return ledger JSON or private snapshots.

`BrowserSwapJournal.inspectSealedRecoveryWalletLedger(namespace,swap_key,current_swap,initial,verifier,{wallet_id,parent_session_id,order_id,ledger_json,original_swap,clock?,check?})` MUST authenticate BOTH sealed SDK snapshots against the same owned initial context before the fixed ledger verifier is called. It MUST capture all input records/functions, copy and wipe the swap key and expose no generic plaintext callback. It MUST return original/current authentic SDK checkpoints. Workspace review MUST compare both checkpoints to the independently reviewed SDK-continuity result.

Neither pure API may open databases, take a lease, increment epoch/revision, query a network, sign or broadcast. Check callbacks must be synchronous and their failures must propagate across cryptography/digest boundaries. These are consistency facts, not current-chain finality or external freshness proofs.

## Public workspace report

The new report uses `format:"purity-wallet-recovery-workspace-session-order-review-v1"` and existing public workspace/session/checkpoint facts. Source is explicit:

- `order_source:"wallet-ledger"`, `order_basis_validated:true`, `order_reconstruction_required:true`, and a public `wallet_ledger` report with `wallet_ledger_authenticated:true` for the archive-replayed case. `paired_order_present:false`, `paired_order_validated:false`, `pair_status:"not-projected"` MUST remain truthful; no projection has been created.
- `order_source:"sdk-projection"` uses the strict projected-pair result, requires both records and reports no reconstruction required.
- `order_source:"not-applicable"` for a taker keeps `order_basis_validated:false`, `order_reconstruction_required:false`, `wallet_ledger:null` and the existing false/non-applicable pair facts.

The complete stored workspace MUST compare equal before/after review. Original signal/functions MUST be captured; close cancels queued/active work and closed/aborted calls reject before a lock. Cold reopen/review MUST preserve SDK checkpoints, isolation, all outbox/history and the exact encrypted package, without new stores or permissions. Reports MUST retain `records_validated:false`, `runtime_restored:false`, `source_latestness_verified:false`, `recovery_only:true` and false funds/signing/broadcast/exposure/inventory/receipt/reactivation permissions. No seed, key, raw transaction, preimage, signature request or ledger plaintext may be returned.

## Remaining mandatory gate

This makes an unprojected archive's authenticated order basis reviewable. It does not yet create the next generation's projection or registration. Full restoration MUST use this basis under explicit approval to create a genuinely new isolated order projection paired atomically with the imported SDK generation, preserving old registration provenance. It MUST also authenticate current sidecars and uncertain obligations, reconcile cross-database failures and complete recovery UI/Core/TLS/browser matrices. Unknown latestness cannot be promoted to authority merely because this review passes.

2026-10-19 Purely tied to identity: each snapshot.trade_id is exactly the same as two IDs in signed ACCEPT.payload that match the actual signature of ids. Original/current Ledger pairs belong to the same MUST trade/agreement. Multiple parts are individually reviewed. The original interface returns the shape, Native complete ledger/transport/inventory check, calls input capture and maintains all false privileges. The pure interface still does not certify wallet ownership or seal SDK, and the packaging layer is immutable initial binding maintained.
