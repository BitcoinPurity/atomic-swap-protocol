# Owned confirmed cancellation inventory v1

`WalletWatchActions.resolveCancelledInventory({candidate_context,location,parameters,approveSigning,approveResolution})` MUST run under the original maker fill wallet watch and genuine held writer. A first decision MUST require original hot terminal eligibility captured before funding termination. Caller input MUST NOT supply a signer, wallet key or alternative chain backend.

The operation MUST authenticate the original ACCEPT, parent ledger, binding and created journal, and obtain a new Native cancellation review of the exact retained CANCEL candidate, signatures, original funding inputs, supplied block inclusion and recorded chain history. The original source catalogue MUST remain complete and bind the current SDK revision, epoch and state. Neither a relay ACK nor accepted broadcast is confirmation evidence.

Cancellation parameters use `clock_uncertainty_seconds` as the half-width of `[now-uncertainty,now+uncertainty]`; `max_clock_uncertainty` limits the full interval width. A nonzero half-width therefore requires a maximum at least twice that value. Both freshness and confirmation/chainwork/reorg floors MUST pass Native policy. Application policy MUST choose these limits explicitly; this API MUST NOT silently weaken them.

SIGN_INVENTORY_OWNERSHIP and RESOLVE_INVENTORY MUST be separate approvals under one original at-most-30-second UTC/monotonic/real-time budget. Native MUST reconstruct the body using the wallet-derived identity and two-chain keys. Strict encrypted signing intent and signed completion MUST precede the prepared wallet WAL, which MUST precede the original SDK strict paired ledger/checkpoint transaction. The SDK deadline MUST be clamped to the wrapper deadline without renewing it.

For resolution `CancelConfirmed`, WAL parameters MUST be exactly `{candidate_context,location,parameters}`; location MUST contain positive canonical height and a 32-byte block hash. UnreleasedAborted retains parameters:null; settled/refunded retain their settlement policy. Unknown or inconsistent variants MUST be rejected.

Success MUST release reserved quantity only, preserve remaining quantity, original ACCEPT, ledger prefix, keys, PRIVATE/outbox histories and original funding observation/refund obligations. Funds, broadcast, secret exposure, recovery reactivation and receipt permissions MUST remain false. Confirmed cancellation is subject to the declared reorg assumptions; it MUST NOT imply that the original funding can never return.

Before a paired checkpoint, explicit retry MUST retain the original cancellation locator and risk policy, recompute current Native source/history and require the same cancel txid. It MUST independently approve RETRY_INVENTORY before new SIGN and RESOLVE approvals. Pending uncertain signature intents MUST remain fenced.

After a paired checkpoint and failed wallet writeback, reconciliation MUST require the exact pending WAL and matching checkpoint/body/context, plus a fresh source-bound cancellation review of the same txid under the retained parameters. RECONCILE_INVENTORY MUST complete only the already committed wallet projection, without a new signature, new release decision or clearing quarantine. Wallet and SDK stores are not atomic. No external latest-state or coordinated rollback guarantee is asserted.
