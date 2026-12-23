# Owned maker group retained sources v1

Status: local maker retained-source regression increment passed; complete wallet/protective runtime and full Phase8/9 remain incomplete. Extends [lineage installation](recovery-lineage-order-install-v1.md), [lineage generations](recovery-lineage-generations-v1.md) and [flat integration](recovery-flat-bundle-integration-v3.md). No wire format, encrypted schema, signature domain or funds permission changes.

## Complete provided group sources

The unique selected maker path, exact intent/request, group registration and completion floors MUST still validate first. At the current root, every retained workspace MUST authenticate the same wallet/archive/parent/order, exact sorted member session/namespace set and each member's immutable initial SDK. Missing, additional or different members MUST reject; this interface does not merge independent groups.

Every workspace's original/current member SDKs and every transitively retained prior file's current SDK for each member MUST be Native-authenticated and retained by the final SDK. The original strict sealed history rules apply, including counters, equal-counter exact ciphertext, public knowledge, funding/exposure, outbox/ACK, registrations and all protected records. Missing/null/opaque data MUST fail before approval or target creation.

Every archived source ledger MUST be Native-validated and its entries MUST remain a prefix of the final Native-validated order projection. For a provided sealed projection, the existing exact original/current projection revision, entries, attempts and known delivery retention rules MUST apply together with the Native paired member SDK proof. An unprojected source SDK MUST first match its authenticated archived ledger; its full SDK history MUST then be retained by the final SDK. The final projection/SDK pair remains independently checked by the original selected group inspector.

History-only workspace collection MAY authenticate ordinary SDK progress without demanding a new archive R registration. It MAY inspect a current projection introduced after an originally unprojected archive, using the actual provided projection and archived ledger rather than inventing an original projection. This path MUST NOT install a workspace or grant registration authority. Existing standalone workspace migration keeps its original R continuation/projection requirements; selected group registration/path validation MUST NOT be bypassed.

A prior's explicit null order projection MUST reject. A missing projection is permitted only for an originally unprojected group with no matching order migration intent in that prior; the archived ledger and member SDK history still require validation. Originally projected groups or priors claiming group migration MUST provide their actual projection. No fallback to an older order/SDK is permitted.

Operation-local deduplication MAY reuse a proof only for an exact canonical tuple of namespace, sealed source, optional source projection and archived ledger after ownership/immutable material matching. Ledger prefix proofs may similarly be reused for the identical ledger. No permission or freshness result is cached across operations.

Reports MAY add `validated_source_workspaces`, `validated_prior_backups` and `all_provided_order_sources_validated:true` for this selected group's supplied sources. These fields do not authenticate all wallet sessions/sidecars or unavailable copies. Existing unreviewed-file/record counts and `records_validated:false`, `runtime_restored:false`, latestness and all seven authority flags retain their broader limitations.

## Pure ledger to projection proof

`BrowserMakerOrderJournal.inspectWalletLedgerProjectionHistory(wallet,parent,order,key,ledger,current,verifier,{clock?,check?})` MUST capture its projection and callbacks before awaiting. It MUST use the original pinned wallet projection AES-GCM AAD and bounded schema, Native ledger validation for both ledgers, immutable order fields and the existing exact entry-prefix rule. The clock MUST be canonical UTC and nondecreasing. Cancellation/guard failure MUST reject.

The proof MUST NOT open a database, acquire a lease, install data or expose decrypted ledgers/snapshots. Its public result includes the original ledger domain digest, final order revision, entry count and `ledger_history_retained:true`, with latestness and all authority flags false. It does not by itself prove an SDK pair, wallet ownership or global latestness; the owned caller MUST perform those independent checks.

All existing approval, strict intent, absent-only atomic group installation, durable completion, retry/cold/reconcile and source refresh rules remain unchanged. All actions remain within the original UTC/monotonic 30-second budget. Incompatible branches MUST reject rather than be silently combined or truncated. Full Phase8/9 and mainnet remain separate gates.
