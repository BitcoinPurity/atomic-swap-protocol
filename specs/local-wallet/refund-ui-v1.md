# Owned wallet refund UI v1

The static trading page MUST invoke the original owned wallet actions only from
its current writer/watch callback. Ordinary refund controls require the exact
selected bound wallet/session and an active, unpaused, non-recovery watch with
confirmed unspent original funding. A button being enabled is not authorization:
the existing Native own-chain maturity, script/outpoint, signing, source and fee
gates MUST still run before their respective approvals.

The signing form has exactly fee_sat, local_fee_cap, local_min_net_amount. Each is
a positive canonical u64 decimal string and fee_sat MUST NOT exceed local_fee_cap.
The broadcasting fee form has exactly target_blocks (1..1008), min_sat_per_kvb
(positive), max_sat_per_kvb (at least floor, at most 2100000000000000) and boolean
require_estimate. Invalid/extra/noncanonical values MUST NOT create a pending
financial action.

Prepare, queue and broadcast are separate UI requests and MUST require separate
SIGN_HTLC_SPEND, QUEUE_REFUND, DISCLOSE_SIGNED_REFUND and BROADCAST_REFUND consent.
The signing dialogue MUST show the original funding, exact refund template,
current MTP greater than locktime and confirmed HTLC proof; no preimage/private
key may be in the request. Queue consent MUST state that it does not upload or
broadcast. Disclosure consent MUST identify the original refund and endpoint,
current evidence/fees, expiry and the service's ability to broadcast received raw.
Broadcast consent MUST distinguish node acceptance from confirmation. Refusal
or unfinished later steps MUST preserve existing signed/queued/history data.

Form input changes MUST cancel pending requests and visible unfinished approvals.
The displayed original signed request and queued action MUST NOT be rewritten by
later form values. Completed approval/signature cannot be retroactively revoked.
A failed signing preparation MUST not automatically re-sign; the user MAY read
authenticated history to determine whether any local signing intent remains.
Incomplete history MUST NOT choose a candidate or renew authority. No historical
signature is automatically selected for queueing/sending.

Only a returned current signing result is kept as the volatile local request for
queueing. An accepted queue retains its original action ID. Unknown/rejected
broadcasts do not automatically retry or acknowledge that action. Accepted node
responses disable another automatic send but MUST NOT imply confirmation,
settlement, inventory release or recovery activation.

Wallet lock/session/settings changes MUST abort pending scope and clear volatile
request, txid/action IDs and visible signing/disclosure history; encrypted data
remains. Stopping watch MUST cancel pending refund requests and approvals. Async
results MUST verify original wallet/session generation before changing the DOM.
Read-only signing and disclosure getters MAY display cold history but MUST NOT
restore prepared/queued/sending capability. The original wallet APIs and SDK
recovery isolation MUST remain authoritative.

This UI is regtest-only. A controlled between-observation-round mining fixture
MAY test explicit MTP advancement while retaining both original funded writers
and watchers; it MUST NOT suppress pauses, change responses, reopen to bypass
isolation, or imply real network race recovery. Synthetic node admission does
not establish actual Core refund confirmation or complete protective recovery.
