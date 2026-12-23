# Quarantined original session and SDK source review v1

Status: selected-session/source review API locally verified; migration and protective recovery incomplete. Regtest only.

`BrowserWalletRecoveryArchive.reviewSession(sessionId, verifier, options?: {signal?: AbortSignal})` MUST authenticate the original archive/root and use only its immutable session rows. It MUST reuse the live wallet's original session, parent maker order, TAKE, binding and swap-origin checks in a read-only in-memory source. It MUST NOT query or write the active wallet/session/SDK stores to fill omissions. Root hash, GCM AAD, identity/contact, both-chain derived roles, signed agreement and exact origin creation context MUST retain their original checks. A prepared/missing origin is not proof of unfunded status.

For a present origin, SDK ciphertext MUST be reviewed via `BrowserSwapJournal.inspectSealedRecoverySource(namespace, sourceKey, sealed, initialSnapshot, verifier, options)` using the original authenticated origin key and Native-rebuilt initial snapshot. The SDK MUST validate v2 schema, GCM, complete preserved/history metadata, trade/agreement/role and every immutable initial private-material field. It MUST return only checkpoint and public state flags; source snapshot/key/secret MUST NOT be returned. Source epoch/revision MUST support a future increment; an authenticated source is not externally proven latestness.

Review MUST capture the original signal and verifier functions before awaiting. Closing the source handle, cancellation or any quarantine-record change MUST invalidate review, including after SDK history checks. The original canonical archive must remain unchanged. A missing SDK MUST return explicit null checkpoint/funding/exposure/settlement fields and `sdk_verified:false`; it MUST NOT produce an unfunded result or migration authority.

The result MUST carry `recovery_only:true`, `source_latestness_verified:false`, `records_validated:false` (whole archive not yet validated) and false funds/signing/broadcast/secret-exposure/inventory/receipt/recovery permissions. `session_authenticated` and `origin_authenticated` refer only to the selected records. Historical SDK state is preserved evidence, not current chain safety. No transaction signing, journal write, isolation clearing or inventory release is part of this API.

SDK generation migration, order/swap paired checkpoints and original wallet intent histories still require separate validation, persistence and current protective approval before any recovery action.
