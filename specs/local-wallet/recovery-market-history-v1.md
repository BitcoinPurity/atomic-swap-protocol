# Local wallet market history review v1

Status: implementation contract; runtime and Native interoperability gates pending. REQ-006 / REQ-009 / TASK-010 A10. This is a local, non-signing API, not a wire protocol.

`BrowserWalletRecoveryArchive.reviewMarketHistory(session_id, verifier, {signal?})` MUST authenticate the original archive/root and selected session, capture verifier functions and signal before its first await, and recheck the original source before returning. It MUST read market records only from that authenticated immutable archive scope. It MUST NOT open the live ordinary sessions database, take a writer, sign, send, install or activate anything.

Known selected market families are `order`, `maker-state`, `maker-inbox`, `accept`, `accept-transport`, `maker-reject`, `reject-transport`, `maker-control`, `control-publication`, `publication`, `take`, `take-transport`, and `take-replies`. Each present known record MUST use its existing schema/AAD and Native semantic validation with original dependency checks. Key suffixes MUST be exact lower-case 32-byte hex identifiers of the appropriate arity. Missing required dependencies and malformed known records MUST reject this review without modifying or deleting the archive. Unknown selected families MUST remain in `unreviewed_rows`. Original pending/unknown records MUST remain unresolved; authenticating a signature or relay ACK MUST NOT imply settlement or inventory release.

The API MUST capture the host UTC seconds once at entry and return it as `evaluated_at_utc`. It is only a ceiling for recorded observations, not a recovered archive creation time or a new trade validity claim. Existing signed events MUST be checked at their recorded historical times. Future observations beyond the captured ceiling MUST reject this review; the original packet remains available. No global clock replacement, MTP substitution, relaxed ordinary getter clock check or changed funds deadline is permitted.

The local result has format `purity-local-wallet-recovery-market-history-v1`, archive/wallet/session IDs, `evaluated_at_utc`, `records` metadata (`key`, `kind`, `status`, `unresolved`), `reviewed_rows`, `unreviewed_rows`, `unresolved_count`, and `market_history_authenticated:true`. No private material, Native signing request, intent document, raw decrypted wallet/session or SDK key may be returned. `records_validated` and `source_latestness_verified` MUST remain false. `recovery_only` MUST remain true. `funds_authorized`, `signing_authorized`, `broadcast_authorized`, `secret_exposure_authorized`, `inventory_release_authorized`, `receipt_authorized`, and `recovery_reactivated` MUST remain false.

A failure leaves the archive and other existing recovery paths unchanged. This API neither authenticates the whole wallet/workspace/lineage nor proves current chain status. Full Native/browsers, other record families and full Phase 8/9 completion remain separate gates.


## Additive local coverage metadata

Candidate implementation contract, REQ-006 / REQ-009 / TASK-010 A10. This is local read-only metadata, not a wire-format or settlement change. Existing field values and authority flags MUST remain unchanged.

`scoped_rows` MUST list the exact sorted unique session-record keys examined by this report's original selection rule. `reviewed_rows` MUST list only keys in that domain whose existing authenticated reader completed; `unreviewed_rows` MUST be exactly the domain minus reviewed keys. Both parts MUST be sorted, unique and disjoint. A pending record may be authenticated and reviewed while still unresolved; coverage MUST NOT discharge that obligation. Unknown records MUST remain unreviewed.

The terminal domain MAY include its existing parent ledger key; another report's lack of that key is not proof that the parent was reviewed. A combined local display MUST require the same archive/wallet/session identity, the corresponding authentication flags, valid partitions and unchanged false authorities. Its remaining set is the union of the declared domains minus the union of reviewed keys. Intersecting unreviewed lists can discard a parent or another scope-only record and MUST NOT be used.

This proves neither whole-wallet coverage, current chain status nor backup latestness. `records_validated`, `source_latestness_verified` and all funds/signing/broadcast/secret/inventory/receipt/reactivation flags MUST remain false; `recovery_only` MUST remain true.
