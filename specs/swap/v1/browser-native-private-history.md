# Native PRIVATE and terminal history (experimental regtest v1)

REQ-006 / TASK-009. This independent recorded-history component is required for
complete source composition. It MUST NOT grant funds, storage freshness or
recovery authority. The existing unreleased-inventory helper remains unchanged.

## API, identity and original messages

`validate_browser_private_history(snapshot_json, journal_revision, writer_epoch)`
MUST use the shared strict archive parser (8 MiB, duplicate-key/depth limits) and
exact six-field browser snapshot. Revision MUST be canonical decimal in
0..1048575; epoch MUST be canonical decimal in 1..1048575. Private material/runtime
MUST be objects; outbox MUST be an array with <=1024 entries and unique string
action IDs. Unknown/shadowed action lookup MUST return a controlled data error,
never an unchecked map-index panic. Original signed
context/agreement, local actor and Initiator/Participant role MUST be validated.
The exact eight-field root state MUST have boolean flags; a present saved control
MUST pass ordinary Native recover. Root and control flags except recovery_only
MUST agree; true control isolation MUST NOT be cleared in root. Missing control
MAY exist only before every action flag is set.

Each saved local/peer READY MUST be verified at its original created_at, including
signature and original agreement/party/role rules. Presence MUST agree with the
corresponding root flag. Each local READY MUST have exactly one original READY
outbox action. Historical expiry MUST NOT be renewed or interpreted as new
publication permission.

A present local_funding_notice MUST have exactly format, inner_event_json and
prepared_at_utc; format MUST be purity-browser-local-funding-notice-v1. Native
MUST validate its signed message at the retained prepared UTC, require local
funder role/leg and vout zero, reconstruct the original frozen funding request
and signatures, and bind txid/exact signed bytes and original READY pair. READY,
peer_READY, watch and funding flags MUST all be true. Notice creation MUST NOT
precede funding freeze; prepared UTC MUST NOT precede message creation. Exactly
one FUNDING_NOTICE outbox action MUST retain the original inner JSON bytes.
This validates a notice commitment, not broadcast, confirmation or chain facts.

## Ordinary outgoing publication

Private material private_relay_attempt_<request_id> records MUST number <=128.
Every suffix/request_id MUST be identical lowercase 32-byte hex. Records MUST
have exactly format/action_id/request_id/relay_url/outer_json/started_at_utc;
format MUST be purity-browser-private-send-v1. Each action MUST be one of the
original READY/FUNDING_NOTICE actions with exact action ID, kind, one-field
inner_event_json payload and boolean acknowledgement. Orphan or extra relevant
outbox actions MUST fail. All message JSON strings MUST be <=32768 bytes.

Native MUST verify the signed PRIVATE outer at recorded started UTC and pin
local author, original network_context, nonce == request ID, recipient mailbox/
key ID from the agreed counterparty contact, and exact original inner created_at/
expires_at. Native MUST use the existing bounded relay endpoint validator:
ASCII <=1024, no credentials/query/fragment/backslash, WSS or loopback-only WS.
The validator MUST NOT claim a live connection or complete browser URL
normalization. Funding-notice attempts MUST NOT predate local notice preparation.

Optional runtime private_relay_delivery_<request_id> MUST have exactly
status/code/observed_at_utc. Status MUST be accepted/rejected/unknown; code MUST
be printable nonspace ASCII of 1..64 bytes. Observed UTC MUST NOT precede attempt
start. Accepted MUST precede inner expiry. Each relevant outbox acknowledgement
MUST equal whether at least one retained accepted delivery refers to it. Unresolved
attempts MUST remain admissible without inventing a response. Orphan/aliased
runtime delivery keys MUST fail. New ordinary attempt start, accepted ordinary delivery, and retained peer READY
receipt MUST NOT be later than any saved signed local terminal preparation or
authenticated peer ABORT receipt. Equality remains admissible because these
records lack a shared subsecond causal counter. Negative/unknown responses and
late incoming funding notices/terminal receipts remain admissible observations;
the barrier MUST NOT discard their history. Cross-family funding termination and
other chain pauses still require their independent complete-source checks.

PRIVATE request IDs MUST be unique across both
ordinary and terminal attempt families, including correctly signed packets.

## Terminal controls, attempts and deliveries

A present terminal_controls MUST contain 1..2 keys from ABORT/ABORT_ACK. Each
record MUST have exactly format/kind/inner_event_json/prepared_at_utc/
source_revision/source_epoch. Source revision MUST be < current revision;
source epoch MUST be positive and <= current epoch. Native MUST call the original
local ABORT or ACK validator at stored prepared UTC and bind exact outbox action.
Creation MUST NOT follow preparation. ACK MUST bind the retained authenticated
peer ABORT and original local READY when applicable.

Pre-READY formats MUST be purity-browser-pre-ready-abort-v1 or
purity-browser-pre-ready-abort-ack-v1. They MUST retain isolated, completely unready/
unfunded/unexposed/unsettled state, no watch/READY runtime and only terminal outbox
kinds. Runtime keys MUST be only control and supported pre-peer-ABORT/ACK source
maps. Post-READY format MUST be purity-browser-terminal-control-v1 and retain
local READY/watch flags, paused watch, and LOCAL_ABORT or PEER_ABORT cause as
appropriate. Receipt ACK MUST NOT be treated as inventory release or funds refund.

