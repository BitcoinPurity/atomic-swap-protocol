# Browser private receipt proposal transport

REQ-006 / TASK-009, experimental v1. This sends advisory RECEIPT_PROPOSE claims.
It MUST NOT create/renew private proposals, grant public consent/signatures/publication,
change inventory or authorize funds. The existing frozen shared-wire encoding applies.

## Default-off grant and exact sender

BrowserReceiptProposalPublisher.publish(action_id,local_identity_key,relay_urls,options)
MUST require an independent send_receipt_proposals callback returning exactly true.
Omission, false, nonboolean return or revocation MUST suppress network publication.
The callback MUST be captured before any external operation and rechecked before
encapsulation, encrypted CAS, each connection/PUBLISH and accepted ACK persistence.
Creation approval MUST NOT imply this grant. Caller key material MUST remain local
and MUST NOT enter the network, history or returned results.

Native validate_browser_receipt_send_permission MUST independently verify complete
local proposal/transport histories, original agreement/READY identity and exact outbox.
Only the latest local proposal may send; the signed event MUST be current, not
future-dated, and byte-identical to the approved canonical original. Cold/recovery-only
state, paused watch or either leg's current observation error MUST reject. The result
contains the exact inner/accepted recipient and six false permissions; it is not a
network grant. Transport MUST NOT repeat chain settlement verification: later public
signing/publication still requires independently current two-chain proof and consent.

One fanout MUST target 1..8 distinct canonical WSS URLs (WS permitted only for loopback
tests) and use one identical PRIVATE frame/request nonce for all targets. All URLs
MUST be validated before signing or network access. Subsequent retries MAY use fresh
outer entropy without changing inner ID/signature/expiry. The latest acknowledged
action MUST NOT produce a new attempt; an ongoing fanout MAY complete its remaining
configured destinations after the first successful ACK. Superseded/expired actions
MUST remain historical, never be renewed or implicitly sent.

## Durable attempt, acknowledgement and uncertainty

Before any connection/PUBLISH, BrowserWriter.stageReceiptSendAttempt MUST atomically
append one encrypted receipt_send_attempts record under the actual held writer CAS:
{format:'purity-browser-receipt-send-attempt-v1',action_id,request_id,relay_urls,
 outer_json,started_at_utc,prepared_at_utc,source_revision,source_epoch}.
The request nonce MUST equal the outer signed envelope nonce. The outer MUST use frozen purity-wire/1 PRIVATE. Its author,
network, recipient mailbox/key ID and exact inner issuance/expiry MUST match the
approved local event/accepted contact. First bytes MUST remain immutable. At most
128 fanout attempts may be retained; overflow MUST reject without sending.

The sender MUST use bounded HELLO/WELCOME/PUBLISH/ACK exchange, reject
non-string/oversized (>8192 UTF-8 bytes) control frames, unsupported
versions, missing mailbox capability and packet size above negotiated frame_bytes.
A monotonic elapsed budget (1..60000ms, default 10000ms) and nondecreasing canonical
UTC MUST cover the whole fanout; cancellation/owner loss MUST stop new publication.
Before PUBLISH, the sender MUST recheck current Native identity/expiry/latest action
and exact recipient, and recheck the independent grant.

BrowserWriter.stageReceiptSendDelivery MUST append only one per request/relay result:
{format:'purity-browser-receipt-send-delivery-v1',action_id,request_id,relay_url,
 status,code,ack_json,observed_at_utc,source_revision,source_epoch}.
At most 1024 records may be retained. accepted/rejected MUST retain the exact parsed
relay ACK bytes; type, request ID, outer event ID, accepted boolean and code MUST
match. accepted additionally MUST pass current latest-event/active/grant checks;
only it may acknowledge the existing action in the same encrypted transaction.
Unknown/malformed ACK, connection failure, deadline or revoked grant MUST retain
uncertainty with status=unknown, code=TransportUnknown, ack_json=null. No status may
re-sign/renew/remove an action. Idempotent replay may not change an existing result.
A relay ACK is a transport claim, not peer reception, settlement or public consent.

Attempt storage failure MUST stop before transport. Delivery storage failure MUST
leave the durable attempt and unacknowledged uncertainty; it MUST NOT claim successful
persistence. A crash after network send MUST retain the original approved inner and
attempt. Restart/import MUST remain isolated and MUST NOT retry automatically.
New explicitly granted attempts while active MAY reuse the exact current inner.

## Independent history and boundaries

Native local history MUST verify ordered unique attempts, bounded URL sets, wire
signatures/contact metadata, issuance/expiry, counters/epochs/time and exact ACK
references. Accepted historical results MUST bind the latest proposal at their
source revision and validate at original reception UTC. Each acknowledged action
MUST have a corresponding retained accepted ACK. Runtime aliases/orphan families,
ordinary commit injection/history edits/ACK changes MUST reject. Protected decrypt
and complete Native settlement/cancellation source binding MUST invoke these rules.

Stored outbound ciphertext cannot be independently reopened without the recipient's
private key. History verifies signed outer metadata and references, not hidden inner
ciphertext equivalence; the trusted local reference encapsulator seals the exact
Native-approved inner. Stored ACK bytes do not cryptographically authenticate a
relay operator or reconstruct its TLS session. These explicit limits MUST NOT be
presented as chain proof, external storage antirollback or funds permission.

Root state/control/watch/risk pauses, original private approvals and unrelated outbox
entries MUST remain unchanged. This operation MUST not activate receipt intake or
public publication. Full browser recovery, actual Core swaps, normal TLS and the
complete Phase 7 gate remain separately verified requirements.


## Wallet source guard and acknowledged endpoint reporting

The reference publisher MAY receive an asynchronous sourceGuard from a protected wallet adapter. It MUST capture this callback and await it before encapsulation, attempt staging, each connection, PUBLISH and delivery staging. The protected journal transport MUST await it before source validation and after encryption before CAS, and after commit. A late failure retains the last committed state and rejects the caller; it MUST NOT fabricate a persisted delivery.

When the action is already acknowledged, the publisher MUST report already_acknowledged only for requested endpoints with actual historical accepted deliveries. Requested endpoints without such evidence MUST remain unknown; no network retry or new attempt is implied. This clarifies endpoint reporting without changing the one-ACK action acknowledgement rule.
