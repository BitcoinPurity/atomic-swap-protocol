# Owned funding notice UI v1

Status: regtest reference frontend. This extends
[funding-notice-v1](funding-notice-v1.md) and does not change wire protocols.

Signing, private sending, control receiving, original-record reading and SDK
history validation MUST remain separate UI actions. New signing MUST require a
successful original own funding freeze and a current unpaused original watch.
Cold/recovery-only sessions MUST NOT sign or send. UI conditions MUST NOT replace
the original wallet/Native/SDK gates or create a second writer/watcher.

`SIGN_FUNDING_NOTICE` MUST use the original frozen outpoint, signed settlement
amount/script and ordered READY pair. The user MUST independently approve the
exact notice identity, trade/agreement, leg, txid/vout, amount, HTLC script hash,
READY pair and expiry before original durable signing/queueing. The notice
declares a frozen candidate and MUST NOT be labelled as broadcast, confirmation,
completed swap or authority to fund. This action MUST NOT upload signed funding
raw or secret material to a chain service.

An ACCEPT offer's expiry MUST NOT invalidate an already accepted frozen swap.
The original ORDER/TAKE/ACCEPT agreement MUST be authenticated at the latest
creation time of those three signed events, matching the Native historical
agreement rule. Original frozen-candidate validation MUST remain mandatory.
The ordered READY pair MUST still be valid at notice creation, and the notice
MUST still be created before its original leg's funding deadline. Historical
agreement validation MUST NOT extend those live deadlines or grant funding.

`SEND_FUNDING_NOTICE` MUST independently approve the same original inner event
and the exact configured relay list. The UI MUST preserve per-relay publication
attempts and accepted/unknown outcomes reported by the original SDK. A failure
before the SDK's publication attempt MUST NOT invent an attempted publication.
Relay ACK is receipt by that relay only, not receipt by the peer or settlement.
On an explicit newly approved retry, accepted endpoints MUST be skipped by the
original API; other endpoints MAY receive independently encrypted outer events.
No UI retry or expiry extension is automatic.

Notice lifetime edits MUST discard queued signing requests and revoke an open
notice approval. Wallet locking, session changes, timeout and watch termination
MUST revoke pending UI consent. Every async record/history result MUST recheck
the original wallet and selection before display. Original signed records and
publication facts MUST survive failure; unfinished records MUST NOT be re-signed
automatically.

Control receiving MUST use the original recipient mailbox, SDK transport and
Native inner authentication. It MAY continue in recovery isolation. Received
notice identity, committed payload and source metadata MAY be displayed, but
MUST NOT activate new funding, signing or ordinary transport. Historical claims
require current independent chain validation before any later financial action.
No private keys, preimages or signed funding raw MAY be included in these views.

Cold original-record reading MUST preserve the exact signed notice and queued
status without enabling send/sign. Complete two-leg UI, actual Core settlement,
reveal/redeem/refund, recovery, inventory and receipts remain separate gates.
