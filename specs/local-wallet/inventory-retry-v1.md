# Explicit owned wallet inventory retry v1

`retryInventory({approveRetry,approveSigning,approveResolution})` is the dedicated
inventory bookkeeping recovery path for an authenticated prepared wallet intent
whose currently held genuine SDK writer has no inventory checkpoint. The absence
is an exact current local record observation under its writer lease, not a claim
about chain absence or globally latest state. Existing checkpoint decisions MUST
use reconciliation/duplicate handling and MUST NOT be re-signed.

The original created origin, bound maker fill, parent/order, exact original maker
ledger, current wallet and SDK snapshot/revision/epoch MUST remain authenticated.
The old reservation/fence MUST remain. Original retained parameters MUST be used;
no caller-selected weaker policy is accepted. Cold quarantine MAY remain during
this dedicated inventory operation; it MUST NOT be cleared or converted into
funds/trading permissions. Other prepared controls and uncertain signature intents
MUST refuse retry. All callbacks MUST be captured before asynchronous work.

Before signing, retry MUST obtain a new Native source-bound dual-chain settlement
review, require the original outcome, and request independent RETRY_INVENTORY
approval bound to session, old context, new random nonce, current journal revision,
writer epoch and the operation's original UTC deadline. Refusal/expiry/cancellation
MUST leave the current marker and existing signatures unchanged. Accepted retry
MUST strictly persist an encrypted local retry intent before new ownership signing.
A failed retry-intent write MUST prevent all new signatures and SDK writes.

The ordinary SDK approval pipeline MUST then derive a new body/nonce from new
full history/chain review, and obtain separate SIGN_INVENTORY_OWNERSHIP and
RESOLVE_INVENTORY approvals. Previous signatures MUST NOT be reused, erased or
represented as new. The original 30-second UTC/monotonic/real-time budget and SDK
shorter deadline rules apply to the complete retry operation.

Only after resolution approval may the wallet replace its current prepared marker.
The replacement MUST share one strict compare-and-set transaction with append-only
archives of the predecessor (if not already archived) and the new prepared record.
The archive route is `inventory-attempt/<wallet>/<session>/<body nonce>` and uses
wallet accept AES-GCM AAD with format purity-local-wallet-inventory-attempt-v1 and
trade/nonce route. Each archive envelope is exactly {record,previous_context}; the root has null
predecessor and each replacement references the previous context. Authentication
MUST require one complete nonbranching acyclic chain, the current marker as its
unique leaf, unchanged original ledger/policy, and retained signed ownership plus
a retry approval for every edge at its bound revision/epoch. Archive records MUST
remain prepared snapshots, even after the
current marker completes. Existing archives MUST NOT be overwritten or truncated.
The current body/context MUST be the archive chain's unique leaf once archives
exist. If retained attempts/retry intents exist but the current marker is missing,
both current history and parent ledger reads MUST fail; they MUST NOT infer a new
unresolved-free trade. Parent Accept replay MUST authenticate corresponding
inventory records even if the marker is absent from a prefix scan.

An SDK paired failure after replacement MUST retain the new prepared marker and
all previous attempts/approvals/signatures. Matching successful SDK checkpoint
still requires the existing strict wallet ledger writeback; post-checkpoint wallet
failure uses original reconciliation. Retry MUST NOT clear the fence in an
intermediate step, grant funds/broadcast/secret exposure/receipt authority or claim
cross-database atomicity. At most 32 signature, attempt and retry rows per fill
are supported; exhaustion MUST stop rather than prune uncertainty/history.

`getInventoryResolutionAttempts(session)` MUST authenticate/decrypt and Native
reconstruct each immutable record, recompute the context and recheck ciphertext
sources. getInventoryRetryHistory(session) MUST authenticate its strict encrypted retry
intent request and previous record, including issuance/expiry (at most 30 seconds),
original context and bounded revision/epoch. Both returned histories carry all
six false authority flags. Original
getInventoryResolutionHistory remains the single current marker interface.

Full terminal/refund/partial-fill/reorg protection, complete backup/import and
actual UI integration remain required Phase 8 work. This interface alone MUST NOT
be called completion of Phase 8, independent audit or mainnet authorization.
