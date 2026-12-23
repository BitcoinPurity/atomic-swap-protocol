# Browser local private receipt proposal creation

REQ-006 / TASK-009, experimental regtest v1. This applies the frozen local private
RECEIPT_PROPOSE rules to the browser. It does not authorize public receipt signatures,
public disclosure/publication, inventory changes or funds. Sending requires the independent grant and protected operation defined in
[browser receipt transport](browser-receipt-transport.md).

## Current Native gate and signer boundary

BrowserSettlementReview.local_receipt_proposal_request(snapshot,nonce,lifetime,now)
MUST require the complete bound original journal source and currently verified two
confirmed redeem branches, with independently checked supplied historical paths.
The snapshot MUST hash to the bound LocalRecoveryState commitment. Local identity,
trade/agreement, original READY/watch, active state and an unpaused watch MUST match.
Any recovery-only source MUST reject creation. Lifetime MUST be canonical integer
UTC seconds in 1..3600; nonce MUST be lowercase 32-byte hex from local CSPRNG.

The returned purity-browser-local-receipt-request-v1 contains the current Native
proof and an unsigned frozen shared-wire purity-swap/1 RECEIPT_PROPOSE envelope.
Its gross amounts, original price, chain settlement positions/MTPs, receipt ID,
identity and network are derived from the actual review, never caller claims.
The existing proof's six action permissions MUST remain false. Preview is not
consent and MUST NOT create a signature, journal record or outbox action.

A signer MUST receive the explicit private-receipt-proposal purpose, original
signed context and exact unsigned event. It MUST verify author ownership and
purpose/domain/body before signing. It MUST NOT receive any swap secret, wallet
private key or mutable journal. The product MUST NOT call it without an independent
strict boolean approval for the candidate body/lifetime. Public privacy consent
MUST NOT be inferred from this private approval.

verify_local_receipt_proposal(snapshot,request,signed_event,now) MUST rederive
current proof and exact unsigned envelope, verify BIP340/current wire validity
with zero future tolerance, and reject any signer modification. The receipt body,
receipt ID, both tips, identity, network, journal revision/epoch and state/source
digests MUST match the approved request. Observation UTC MAY advance within both
the original request validity and the fresh review/source validity; the body/tips
and durable source MUST NOT change. Issuance UTC MUST be no later than validation
UTC and within the original current proof window. No expiry renewal is permitted.

## Protected browser transaction

BrowserWriter.stageLocalReceiptProposal(options) MUST run under the original held
writer, with independent chain backends/policy, an explicit lifetime, approve and
signer callbacks. A 30-second monotonic elapsed/UTC operation bound and abort/scope
checks MUST cover all callbacks, proofs, encryption and strict CAS. It MUST obtain
current Native candidate evidence before approval, independently re-read both
chains after approval and after signer output, then repeat verification after
encryption and before storage. Changed body, either tip, epoch/revision or snapshot
MUST reject. Denial, storage failure or cancellation before CAS MUST leave the
original encrypted journal unchanged. Owner/scope checks MUST continue after CAS;
a failure after a completed write MUST NOT be reported as a rolled-back write.

Creation MUST atomically append one local private record and exactly one
RECEIPT_PROPOSE action, preserving all state/watch/risk pauses and earlier actions.
The action ID is event_id + ':RECEIPT_PROPOSE'; payload is exactly
{inner_event_json:event_json}, acknowledged=false. Ordinary create/commit MUST NOT
inject/change/delete history or create/acknowledge such actions.

local_receipt_proposals MUST be an append-only bounded 1..32 array of records:
{format:'purity-browser-local-receipt-proposal-v1',event_json,approved_at_utc,
 first_tip,second_tip,state_digest,source_digest,source_revision,source_epoch}.
Event JSON MUST be canonical signed shared-wire JSON. approved_at_utc is the
effective post-approval issuance UTC and MUST equal created_at. Source revisions
MUST strictly increase below the current journal revision; epochs and issuance UTC
MUST be nondecreasing and bounded by the current epoch. The latest same-body event
MUST be reused without new approval/signature/history/action or expiry renewal,
even if expired, after current proof/identity gates. Capacity MUST not prohibit
this idempotent reuse. A different body requires new approval/signature/record.

validate_browser_local_receipt_history MUST independently reverify the original
context/READY/control/PRIVATE histories, local signatures at issuance UTC, exact
schemas/counters/chronology, unique IDs, signed lifetime and exact matching outbox.
Its result is a hash/count/identity summary with all six permissions false. It
MUST reject orphan actions and runtime aliases of private history. Protected decrypt
and complete Native settlement/cancellation sources MUST invoke it. Current browser
creation leaves actions unacknowledged; the independent transport contract MUST
verify persisted attempts/ACK before admitting acknowledged actions.
Stored signed claims/tip digests do not reconstruct historical chain verification,
prove external antirollback or imply approval to transmit.

Recovery imports MUST retain authenticated history and original expiry, remain
isolated, and MUST NOT create proposals or activate transmission. Cold same-body
reuse MUST also reject. Existing protected observation and funds recovery remain
independent. This subtask supplies no automatic relay send/public signature/UI.
