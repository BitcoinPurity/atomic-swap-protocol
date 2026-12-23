# Exportal Signet Order Transportation

REQ-006 / REQ-009 / TASK-010. Reuse existing ORDER/ PRIVATE /relaywire, without changing the freeze code.

## Native and Discovery

`project_signet_order(order, controls, now)` MUST Only fixed market of double Signet in projection,
Re-use, sorting, weighting, missing forwards, conflicts, cancellation and lapse rules. `BrowserOrderDiscovery.signet`
MUST Re-use existing multiple relays/real time borders and local mergers, not considering relays as the truth of inventory.
The original regtest constructor still accepts only the original files.

`signet_order_mailbox`, `seal_signet_order_message`, `open_signet_order_message`
MUST Verification of fixed market, personal identity and integrity contact, internal derivative/X25519 material, no
Export Private Key. Reuse Universal Private Protocol ORDER / TAKE / ACCEPT / REJECT. Seal MUST Verify
Sender, original inner and receiver, open MUST check signature, mailbox, network work and order association.
History reading is signed at the time of observation without extension.

## Wallet Send

`publishMakerOrder`, `sendTakerTake`, `sendMakerAccept` MUST signed from his current
Read original, request PUBLISH_SIGNET_ORDER / SEND_SIGNET_TAKE / SEND_SIGNET_ACCEPT
Independent approval, binding precise inner, receiver, relay list and maximum 30 seconds deadline.

PRIVATE Exiting original MUST Encryption lasting and reused with the same frame. All playbacks use the same frame.
Deny sending non-disclosure messages. MUST striking save unknown before the actual PUBLISH of each endpoint,
request_id/ event_id accurate validation of ACK before recording accepted. Accepted only notes play
Report reception. Attempts without results to keep unknown. Retry requires new approval, accepted peer skipped.
Timeout, breakup or page restart cannot be considered as unspat evidence.

Current source, cancellation, locking, cut-off or budget change MUST to prevent subsequent dispatch, submitted attempts may not be deleted.
Unsettled recording and reverting to old vault encryption journal. Do not authorize binding, READY, funds or inventory terminal.

## Wallet Incoming

`receiveMakerTakes` / `receiveTakerReplies` MUST Only mailbox of one's original identity,
Authenticate inner saves after each play source, press inner ID merge source. Uncertified or irrelevant
The message is not a candidate. `getNegotiationInbox` Read only the original frame and source time, not replay accepted.

Multiple conflicts ACCEPT / REJECT MUST Reservations, prohibition of automatic selection or new binding. The binding is approved.
Late message rewrite. Exchange of observations, protection refunds and history cannot be eliminated by conflict.

User Configure 1 – 8 Send peer, run your own play. Found policy using 2 – 8 standalone endpoints.
Internet endpoint MUST uses WSS, WS only local tests. Restore copy to read-only, MUST NOT Publish, send or receive.
Complete UI, controlled/rejected production, final inventory and real open chain settlement remain the back door prohibition.

## API, logs and budgets

Three Sends API Signature is `(session_nonce, relay_urls, approve, signal?)`. Refusal to authorize return
`null`. The result `accepted` is counted to the accuracy of this ACK with the previous frame end ACK.
`outcomes` is `accepted` / `rejected` / `unknown` / `already_acknowledged`, not representative
Counterpart receives, deals or settles. Only to send an end point into this approval. Do not repeat hints or network when all are confirmed.

`getOrderDeliveries(route, session_nonce)` returns each attempt and original ACK, the missing result remains
unknown. Route is `order` / `take` / `accept`. Every indent bound wallet, route, session,
Inner ID, uuter ID, endpoint, independent attempt/request ID, approval/start/cut-off UTC seconds.
Record time and original report completion ACK. Fields set MUST Accurate, cut-off MUST not greater than after approval
30 seconds and original duration, start MUST strictly before the deadline. History MUST Not in the current Wall Bell Future.
TAKE sent another first funding and ACCEPT sent another request/first funding deadline.
Newly operated back wall clocks, single-modern 30 seconds, cancellation of agreement to lock the door and return protection.

Out of station slot is `order-outbox/<wallet>/<hash(route,nonce,inner_id)>`, try/result is
`order-attempt|order-result/<wallet>/<attempt_id>`. These prefixes together with
`order-inbox` MUST Include protocol full read-out of CAS and entire wallet restoration budget. Unknown has tried
Do Not Delete. Attempt to write failed to forbid PUBLISH. The post-PUBLISH result failed to write to the original intent and is read as unknown.
All logs MUST using existing slot bound AES-GCM and Strict services without upgrading wre or vault versions.

Read or send MUST validation results to the original attempt, and the selected session is tried to match the full-to-date frame. MUST Deny and preserve history before encapsulating, enduring or sending approval when an attempt has been made. V1 result only attempt ID, unable to be part of the session without original attempt, wallet MUST refuse to deliver a purchase order for historical reading and sending until the original attempt is restored. Attempted and result missing is unknown.

Create new ORDER, TAKE, ACCEPT, ORDER_UPDATE, CANCEL or REJECT wallets MUST rejecting a session that has been occupied by the person before preparing signature and requesting permission to issue frame, send an attempt or retain receipt even if both original signature and capacity records are missing. If the result is missing, the wallet MUST suspends the wallet to create the signature until the original attempt is restored. This check is based on the same wallet logshot, which must be verified before the signature is submitted. Keep in-kind local sessions only, noce. Read and reaccredit original in-reception still requires the context of the original signature.

Incoming signature `(session_nonce, relay_url, {timeout_ms?, signal?}?)`, default 1000 ms,
Maximum 10,000 ms. Reuse the private mailbox boundaries: 1024 event frames and 32 MiB per session, past which events are dropped without ending the session, plus subscription, snapshot and real time boundaries.
`getNegotiationInbox(kind, session_nonce)` returns read-only messages, conflic and reprojected,
kind to make/taker. Each reservation is preciseinner, uuter, relay URL, subscription ID, cursor
and original. Deduplicate by relay URL + outer ID, not by cursor or subscription ID, because session cursors have no meaning across connections.
Repeat Count. Maximum number of candidates per session 128 and maximum number of sources per candidate 32. A candidate past either limit MUST be refused without storing it; the receive session continues.
Quiet cropping restore history. History reopens each uter and recertifies inner, not only trusting stored abstracts.

External independent audit, control/cancellation/final inventory, denial of production and integrity UI is not an increase in this transport.
