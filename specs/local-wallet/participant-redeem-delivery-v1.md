# Owned wallet Participant redeem delivery v1

`WalletWatchActions.dispatchParticipantRedeem(options)` MUST operate only inside
its original active Participant callback. The authenticated wallet, negotiation,
created journal origin, frozen second-leg funding and original publicly observed
secret knowledge MUST remain current. Cold, paused, recovery-only, settled or
stopped contexts MUST NOT use this ordinary interface. Protective recovery is
separate; reading history MUST NOT clear isolation.

Options are exactly `{candidate_context,max_fee_sat,fee_policy,approveDisclosure,
approve}`. Callbacks MUST be captured and values cloned before asynchronous work.
The candidate MUST be the SDK's last authenticated Participant candidate and MUST
have a matching completed owned `SIGN_HTLC_SPEND` record. Delivery MUST reuse that
signature; it MUST NOT re-sign. Caller-selected context and fee cap MUST match the
selected candidate and cover its exact fee. Original SDK validation of knowledge,
contract, target proof, node capability and fee/headroom policy remains mandatory.

Before any raw disclosure, the original Native review MUST reconstruct the same
signed transaction from the original signature and observed knowledge. Neither
approval request nor disclosure history may contain the preimage or raw witness.
`DISCLOSE_SIGNED_PARTICIPANT_REDEEM` MUST bind session/trade/agreement, first-chain
profile and endpoint, txid/wtxid, candidate context, knowledge ID, fee cap/policy,
SHA256 of the exact spend-request UTF-8 bytes, SHA256 of signed transaction bytes,
and expiry. Its flags are `secret_already_public:true` and
`service_can_broadcast:true`: even raw preflight permits the service to broadcast.
This grant does not authorize a new secret disclosure or a new signature.

Refused disclosure MUST produce no raw requests or disclosure row. Accepted
disclosure MUST be encrypted and committed with strict durability before the SDK
operation. The SDK's `BROADCAST_PARTICIPANT_REDEEM` approval is independent and
MUST bind the same candidate with a fresh review. Refusal MUST prevent raw upload.

The wallet MUST persist a separate strict attempt before each raw preflight or
broadcast. SDK attempt persistence MUST also precede upload. The wallet raw gate
MUST accept only the exact candidate bytes on the first-chain endpoint and MUST
recheck wallet/negotiation/origin/candidate/knowledge after each wallet commit and
at approval and raw boundaries. The SDK retains its own revision/epoch, proof,
preflight and broadcast checks. The two stores are not atomic; this wrapper does
not insert a wallet hook into the SDK's internal CAS. A failure after persistence
MUST retain the last committed signature, candidate, grant and attempts. Source
failure MUST prevent the next upload and refuse completion, without erasing
financial obligations. An attempt is not evidence of network delivery.

Both grants, proof and uploads MUST fit one monotonic UTC and real-time 30-second
wallet scope, additionally bounded by Native evidence expiry and cancellation.
Unknown or nonboolean grants MUST fail. Values modified after invocation MUST NOT
replace captured callbacks or policy. No automatic retry is permitted.

History distinguishes `approved`, `attempted`, `completed` and `unknown`.
Completed results MUST describe actual service `accepted`, `rejected` or `unknown`
responses. Acceptance/rejection requires a broadcast attempt; absent response
MUST NOT become acceptance. Accepted is not chain confirmation or settlement.
Delivery MUST NOT acknowledge an outbox, release inventory, produce a receipt or
price record, or activate recovery.

`getParticipantDisclosures(session_id)` MUST authenticate/decrypt at most 32 rows,
with at most 16 attempts each, rejecting extra fields, wrong context/role/leg,
noncanonical hashes/integers/endpoints and impossible results. Metadata MUST bind
original profile, funding txid, candidate, knowledge and transaction digests.
Rows contain no raw bytes/preimage and all three returned authority flags are
false. Cold reopening MUST preserve readable history without ordinary authority.
