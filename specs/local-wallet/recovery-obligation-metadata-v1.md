# Read-only recovery obligation metadata v1

Status: experimental regtest-only local interface for inspecting recovery obligations. Full archive, session, and SDK recovery use their own evidence and permission checks.

`BrowserSwapJournal.inspectSealedRecoveryObligations(namespace, keyBytes, source, initial, verifier, {check?}?)` MUST authenticate the complete original sealed SDK record and the immutable caller-supplied initial fields using the existing `sealedRecoverySource` checks. It MUST capture the key, records, verifier functions and original guard before asynchronous work; its private key-byte copy MUST be wiped on every return. A guard returning a non-undefined value MUST reject.

It MUST NOT open databases, acquire locks/writers, sign, construct transactions, fetch chain data or send messages. The result format is `purity-sealed-recovery-obligations-v1`. It MUST return the original public checkpoint, source recovery/funding/exposure/settled flags, `outbox_total` and `outbox_pending` where pending counts exactly actions with `acknowledged === false`. Existing snapshot/outbox validation MUST reject malformed action or acknowledgement fields before counting. An acknowledged action is not evidence of current chain settlement.

It MUST NOT return the snapshot, key, private material, action bodies or payloads. `recovery_only` MUST be true, `source_latestness_verified`, `records_validated`, `runtime_restored` and funds/signing/broadcast/secret-exposure/inventory/receipt/reactivation permissions MUST be false. Queue counts MUST NOT be presented as accounting for every SDK/wallet/recovery obligation; full archive coverage and current-chain safety require separate checks.

`BrowserMakerOrderJournal.inspectWalletLedgerProjectionHistory` MUST retain its existing sealed route, ledger-prefix, Native and guard checks. The optional captured boolean `include_obligations:true` MUST add `transport_attempts` and `unresolved_transport_attempts`; omitted or false MUST retain the exact previous output shape, and a non-boolean value MUST reject. The latter counts validated attempts whose delivery is null or whose delivery `ack_json` is null. A validated negative ACK completes that attempt but MUST NOT imply order acceptance, retry consent or trade success. No ledger/transport payload is returned. Existing false permissions remain false.

Required tests: real AES/Native SDK history with mixed ACK states, malformed ACK rejection, no private payload output, caller-key/guard/verifier capture, late guard failure, and real Native projection/HPKE attempts with missing, null, positive and negative ACKs. No count may replace retained raw history or authorize recovery.

The caller MUST separately authenticate ownership and the initial context against the wallet/archive. This primitive does not establish ownership merely because the caller can supply an AES key. All record-coverage and current-chain decisions remain outside this API.
