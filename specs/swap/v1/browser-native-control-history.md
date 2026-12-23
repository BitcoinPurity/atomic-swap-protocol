# Native browser control and recovery history (experimental regtest v1)

REQ-006 / TASK-009. This shared history validation is a prerequisite to complete
source composition, not a recovery permission or authenticated chain proof.

## Interface

`validate_browser_control_history(snapshot_json, journal_revision, writer_epoch)`
MUST parse the complete six-field browser snapshot with the shared strict archive
parser (8 MiB limit, duplicate-key/depth rejection). Revision MUST be canonical
u64 decimal in 0..1048575; epoch MUST be canonical decimal in 1..1048575. Revision
zero permits the original unmodified unfunded journal, not an approval history.
Private material and runtime MUST be objects; outbox MUST be an array.
Origin/authorizations MUST reside only in private material; control/watch/pause/
resume and confirmation-loss/risk-round metadata MUST reside only in runtime.
Misplaced copies MUST fail even if the correct originals remain. The original
signed context MUST validate through the shared agreement verifier. Local author
MUST be exactly one agreed party, with the derived Initiator/Participant role.

The eight-field root state MUST retain the existing role and seven boolean flags.
Present runtime control MUST pass `BrowserSwapState::recover` unchanged, including
exact control schema, original accept identity, original role/state invariants and
false stored permissions. Root/control flags except recovery_only MUST agree;
a true control recovery_only MUST NOT be cleared by root metadata. A missing
control MAY exist only while every flag except recovery_only is false. Existing
ordinary recovery still returns an isolated state; this history API MUST NOT call
an authorized restore or reactivate it.

## Origin and complete authorization history

Present recovery_origin MUST have exactly format/source_revision/source_epoch/
state_digest; format MUST be purity-browser-recovery-origin-v1, digest lowercase
32-byte hex, source revision <= current revision and positive source epoch <=
current epoch. Released funding MUST require source revision < current revision.
Null origin MUST NOT stand in for this object. An isolated root MUST have origin.
Authorization history MUST NOT exist without origin. An active root with origin
MUST retain its authorization history. A present history MUST have 1..128 records.

Every record MUST independently pass the existing ordinary or watch Native
validator, including exact schemas, original context/party/roles, historical
review/risk, deadlines, tagged commitment, BIP340 identity and both ECDSA key
proofs. Every record origin MUST equal the retained origin. Review revision MUST
be positive and < current revision, strictly increasing across all kinds; review
epoch MUST be positive, <= current epoch and nondecreasing. Commitment contexts
and body nonces MUST both be unique across the whole history. Previously preserved
true READY/watch/funding/secret-exposure flags MUST NOT be forgotten by root state.
A zero-revision origin after funding MUST be supported by at least one valid
unfunded authorization for that exact origin. A mere hex digest is insufficient.

These signatures attest to recorded local authorization. They do not reconstruct
an omitted original predecessor snapshot, prove external storage freshness, or
establish current chain facts. Missing predecessor bytes MUST NOT be fabricated.
Current money approval, key ownership and chain proof checks remain mandatory.

## Current watch and resume references

A present watch MUST pass the same shared watch snapshot schema/asset/script,
output/spend and discovery checks as saved watch approvals, with paused accepted
only as an exact boolean. Historical approval validators MUST still require
paused == true. This shared shape check MUST NOT authenticate omitted headers.
Present pause history MUST contain at most 24 exact reason/leg/round/UTC/tip
records, using the same nine browser reason kinds and leg constraints; repeated
(reason,leg), noncanonical integers or malformed optional tip hashes MUST fail.
Confirmation-loss metadata MUST be boolean; a retained risk round MUST NOT exceed
the current watch round, and requires a watch.

A present watch_resume_context MUST be lowercase 32-byte hex, identify the latest
watch authorization in the complete mixed history, and require current watch round
strictly greater than its preserved round. Current pause causes MUST retain the
entire exact historical cause prefix. The API MUST NOT turn this reference into
a claim of current funded-watch risk resolution or remove a later pause.

## Result and remaining composition

Result format MUST be purity-browser-native-control-history-v1. It MUST contain
only trade/agreement/local-author/role identity, current revision/epoch,
origin_present, decimal authorization_count/watch_authorization_count,
watch_resume_context (null when absent), history_digest and six false permissions:
funds_authorized, broadcast_authorized, secret_exposure_authorized,
recovery_reactivated, inventory_release_authorized, receipt_authorized.

Digest MUST be tagged_hash("Purity/BrowserControlHistory/v1", JCS({snapshot,
journal_revision, writer_epoch})). No raw transactions, secrets or signatures MAY
be returned. The API MUST perform no IO, signing, writes or broadcasting. Unrelated
family fields are preserved in the commitment, not allowlisted or validated by
this component. Funding/fees/refunds/reveals/public-knowledge/PRIVATE transport,
terminal/inventory/negotiation semantics and complete-source composition MUST be
independently checked before full recovery approval.
