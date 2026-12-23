# Browser independent public receipt publication queue

REQ-006 / TASK-009, experimental v1. This contract implements publication authorization
and durable queueing. Network dispatch and relay ACK persistence are defined by the
[independent protected sender](browser-public-receipt-transport.md); this operation does not provide
public peer intake or inventory/funds authorization. Frozen purity-order/1 receipt
encoding and the shared public dispatch requirements remain unchanged.

## Current proof and separate consent

BrowserSettlementReview.public_receipt_publication_request(snapshot,now) MUST require
complete bound original journal sources, current confirmed redeem evidence on both
chains, the original local READY identity, and active unpaused non-recovery state.
The latest retained local public TRADE_RECEIPT MUST be unexpired at current UTC and
its payload MUST equal the independently derived receipt_id/receipt_body exactly.
It MUST be the original canonical event, with unchanged ID, signature, nonce and
expiry. Private proposal approval/transport and public-signature consent MUST NOT
supply publication consent. Proof permissions MUST remain all false.

The request purity-browser-public-receipt-publication-request-v1 contains exactly
{format,proof,event_json,reused}. For a new queue, independent strict boolean approval
MUST cover operation AUTHORIZE_PUBLIC_RECEIPT_PUBLICATION, that proof and exact
canonical event_json. False returns no change; all nonboolean results MUST reject.
The writer MUST independently reread both chains after approval and encryption,
keeping body, both tips, identity/network, source/state hashes, revision and epoch
unchanged. The initial consent proof's checked_at_utc/expires_at_utc window MUST
remain effective through CAS. Fresh observations MUST NOT renew that window. Native
prepare_public_receipt_publication MUST compare all original request fields, enforce
its UTC bounds and reject an expiry beyond the fresh Native proof's expiry.

## Protected atomic persistence

BrowserWriter.stagePublicReceiptPublication operates under the original held writer,
with explicitly supplied backends/policy/approval and a 30-second monotonic and UTC
operation bound. Abort, withdrawal, clock rollback, changed journal/body/tip or an
expired proof MUST reject. Encryption and strict CAS MUST preserve all previous
history, state/control/watch/risk and public signatures. No signing callback is used.
Before successful CAS, denial or storage failure MUST leave the original encrypted
journal unchanged. A failure after CAS MUST NOT be claimed as a rollback.

A new queue MUST append exactly one encrypted public_receipt_publications record:
{format:'purity-browser-public-receipt-publication-v1',event_id,authorized_at_utc,
 first_tip,second_tip,state_digest,source_digest,source_revision,source_epoch}.
The array MUST be append-only and bounded to 1..32 records. IDs/tips/digests are
lowercase 32-byte hex; all UTC/counters are canonical unsigned decimal strings.
Revisions MUST strictly increase below the current revision, epochs MUST be
nondecreasing and no greater than current epoch, and authorization UTC MUST be
nondecreasing. Authorization MUST follow the selected signature's consent and source
revision/epoch. The selected event MUST be the latest available at that revision and
valid at authorization UTC. Queue IDs MUST be unique.

That same CAS MUST enqueue exactly
{action_id:event_id,kind:'TRADE_RECEIPT',payload:{type:'TRADE_RECEIPT',event},
 acknowledged:false} using the original signed object. Existing outbox entries MUST
remain unchanged. Ordinary create/commit MUST NOT inject/edit/delete queue history,
create public actions or change their acknowledgment. Runtime aliases, missing or
orphan actions, changed payloads, invalid counters and ACK=true without a validated
completed positive protected sender outcome MUST reject. Queue creation cannot itself
provide that transport evidence or acknowledge an action.

Same-event reuse MUST return the retained record with no approval, new record,
signature, expiry renewal or action reactivation. It still requires current proof,
active state and the unexpired original event. Capacity MUST NOT prevent valid reuse.

## Native history, source and recovery boundaries

validate_browser_public_receipt_publication_history MUST reverify retained public
signature/peer/control history and every queue/action linkage. It returns identity,
role/counters/count, a full snapshot-and-counter history digest under
Purity/BrowserPublicReceiptPublicationHistory/v1, and six false permissions. Signature
history MUST delegate queue/action validation; complete Native sources and protected
decrypt MUST invoke these checks. Retained hashes are commitments, not reconstructed
historical chain proofs, independent antirollback or evidence of actual human consent
on another compromised client.

Restore/import MUST retain original records/signatures/actions without activation.
Cold journals MUST reject queue creation and reuse, without changing preserved data.
Fresh-context encrypted import MUST preserve the original journal namespace binding.

BrowserSettlementReview.public_receipt_dispatch_request is a read-only foundation.
It MUST require fresh complete dual-chain proof equal to the original signed body,
the latest publication and latest local signature, and its exact pending action. It
returns the original event and current proof, never a signature, network capability
or funds grant. Protected sender methods remain separate from this queue operation.
Network dispatch MUST satisfy the shared spec's per-relay HELLO/WELCOME,
post-handshake tip/time gates, bounded waits, exact ACK and retry/recovery semantics.
