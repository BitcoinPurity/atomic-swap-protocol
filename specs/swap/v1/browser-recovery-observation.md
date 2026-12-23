# Browser recovery chain observation

This observation is a prerequisite for [recovery authorization](recovery-authorization.md). Full authorization MUST reconcile both fresh approved chains, historical watch progress, known funding and every candidate before and after local approval.

## Script-scoped recovery

`BrowserChainBackend.getRecoveryScriptObservation(snapshot, script_pubkey, start_height, signal?)` MUST require a fresh Electrum snapshot issued by the reader. It MUST require a nonempty lowercase script of at most 10,000 bytes and a positive canonical start height within the snapshot. Invalid or foreign requests MUST fail before querying the service. The caller MUST derive the script and start height from the validated agreement and watch state.

One operation MUST request `electrum_script_mempool`, then `electrum_script_history`, then repeat the same mempool query. Each query MUST bind the exact script and expected tip hash. WASM MUST decode canonical related transaction bytes, derive input outpoints and output amount and script bytes, and check transaction and witness identities. The two mempool observations MUST match. The operation MUST confirm the Electrum tip is unchanged and the snapshot remains fresh before returning.

All requests MUST share one configured monotonic deadline and one 32,004,096-byte cumulative streamed response quota. The per-response bounds are 16,002,048 bytes for script mempool and 8,001,024 bytes for confirmed script history. Confirmed results are limited to 256 transactions and pending results to 10,000. The operation MUST reject backwards UTC, cancellation, malformed or changed data and exceeded bounds. It MUST return neither a partial result nor an earlier observation when a read fails.

The deeply immutable `purity-browser-recovery-script-observation-v1` result MUST contain `confirmed`, `mempool` and `mempool_matches`. Matching outputs include the transaction ID, witness ID, output index, amount and script. The mempool descriptor MUST bind the script and transaction and witness identities, with `node_version=null`, `mempool_sequence=null` and `rbf="unknown"`. These facts describe the selected Electrum index. Empty results cannot establish global absence or authorize inventory release.

The result MUST set funds, broadcast, secret exposure and reactivation authority to false. Candidate and contract observations share the same deadline and byte budget. See [candidate observation](browser-recovery-candidates.md) and [contract observation](browser-recovery-contract.md).

Historical Core hints can be decoded during archive validation. The browser recovery reader only uses Electrum for current evidence.
