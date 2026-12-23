# Browser peer public receipt intake and live pair review

REQ-006 / TASK-009, experimental v1. A retained public signature is an authenticated
counterparty claim, not chain settlement, privacy consent, signing, publication,
inventory or funds authority. All history/claim permissions MUST remain false.

## Native claim and subscription binding

validate_browser_peer_public_receipt(context,actor,ready,event,now) MUST verify the
current purity-order/1 TRADE_RECEIPT signature with zero future tolerance. The author
MUST be the other party of the durably signed ORDER/TAKE/ACCEPT, under the original
local READY identity/role. Trade/agreement/order IDs, both identities, context/profiles,
price and gross asset amounts MUST equal the signed original agreement. The claimed
receipt ID MUST be the canonical body hash. Invalid or expired signatures, own-author
or other identities, wrong domain/network/gross values MUST reject. Claim block/tx
positions are not verified by this function; an authentic false chain claim MAY be
retained as advisory data but MUST NOT pass a later current pair review.

browser_public_receipt_subscription(context,actor,url) derives the pinned peer and
filter={message_types:['TRADE_RECEIPT'],authors:[peer]}. filter_hash is TaggedHash
Purity/BrowserPublicReceiptFilter/v1 over JCS(filter). source_id is TaggedHash
Purity/BrowserPublicReceiptSource/v1 over JCS({relay_url,trade_id,network_context,filter}).
It MUST use the canonical approved relay URL and original trade/network. This source
namespace MUST remain distinct from private mailbox/receipt proposal progress. No
relay cursor authenticates a message or establishes settlement.

## Protected intake and exact replay

BrowserWriter.acceptPeerPublicReceipt MUST require a separate strict boolean
receive_public_receipts grant, default off, continuously rechecked in the original
held writer. It takes event_json, source, canonical now_utc, optional current clock
and scope check. Default clock is current UTC; fixtures MAY supply a controlled
clock. The effective clock MUST be canonical/nondecreasing, no earlier than supplied
receipt UTC, and stay within the original 30-second UTC/monotonic bound. The receipt
MUST remain valid after encryption and through strict CAS. No remote/private signing
key is supplied. Cold/recovery-only, missing original READY/watch, withdrawal,
revocation, quota or changed writer MUST reject. Paused observation MAY still receive
advisory claims; live pair review is separately risk-gated.

private_material.peer_public_receipts MUST be append-only and bounded to 1..32.
Each record consists of the Native purity-browser-peer-public-receipt-v1 claim
{format,trade_id,agreement_id,local_author_pubkey,peer_pubkey,local_role,event_id,
 event_json,receipt_id,settlement_verified:false,six_false_permissions} plus
{first_source,received_at_utc,source_revision,source_epoch}.
first_source is exactly {relay_url,subscription_id,cursor,filter_hash,source_id}.
event_json MUST retain the canonical original signed event without expiry renewal.
Identical event IDs MUST NOT append again, including across relays. Replay at an
identical source/position MUST be a no-op; new relay/subscription progress MAY change
without adding a claim. At capacity, valid exact replay MUST remain possible.

runtime.public_receipt_sources is a bounded (1..8) map keyed by source_id. Its value
is {relay_url,filter_hash,subscription_id,cursor,event_id,observed_at_utc}. The signed
message record and its first source progress MUST be written atomically; subsequent
progress MUST reference a retained claim. Ordinary create/commit MUST NOT inject,
edit or remove either family. State, outbox, signature/publication consent and all
other histories MUST remain unchanged. Pre-CAS failure preserves original ciphertext;
after-CAS failure MUST NOT be described as rollback.

## Independent history, source and restore

validate_browser_peer_public_receipt_history MUST reverify original transcript and
local READY/control history, every retained signature at received_at_utc, exact
Native-derived schema/identity/gross/body commitments, unique IDs and ordered bounded
source revisions/epochs/UTC. It MUST validate each filter-bound first source and
progress reference. Runtime aliases, private source copies, missing source maps,
orphan claims, changed signatures/IDs/context and invalid counters MUST reject.
The history digest is TaggedHash Purity/BrowserPeerPublicReceiptHistory/v1 over
JCS({snapshot,journal_revision,writer_epoch}). All six action flags and
settlement_verified remain false. Native signature history/full settlement sources
and protected decrypt MUST invoke these checks. Stored claims do not reconstruct
historical chain proof, authenticate relay statements or provide independent
antirollback. Import/restore retains exact claims/source progress but MUST remain
isolated and MUST NOT permit new intake, signing, sending or funds actions.

## Bounded public polling

BrowserPublicReceiptReceiver.poll(url,{receive_public_receipts,signal?}) is independent,
default off and exclusive per receiver. It MUST use HELLO/WELCOME v1 then SUBSCRIBE
with the Native pinned public filter. Only compatible snapshot support is required;
no private mailbox or decryption key is used. WSS uses ordinary certificate validation;
loopback WS is only a local fixture. Relay-negotiated permessage-deflate MAY be accepted. Snapshot/live
installation MUST precede snapshot reading under the relay's atomic boundary rules.
The browser MUST validate subscription/request IDs, boundary/epoch/sequence, duplicate
cursor/event consistency and Native frame schemas/signatures. The shared parser
MUST keep PRIVATE and public event-kind domains separate and reject duplicate fields.

A poll's scope MUST be bounded to at most 3000 milliseconds, 64 frames and 1 MiB total;
each frame MUST be at most 64 KiB, each event at most 16 KiB. Buffering by the browser
before script validation cannot be prevented here. A valid but unrelated peer trade
MAY be ignored without changing claims/progress. Storage failures MUST stop polling;
entered validation/storage MUST be drained and errors propagated even if the network
scope already ended. Each accepted message and cursor/source progression MUST commit
before the next one. Polling uses a fresh atomic subscription each time, retaining
advisory accepted-message progress rather than using it as an authoritative snapshot
boundary or reusing any private cursor. This deliberately permits replay of cached
messages; event IDs deduplicate. Loss/censorship/pruning remains a relay availability
risk, not a settlement decision.

## Saved dual-signature live review

BrowserSettlementReview.review_saved_public_receipt_pair(snapshot,now) MUST require
complete current bound dual-chain confirmed redeem evidence, original active
unpaused state/identity and independently validated own/peer histories. It selects
the latest matching-current-body receipt ID from each party's saved history, verifies
both signatures at current UTC and invokes the shared order-layer pair rules. An
expired latest match MUST fail, not fall back to an older matching signature. Both
events MUST commit exactly the independently current body/receipt ID. Wrong or
reorged chain evidence MUST reject; claims alone MUST NOT establish a live pair.

BrowserWriter.reviewSavedPublicReceiptPair takes explicit backends/policy/clock and
MUST preserve original writer/revision/epoch and a 30-second bounded scope, reject
noncanonical first clock samples, and return an immutable read-only
purity-browser-saved-public-receipt-pair-v1 proof with maker/taker event IDs. It MUST
write no record/state/outbox and keep all six permissions false. This observation
is not finality, an index, an official price oracle or inventory/funds authorization.
Complete browser/actual-chain lifecycle, production TLS and independent audit remain
separate acceptance gates.
