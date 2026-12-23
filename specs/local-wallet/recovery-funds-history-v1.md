# Quarantined wallet funds history review v1

Status: selected funds history API locally verified; complete protective recovery/UI incomplete.

`BrowserWalletRecoveryArchive.reviewWalletHistory(sessionId,verifier,options?)` MUST authenticate the original archive/root/session/origin and reuse original wallet signing history validation, including all signing pages, native template, request digest, signature, intent/status and encrypted source checks. It MUST validate funding, refund, funding-fee, first-redeem and participant disclosure records with their existing validators. READY, FUNDING_NOTICE, ABORT and ACK records MUST retain original signature/domain/source checks. The private read-only in-memory view MUST NOT fill omissions from active storage, sign or write.

A public report MUST preserve approved-but-unfinished signing and unknown/attempted disclosure obligations. Completed/accepted transport MUST NOT be represented as chain confirmation. SDK source must independently retain full historical validation; wallet signatures/disclosures must be correlated to available SDK candidates before claiming a match. Missing SDK or unmatched local records MUST remain unresolved, never proof of no funds. All unknown/orphan/unreviewed selected rows MUST be retained and explicitly listed without decrypting unsupported formats or silently omitting them. Whole archive `records_validated` and external latestness remain false.

Only public identifiers/status/operation/transaction references and review flags may be returned; no seed, private keys, raw secret-bearing transaction or private SDK snapshot may be exposed. Input signal and verifier functions MUST be captured before await; close, cancellation, bad source or any archive mutation MUST invalidate review. No automatic retry, re-signing, sending, stock release or recovery activation is allowed. Inventory/receipt and complete wallet history, current chainproof and protective approvals remain subsequent gates.

`sdk_transaction_reference` is only a historical candidate reference: signature rows compare validated transaction id and operation family; disclosure rows also compare witness transaction id. It is not a proof of unique ECDSA-signing-attempt provenance, request-policy identity, successful upload or chain confirmation. Full cross-database protected reconciliation remains required before granting actions. The API MUST NOT rename this flag as settled/safe.


## Additive local coverage metadata

Candidate implementation contract, REQ-006 / REQ-009 / TASK-010 A10. This is local read-only metadata, not a wire-format or settlement change. Existing field values and authority flags MUST remain unchanged.

`scoped_rows` MUST list the exact sorted unique session-record keys examined by this report's original selection rule. `reviewed_rows` MUST list only keys in that domain whose existing authenticated reader completed; `unreviewed_rows` MUST be exactly the domain minus reviewed keys. Both parts MUST be sorted, unique and disjoint. A pending record may be authenticated and reviewed while still unresolved; coverage MUST NOT discharge that obligation. Unknown records MUST remain unreviewed.

The terminal domain MAY include its existing parent ledger key; another report's lack of that key is not proof that the parent was reviewed. A combined local display MUST require the same archive/wallet/session identity, the corresponding authentication flags, valid partitions and unchanged false authorities. Its remaining set is the union of the declared domains minus the union of reviewed keys. Intersecting unreviewed lists can discard a parent or another scope-only record and MUST NOT be used.

This proves neither whole-wallet coverage, current chain status nor backup latestness. `records_validated`, `source_latestness_verified` and all funds/signing/broadcast/secret/inventory/receipt/reactivation flags MUST remain false; `recovery_only` MUST remain true.
