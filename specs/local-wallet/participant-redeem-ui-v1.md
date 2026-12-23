# Owned wallet Participant redeem static UI v1

The static trading page MUST call the original owned Participant staging and
delivery APIs from the original wallet watch callback. It MUST NOT inject a
preimage, caller-selected creation height, new frozen funding or recovery grant.
Public secret knowledge and exact target contract MUST be verified by the SDK;
a button, notice or funding status is not that evidence. Both confirmed-spend
and mempool-knowledge paths remain possible when the original backend supports
them. A failed preparation with no durable signature MUST NOT permanently block
a later attempt after valid knowledge arrives.

The form MUST contain exact integer fee/cap/net amount, first-chain risk policy,
clock uncertainty, explicit refund-race permission and current fee policy.
Clock uncertainty is a safety budget and MUST be at least the original agreement
value; it is not an approval deadline or extension of negotiated timelocks.
Canonical u64 values, nonzero/limited confirmation and observation parameters,
maximum proof age 30 seconds, canonical booleans and fee policy apply. Native
signed risk floors, target proof, headroom, script and fee validation remain
mandatory; client validation MUST NOT replace them.

Preparation review, secret-free signing, service disclosure and broadcast MUST
be four independent dialogs. Preparation MUST show the original public knowledge
commitment and fresh target-chain/fee evidence. Signing MUST show the original
first-chain template, amount/fee and risk review; its request contains no secret.
A candidate is durable locally and is neither a network queue nor a broadcast.

Disclosure MUST identify the chain service, original transaction/candidate,
knowledge commitment and full transaction digest. It MUST explain that raw
preflight provides the service with a transaction it can broadcast. The secret
is already public, but service receipt and broadcast are still independent facts.
Broadcast MUST have a fresh review and expiry. Dialogs MUST expire without
extending the original API/Native deadlines and MUST close on cancellation,
editing, locking or selection/source change. Focus MUST return to the invoking
control where possible.

After successful staging, the page MUST retain only the returned candidate
metadata and original parameters JSON for its active session. Sending MUST
reject a changed original parameter set before disclosure; fresh fee-policy
review is allowed by the API. Editing MUST revoke pending approvals without
rewriting the signed candidate. Refusal or failure MUST preserve durable
signatures/candidates/grants/attempts and MUST NOT automatically re-sign or retry.
An incomplete signature history MUST block new staging. These stores are not
cross-database atomic.

Accepted/rejected/unknown service responses MUST be displayed accurately.
Accepted MUST NOT be reported as confirmed, SETTLED, inventory release or a
receipt. The page MUST continue ordinary observation and retain obligations.

Authenticated signing and disclosure metadata MUST be readable cold without
selecting a historic candidate or restoring authority. Locking, selection change or ending the watch
MUST clear current candidate, pending actions and visible history. Ordinary
recovery-only, paused or stopped contexts MUST disable staging/sending.
Initiator controls and Participant controls MUST remain role-separated. Mainnet,
protective recovery UI, inventory/receipt and full Core settlement gates remain
separate requirements.
