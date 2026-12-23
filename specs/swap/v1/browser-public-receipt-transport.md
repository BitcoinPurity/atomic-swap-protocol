# Browser protected public receipt relay dispatch

REQ-006 / TASK-009, experimental v1. Publication consent and signed queue creation
remain [independent](browser-public-receipt-publication.md). This sender transports
only the original queued purity-order/1 TRADE_RECEIPT. It MUST NOT sign, renew expiry,
change inventory, authorize funds or activate recovered actions.

## Sender and current gates

BrowserPublicReceiptPublisher takes the original held BrowserWriter, Native verifier,
explicit first/second chain backends and a copied risk policy. publish(action_id,
relay_urls,{send_public_receipts,signal?}) MUST require an independent strict boolean
send_public_receipts callback, default off, continuously rechecked. Private sending,
signature consent and publication consent MUST NOT imply this grant. It MUST reject
concurrent invocation, cold/recovery-only or paused state. An acknowledged action MAY
return already_acknowledged without any network operation or action reactivation.

Endpoints MUST be 1..4 unique canonical URLs. Deployed endpoints MUST use WSS with
ordinary browser certificate validation. Only loopback WS is permitted for local
fixtures. Credentials, query/fragment, unsupported schemes and noncanonical endpoints
MUST reject. Each relay connection MUST negotiate HELLO/WELCOME v1 and advertised frame
limits before the final gate. Incoming control frames
MUST be at most 8192 UTF-8 bytes and pass the existing strict Native control parser.

Before sending anything, the writer MUST persist a protected fanout attempt using
fresh complete current dual-chain receipt proof. All original signature, publication,
control and peer histories and original identity MUST be independently checked. After
attempt encryption and before CAS it MUST repeat the same proof/source/body/tips and
retain the original proof window. No socket MUST be opened if this storage fails.

After each WELCOME, reviewPublicReceiptDispatch MUST obtain fresh complete evidence
on both chains, with identical original signed body/event and both tips from the
attempt's initial gate. Source/revision changes caused by the sender's own protected
attempt/outcome are expected; other revision changes MUST reject. The same original
writer/epoch MUST remain held. Current Native evidence, its UTC/freshness bounds,
signed-event expiry, strict grant and monotonic deadline MUST be checked after RPC
responses and immediately before PUBLISH. A failed gate MUST stop subsequent sends.

Each relay connection's network budget MUST be the smaller of 3000 milliseconds and
original lifetime remaining; configured timeout MAY be lower, MUST NOT be higher. Preparation and result persistence MUST retain their independent 30-second
operation bounds; the sender MUST also have a 30-second overall scope. This is
not a single three-second preparation/fanout/persistence budget. Monotonic elapsed
and canonical nondecreasing UTC MUST be checked throughout. Reaching the signed
expiry MUST reject even if the previous Native proof was valid and no async yield
occurred. A synchronous computation/RPC cannot be preempted by an async timer;
checks after return MUST prevent late PUBLISH. A wall-clock completion within three
seconds is not guaranteed when such a call blocks. Browser suspension MUST NOT renew
any window. Only this exact event is sent, unchanged across endpoints and retries.

## Atomic attempt and outcome records

private_material.public_receipt_send_attempts MUST be append-only, bounded to 1..128:
{format:'purity-browser-public-receipt-send-attempt-v1',action_id,request_id,
 relay_urls,event_json,proof,started_at_utc,prepared_at_utc,source_revision,source_epoch}.
request_id is fresh random lowercase 32-byte hex, distinct per attempt. event_json is
the canonical original signed event, not a new outer event. The original current
Native proof MUST bind this journal's identity, body, counters, source/state hashes,
both tips and UTC window with all six permissions false. Attempt preparation MUST
use the latest current pending event/publication; it MUST NOT proceed after ACK.

private_material.public_receipt_send_outcomes MUST be append-only, bounded to 1..128:
{format:'purity-browser-public-receipt-send-outcome-v1',action_id,request_id,results,
 completed,proof,observed_at_utc,source_revision,source_epoch}.
Each result is exactly {relay_url,status,code,ack_json}, in configured endpoint order.
status is accepted/rejected/unknown. Unknown MUST use TransportUnknown and null ACK.
Accepted/rejected MUST retain an exact valid ACK with type ACK, matching original
request_id/event_id, matching boolean accepted and code. An ACK is an unauthenticated
relay transport claim, not peer reception, settlement, human consent or funds proof.

completed=true MUST have results for every endpoint and a newly reverified bound
current dispatch proof, checked again after encryption and before CAS. Only this
outcome and at least one accepted result MAY atomically acknowledge the exact action.
All-negative completed outcomes MUST preserve the pending action. If a later chain,
risk, expiry, grant or writer gate fails, completed MUST be false even if earlier
relays accepted. Such an interrupted outcome MUST have null proof, retain the observed
result prefix (possibly empty), and MUST NOT acknowledge. Published bytes cannot be
recalled. Facts MAY be saved after withdrawal without granting further sending;
writer loss/storage failure instead leaves an unresolved durable attempt.

prepare_browser_public_receipt_interrupted_outcome MUST reject completed=true.
Only a bound BrowserSettlementReview.prepare_public_receipt_send_outcome with current
complete proof can prepare completed=true. Writer stagePublicReceiptSendAttempt and
stagePublicReceiptSendOutcome MUST use encrypted strict CAS, original held scope and
independent Native history checks. Pre-CAS failure MUST preserve previous data;
post-CAS failure MUST NOT be described as rollback. Ordinary commits MUST NOT inject,
edit or delete either history or acknowledge the action. No generic funds callback
MAY dispatch public receipts.

## History and recovery

Native publication/signature history and full source/decrypt validation MUST verify
both transport histories. Fields/counters/UTC MUST be canonical; revisions strictly
increase below current revision, epochs/time MUST be ordered and bounded. An outcome
MUST reference one earlier attempt under the same original writer epoch, with exact
original event/endpoint order. Request IDs and outcomes MUST be unique. Completed
proof MUST bind the event at its recorded UTC/source counters. Orphan records,
runtime aliases, unsupported ACKs, fabricated completion and later attempts after
acknowledgment MUST reject. Only verified completed positive outcomes justify ACK.

Saved proofs/hashes are retained commitments, not reconstructed historical chain
proofs, independent storage antirollback or authenticated relay statements. Restore
MUST preserve exact signatures/queue/attempts/outcomes/ACKs while remaining isolated.
It MUST NOT resume sending automatically. Unknown/rejected retries require a new
explicit publish invocation and grant, with a fresh transport request ID but the
unchanged original event/signature/expiry. Expired events MUST NOT be retried.
Public peer signature intake, full pair/index handling, deployed TLS and complete
Phase 7 acceptance remain separate requirements.
