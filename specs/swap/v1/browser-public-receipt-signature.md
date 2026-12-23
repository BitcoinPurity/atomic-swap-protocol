# Browser voluntary public receipt signatures

REQ-006 / TASK-009, experimental v1. Public signature creation is independent of
private proposal creation/send and independent of public publication. It MUST NOT
create a network action, publish data, change inventory or authorize funds.

## Native request and consent boundary

BrowserSettlementReview.public_receipt_signature_request(snapshot,nonce,lifetime,now)
MUST require the complete current bound original journal source, actual two-confirmed-
redeem proof and supplied historical paths, original local READY identity and active
unpaused state. Lifetime MUST be canonical UTC seconds in 1..3600 and nonce MUST be
locally random lowercase 32-byte hex. Cold/recovery-only state MUST reject creation
and same-body reuse. The current proof MUST keep all six action permissions false.

For a new signature, the latest retained peer RECEIPT_PROPOSE MUST be authenticated,
currently valid, previously received, and match the independently chain-derived body
and receipt ID exactly. The signed original peer claim, private history/contact and
original transcript MUST be independently reverified. A differing latest body, stale
peer, failed chain/identity gate or missing peer MUST reject before privacy consent.

The result purity-browser-public-receipt-signature-request-v1 MUST include current
proof, reused=false, peer_proposal_id and an exact unsigned shared-wire purity-order/1
TRADE_RECEIPT with payload {receipt_id,receipt_body}. It MUST NOT use the swap event
domain or carry secret/private-key material. A new independent strict boolean privacy
consent MUST cover the exact body, selected peer and lifetime. Private approval/send
or inventory approval MUST NOT grant it. The external signer request purpose is
public-receipt-signature; it includes original signed context and exact unsigned event.
The signer MUST independently verify author ownership, purpose/domain/body before
signing. The runtime MUST verify exact signature output; modifications MUST reject.

verify_public_receipt_signature MUST independently rederive current double-chain
proof and current peer agreement after consent and signer output. Body/receipt ID,
both tips, identity/network, source/state commitments, writer/revision/epoch and peer
proposal ID MUST remain identical. The peer MUST remain current through signing and
validation. Issuance/observation UTC MAY advance within original/fresh source windows;
no signed body, nonce or expiry may be replaced or renewed. The shared signature
request verifier also applies these immutable checks to private proposal creation.

## Protected browser persistence

BrowserWriter.stagePublicReceiptSignature MUST operate in the original held writer
with separately selected chain backends/policy, lifetime, approve and signer callbacks.
It MUST re-read both chains before consent, after consent, after signer output and
after encryption before strict CAS. Snapshot/revision/epoch changes, changed body/tip,
peer replacement/expiry, nonboolean approval, abort/withdrawal and expired monotonic
30-second operation bound MUST reject. Denial or failure before CAS MUST preserve the
original encrypted journal. Owner/scope checks MUST continue after a completed CAS;
a later failure MUST NOT be described as a rolled-back write.

A successful new signature MUST append exactly one encrypted local_public_receipts
record, changing no state/control/watch/risk, previous private approvals or outbox.
The array is append-only, bounded to 1..32 records:
{format:'purity-browser-public-receipt-signature-v1',event_json,consented_at_utc,
 peer_proposal_id,first_tip,second_tip,state_digest,source_digest,source_revision,
 source_epoch}.
Consent time MUST be effective post-verification issuance UTC equal to created_at,
not the user's earlier interaction time. Source revisions MUST strictly increase
below current journal revision; epochs and consent UTC MUST be nondecreasing and
bounded by current epoch. Peer reception must precede consent; the selected peer is
the latest available at the signature source revision, valid at consent time.

The latest same-body saved signature MUST be reused byte-for-byte without new
consent/signature/history/expiry renewal, including when that signature or peer claim
has subsequently expired. Reuse still requires current chain proof/local identity
and active state. It conveys no current pair verification or publication permission.
A different body requires new peer agreement and new explicit consent/signature.
At capacity, matching-body reuse MUST remain possible.

## Independent history and recovery

validate_browser_public_receipt_signature_history MUST reverify complete retained
peer/private/control histories, original transcript/READY identity, own BIP340 event
at issuance, exact frozen domain/body and peer validity/binding at consent. It MUST
verify exact schemas/counters/chronology, unique signatures and unchanged canonical
bytes. Results contain identity/count/hash plus six false permissions, no keys.
Runtime aliases, orphan peer references, ordinary create/commit injection and public
TRADE_RECEIPT outbox injection MUST reject. Signature history MUST delegate any
public queue/action history to the [independent publication contract](browser-public-receipt-publication.md).
This signature operation MUST NOT itself create publication records/actions.

Protected decrypt and complete Native settlement/cancellation sources MUST invoke
this history verifier. Stored tip/state/source hashes do not reconstruct historical
chain evidence or establish storage antirollback/actual privacy approval on another
client. Restore/import MUST retain exact signature/consent history and original
expiry, remain isolated, and MUST NOT sign, send or activate publication. Current
live dual receipt verification still requires independent fresh chain proof and both
current exact-body signatures. A retained single signature MUST NOT establish trade
price/index finality or completed public publication.
