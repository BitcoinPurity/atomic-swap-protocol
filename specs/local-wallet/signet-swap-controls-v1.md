# Signet Native Exchange Ending Message v1

REQ-006 / REQ-009 / TASK-010. This is an extension of the local WASM pure function interface.
Reuse old formpurity-swap v1 ABORT/ABORT_ACK and shared/wire PRIVATE. Do not modify the message or signature field on line.
Publicly release Signet ' s actual funds acceptance and inspection continued to be delayed.

## Native interface

All functions receive 32 bytes `seed`, fixed long non-zero hex `session_nonce` with original `context_json`.
Original context MUST includes signature of ORDER/TAKE/ACCEPT, fixed double Signet asset limitation and `now_utc`,
In the original identity separated, marker contains alternative `maker_identity_nonce`. Original authentication MUST Recreate original session public key/script ownership,
Strictly authenticate original signature and fixed network/profile, reject other networks, forge/misword input and wrong identity.
Temporary torrents, signature aids random mass and mailbox private keys MUST managed in original zeroising mode, not returned.

`prepare_signet_swap_control(seed, session_nonce, context_json, draft_json, event_nonce)`
returns `body` and six false fields: `funds_authorized`, `broadcast_authorized`,
`secret_exposure_authorized`, `recovery_reactivated`, `inventory_release_authorized`, `receipt_authorized`.
`event_nonce` is not zero 32 byte lowercase hex. Draft MUST happens to be one of the following:

```text
{message_type:"ABORT",phase,reason_code,known_transactions,expires_at}
{message_type:"ABORT_ACK",peer_abort_json,expires_at}
```

ABOT's trade/agreement, network, author-generated from original contract. Case/reason to comply with the original wre field.
Known_transactions are the highest 64 `{leg,txid,kind}`, MUST press `(leg,txid,kind)` strictly incremental and heavy.
It's an unexhausted statement that does not prove the existence of the transaction, its non-financing or its cancellation. The long run must be based on authenticated local records.
The external list cannot be considered as a local fact. Pure function does not hold running-time status, and cannot prove list integrity.
The ACK's peer_abort_json MUST is the current author of the original contract, the norm-effective history of ABORT, which is a very important example of the right to be a party to the treaty.
They should not be created earlier than the original contract or later than ACK. Body autocommits precision abort_id and `stopped_actions:[]`.
The original Peer ABOT may expire, but shall not be used to forge a new valid receipt or update the historical validity period.

created_at MUST equals context.now_utc. The blogger says that the UTC is not a problem.
Stricter than created_at and margin within 1. 3600. End message MAY created after the first contribution deadline or the expiry of READY.
This does not release the obligation to observe, protect or refund.
`sign_signet_swap_control(..., event_nonce, aux)` Repeat the same authentication, sign the events_id in its original identity and BIP340,
Returns the complete JCS event. Auxcha 32 bytes. Do not return private key, secret or money transaction.

## History validation and ACK references

`verify_signet_swap_control(seed, session_nonce, context_json, inner_json, local)`
Validation of original norms, fixed authors (local = True is himself, false is the other), network/trade/agrement and creation time limits.
Event validation in itself. This period should not be earlier than the original contract or later than the current. now_utc.
The original originals are thus historically valid, but this result is not currently a delivery authorization.
returns the inner_event_json/ ID, message_type, original trade/agrement, my author/role and six false privileges.
`abort_reference_authenticated` Initial false: Individual checking of ACK signatures does not prove that it quoted locally saved ABOT.

`verify_signet_swap_control_ack(seed, session_nonce, context_json, abort_json, ack_json, local)`
MUST Verifying the direction of the ACK local in the opposite direction as ABOT, both originals being identical and standardized signatures.
Type corresponds to ABOT/ ABORT_ACK, abort_id accurate match, ACK created not earlier than ABOT.
Success only set `abort_reference_authenticated` to True, six actions still false.
This side ACK MUST is empty. Effectively stopped_actions MAY Retained as a declaration,
MUST NOT Stop, delete or confirm any local movement accordingly and shall not induce the security of funds or stockpiles.
Caller MUST Use its own authenticated durable save-backed ABOT, not replacing local history with any external object.

## Independent PRIVATE Encapsulation and Incoming

`seal_signet_swap_control(seed, session_nonce, context_json, inner_json, entropy)`
MUST Checking your originals again and the current future tolerance check for the current context.now_utc is not yet due,
Returns the original HPKE PRIVATE-standard event using the original counterparty contact and verified parentmailbox.
entropycha 96 bytes, reuse old nonce/ HPKE entropy/aux, generation of random material and prohibition of reuse guaranteed by the caller.
No re-signing or renewing events. The seal is not a sending approval.

`inspect_signet_peer_swap_control(seed, session_nonce, context_json, outer_json)`
MUST The current UTC validates and decrypts the original party's PIVATE author/mailbox/network/declassify, and the other party's name is PIVATE.
Only the above-mentioned historical binding of the fixed contract for ABOT/ACK, returns summary and Uter_event_id.
Other legitimate inner message returns JSON nulll for original processor assignment. Wrong author, network, secret,
Expiry or partial match MUST Reject, cannot pretend to be irrelevant.
ACK Incoming Only Authenticate Messages. The quoted local ABOT must be re-tested with a specific reference and cannot be extrapolated from the transporting ACK to the other ACK.

## Run-time and finish border

These are pure functions, not having a DB, order inventory or network. The following wallets are connected to MUST, which perpetuates the stict intent before signing, and is then used as a tool for the purpose of the signature.
Unknown signature cannot be automatically retryed. The ABOT is intent on suspending the corresponding cooperation with the incoming and outgoing mail.
Keep independent sending approvals, delivery attempts ahead of dispatch, unknown records and restore read-only limits.
The pure function result may not be considered as a wallet termination/fund avoidance capability until these state doors are closed.
Continued observation of the original funding and enforcement of protective exchange/refunds through the original gate.
ABORT, ACK or its expiry date does not release the appointment, does not prove to be free of funds and does not remove the secret exposure mark.
Wallet/UI / transport connection, funds withdrawn, inventory terminal and full recovery inspection still to be done by Phase8.