terminal_attempts MAY be absent/empty and MUST contain <=128 exact
format/action_id/request_id/relay_url/outer_json/started_at_utc/prepared_at_utc/
source_revision/source_epoch records, with format purity-browser-terminal-attempt-v1.
Request ID MUST be lowercase 32-byte hex and unique across all attempts. Actions
and PRIVATE signatures/headers MUST bind the exact original terminal message.
Attempts MUST be valid at prepared UTC, with started <= prepared and started >=
control preparation. Source revision MUST be > control revision and < current,
strictly increasing in retained attempt order; source epoch MUST be >= control
and previous attempt epoch and <= current epoch. Epoch MUST be positive.

terminal_deliveries MAY be absent/empty and MUST not outnumber attempts. They
MUST have exactly format/action_id/request_id/status/code/observed_at_utc/
source_revision/source_epoch, format purity-browser-terminal-delivery-v1. Every
unique reference MUST identify its exact attempt/action. Status/code rules MUST
match ordinary deliveries. Observed UTC MUST be >= attempt preparation, source
revision > attempt and < current and strictly increasing in retained delivery
order, source epoch == attempt epoch and <= current. Accepted MUST revalidate
the original terminal message at observed UTC. Terminal acknowledgement MUST
exactly equal retained accepted delivery existence. Missing/partial responses
MUST be preserved, not inferred. Controls are mandatory for terminal records.

## Incoming HPKE and retained source evidence

Supported private-material records and runtime source maps are:

| Record | Source map | Native open/binding |
| --- | --- | --- |
| private_peer_ready | private_ready_sources | peer READY |
| private_peer_funding_notice | private_funding_notice_sources | peer FUNDING_NOTICE |
| private_peer_abort | private_abort_sources | post-READY peer ABORT |
| pre_ready_peer_abort | pre_ready_abort_sources | pre-READY peer ABORT |
| private_peer_abort_ack | private_abort_ack_sources | peer ACK, pre/post format |

Every present record MUST be independently reopened at received_at_utc using
retained local negotiation_keys.encryption_key_hex. The original HPKE info/AAD,
outer and inner signatures, author/contact and message/version validation MUST
remain those of shared wire and the original Native intake APIs. Missing keys
MUST fail for retained incoming ciphertext; an empty incoming history MUST NOT
require an encryption key. No keys or plaintext MAY be returned.

Record fields MUST exactly equal the appropriate Native-open result fields plus
outer_event_json/first_source/received_at_utc, with source_revision/source_epoch
only for pre-READY ABORT and all peer ACK records. Canonical inner JSON semantic
value and every other metadata value MUST match. Regular peer READY MUST equal
the saved original peer_READY and root flag. Peer notice MUST bind peer leg and
every already-pinned READY, including the local READY. Post-READY peer ABORT MUST
postdate ACCEPT and retain local READY and PEER_ABORT pause cause. Pre records
MUST obey the completely unready state rules. Protected record source revision
MUST be < current and epoch positive <= current. Peer ACK source revision MUST
be > local ABORT source revision and epoch >= that original epoch.

first_source MUST have exactly relay_url/subscription_id/cursor; identifiers MUST
be printable nonspace ASCII of 1..64 and 1..128 bytes. Source maps MUST contain
1..8 endpoints, including first_source relay. Each progress MUST have exactly
subscription_id/cursor/inner_event_id/outer_event_id/observed_at_utc; endpoint and
identifier rules MUST match first_source, outer ID MUST be lowercase 32-byte hex,
inner ID MUST match reopened original message and observed UTC >= first receipt.
If first relay/subscription/cursor still identify the same retained position,
its outer ID MUST equal the original authenticated outer. Other reencrypted
copies may legitimately have distinct IDs. Source maps without records MUST fail.
Known families in wrong sections and unsupported peer/source/terminal family
names MUST fail even when correct originals remain. Missing source maps and
orphan local notices without retained READY MUST return controlled data errors,
never unchecked map-index panics.

Only the retained original incoming ciphertext can be authenticated. Alternative
progress entries omit their raw ciphertext; they remain bounded local relay
observations. Outgoing outer signatures pin original public headers but cannot
cryptographically prove ciphertext equals outbox plaintext without absent sender
encapsulation state or counterparty private keys. Production MUST NOT request
counterparty keys to fill this gap. Test-only independent HPKE checks use public
fixture keys; they MUST NOT be described as a production Native capability.

## Commitment and remaining security boundary

Result format MUST be purity-browser-native-private-history-v1, with identity,
current revision/epoch, decimal counts send_attempt_count/send_delivery_count/
terminal_count/terminal_attempt_count/terminal_delivery_count/peer_record_count,
history_digest and six false permissions: funds_authorized, broadcast_authorized,
secret_exposure_authorized, recovery_reactivated, inventory_release_authorized,
receipt_authorized. Digest MUST be tagged_hash("Purity/BrowserPrivateHistory/v1",
JCS({snapshot, journal_revision, writer_epoch})). The API MUST perform no IO,
signing, writes, broadcasting or reactivation. Historical UTC metadata does not
establish fresh wallclock time. Origin/authentication, complete other family
semantics, current chains, held-writer, independent approvals and external
antirollback MUST still be checked before full source authorization.
