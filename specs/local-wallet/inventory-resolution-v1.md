# Owned wallet inventory commit and reconciliation v1

`WalletWatchActions.resolveInventory({parameters,approveSigning,
approveResolution})` MUST use the maker's original bound fill, created journal
and currently held SDK writer. Initial resolution MUST require a hot unpaused,
unresolved journal, no pending maker control/inventory operation and no unresolved
ownership signature intent. The callbacks and parameters MUST be captured/cloned
before asynchronous work. Both approvals MUST be independent boolean decisions.

The operation MUST bind the current wallet, parent/order, maker ledger, agreement,
created origin and exact SDK revision/epoch/snapshot. It MUST use the wallet-routed
SDK ledger projection and new SDK source/history plus Native dual-chain settlement
review. Native MUST reconstruct the SDK-requested ownership body from the original
wallet's keys and binding. The SDK may reserialize the signed Context structure;
the wallet MUST compare its complete JSON semantics and revalidate the original
Native binding ID before using the exact SDK context text for reconstruction and
signing. It MUST NOT omit context_json from the signed body or ignore differences. The proof MUST use the SDK's physical order revision,
not the wallet's append count or an old standalone ownership signature.

One UTC/monotonic real-time 30-second scope MUST cover the wrapper. The SDK normal
inventory approval option `deadline_utc` MAY provide an earlier deadline. It MUST
be captured before async work, be strictly after initial UTC and no later than
initial UTC plus 30 seconds, and clamp the exact signed body before its tagged
context is derived. It MUST NOT renew any budget. Native may shorten it further.
The optional field changes local SDK policy only, not the wire event schema.

SIGN_INVENTORY_OWNERSHIP approval MUST precede a strict encrypted ownership intent,
Native three-key signing and strict verified completion. Refused signing MUST
return null without signatures/history. A refused resolution MAY retain that
completed ownership history but MUST NOT persist an inventory intent, mutate the
SDK journal or release reservation. Public approval requests MUST NOT contain
private keys, raw spending transactions or the preimage.

After independent RESOLVE_INVENTORY approval, the wallet MUST strictly persist
`purity-local-wallet-inventory-resolution-v1` before the SDK paired transaction.
The route is `inventory-resolution/<wallet>/<parent>/<trade>`. AES-GCM sealing
uses the existing wallet accept domain, child session and trade route. The prepared
body commits nonce, session/parent/binding/order/trade/agreement, full SDK body,
tagged context, original parameters and ledger_before_json. Status is prepared;
ledger_after_json and checkpoint revision/epoch are null.

Prepared inventory records MUST fence new maker acceptance/rejection/control,
ACCEPT delivery and fill-session allocation using the authenticated parent ledger
reader. They MUST NOT erase original ACCEPTs, reservations, outbox, keys or funding
obligations. Observation MUST remain available. An unresolved signature intent or
inventory intent MUST NOT be removed or automatically re-signed/retried.

The SDK MUST still revalidate its complete original scope and commit projection
plus swap checkpoint in its existing strict paired transaction. The wallet MUST
then validate the retained Native checkpoint, exact signed body/context, original
ledger entry prefix and final Resolution proof. Only a matching checkpoint permits
a strict single wallet transaction to append a Resolution reference to maker
history and replace the prepared inventory record with completed ledger/revision/
epoch. SDK quarantine MUST remain. The current result may grant wallet bookkeeping
release authority; it MUST NOT grant funds, broadcast, secret exposure, recovery
reactivation or receipt authority.

Wallet and SDK records are in different databases. No cross-database atomicity is
claimed. A prepared write failure leaves no inventory fence. An SDK paired write
failure leaves prepared wallet intent and original reservation. A wallet writeback
failure after SDK durability leaves prepared intent plus retained SDK checkpoint.
A post-completion failure MUST retain completed records rather than report that
nothing happened. Parent ledger loading MUST reject missing completed Resolution
references, authenticate each referenced trade and preserve all prior history.

`reconcileInventory({approve})` MAY complete only an existing prepared wallet intent
with a matching already-committed SDK checkpoint. It MUST obtain a new Native
source-bound dual-chain settlement review using the original retained parameters,
require the same outcome, and ask independent RECONCILE_INVENTORY approval before
strict wallet writeback. It MUST NOT ask a signer, create another SDK checkpoint,
clear quarantine, broadcast or reuse funds permissions. Cold observation is allowed
for this narrow bookkeeping action. Missing/mismatching checkpoints or insufficient
current chain evidence MUST preserve the intent and reservation.

`getInventoryResolutionHistory(session)` MUST authenticate/decrypt its record,
reconstruct Native ownership at original issuance, recompute its tagged context
and validate any completed ledger's exact prefix/Resolution body/three-key proof.
History and duplicate results carry false release and five other authority flags.
A duplicate matching checkpoint MUST NOT request new signing or approval.

Initial support covers Settled/RefundConfirmed SDK outcomes. Full owned-wallet
refund/UnreleasedAborted/CancelConfirmed matrices, pending-without-checkpoint
explicit retry/recovery, post-release reorg protection and actual inventory UI
remain required Phase 8 work; this subtask MUST NOT be labelled Phase 8 completion.
