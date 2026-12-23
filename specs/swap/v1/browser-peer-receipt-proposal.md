# Browser protected peer receipt proposal intake

REQ-006 / TASK-009, experimental v1. RECEIPT_PROPOSE remains an optional advisory
claim. This does not verify settlement, create/sign a proposal, consent to privacy
release, publish a public receipt or change inventory/funds permissions.

Native validate_browser_peer_receipt_proposal(context,actor,local_ready,inner,now)
and open_browser_peer_receipt_proposal(context,actor,local_ready,outer,key,now) MUST
verify current signed events with zero future tolerance and bind the counterparty,
original ORDER/TAKE/ACCEPT trade/agreement/order IDs, identities, network/context,
price and gross atomic asset amounts. Local persisted READY MUST independently
match the original local identity/role at its historical issuance time; receiving
UTC MUST not precede it. The opener MUST additionally pin PRIVATE author/mailbox/
recipient key/network and HPKE to the local accepted contact. Exact outer and
canonical inner bytes/IDs MUST be retained. Claimed chain positions are NOT verified.
Results MUST have purity-browser-peer-receipt-proposal-v1, original identity/role,
inner ID/JSON, receipt ID, outer ID for opening, settlement_verified=false and all
six existing action permissions false.

BrowserWriter.acceptPeerReceiptProposal MUST be a dedicated active-writer operation.
It MUST require persisted local READY/watch obligations, original local stored
X25519 key matching the supplied key, exact current record/epoch and cancellation
checks. Cold/recovery-only state MUST reject new receipt intake; paused active state
MAY receive advisory claims without changing its pause. Ordinary commit/create MUST
NOT inject, alter, delete or reorder peer_receipt_proposals or receipt_proposal_sources.
No new outbox, origin, control/state, funding, watch, inventory or privacy permission
MAY be created by reception. Only the prepared exact claim/progress delta may change.

Private peer_receipt_proposals MUST retain 1..32 append-only records, each exact
Native opener output plus outer_event_json, first_source, received_at_utc,
source_revision and source_epoch. A current duplicate inner event MUST be idempotent
even at capacity; another relay/re-encryption MAY update bounded (1..8) runtime
receipt_proposal_sources without changing first evidence. A new body/event MAY append
until capacity; overflow MUST reject unchanged. Replay expiry MUST be checked before
idempotence. First bytes, identity, UTC, source counters and order MUST never rewrite.
An identical source/cipher replay MUST not add a revision merely because UTC advanced.

Native validate_browser_peer_receipt_history(snapshot,revision,epoch) MUST independently
reopen every first PRIVATE at original received UTC with the stored accepted key,
repeat claim/transcript/READY binding, complete control/PRIVATE history, exact schemas,
unique inner IDs, strictly increasing source revisions below current revision,
nondecreasing reception UTC/epochs and current epoch bounds. Counters are canonical
bounded decimals (revision <=1048575, epoch 1..1048575). Runtime copies of private
history and private copies of runtime sources MUST reject, including at the complete
settlement/cancellation source boundaries. Every first-source URL must remain present;
latest progress must reference retained inner IDs and plausible nondecreasing UTC.
Alternative re-encrypted raw bytes are not retained: their latest progress IDs are
transport metadata, not independently reconstructed historical ciphertext proof.
Result is purity-browser-native-peer-receipt-history-v1 with identity/counters,
counts, tagged JCS Purity/BrowserPeerReceiptHistory/v1 full snapshot commitment,
settlement_verified=false and six false permissions. It MUST contain no keys/claims.

The journal MUST encrypt the full prepared delta and write it by held-owner strict
CAS after final record/cancellation checks. Native history checks MUST run on protected
v2 decrypt and complete source binding. Storage failure/withdrawal MUST preserve the
original disk record. Close/import retains historical authenticated claims and original
expiry; it MUST not renew intake or activate signing/publication.

Watcher.pollPrivateReceiptProposals is an explicitly invoked, default-off independent
mailbox operation inside the original active watcher callback. It MUST use the bounded
existing snapshot/live receiver, preserve message-before-progress persistence and
merge/deduplicate multiple relays. Control/READY polling MUST not implicitly receive
proposals or grant receipt authority. Authenticated messages for another network
context in the same pinned peer/mailbox/key MAY be classified unrelated without
opening them; direct message openers MUST still reject mismatched context. A valid
outer signature and exact peer/mailbox/key are required for this classification.

These rules do not implement local proposal creation/send, public consent/signatures,
publication, fresh chain pair review, index finality or external storage antirollback.
Existing independent current two-chain proof and privacy/permission gates remain.
