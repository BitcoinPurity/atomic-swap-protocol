# Experimental Signet protected order actions

REQ-006 / REQ-009 / TASK-010. Re-use active Native action and encrypt journal without changing wirre or vault versions.

`stageMakerControl(order_nonce, action_nonce, draft, approve, signal?)` with
`stageMakerReject(order_nonce, action_nonce, take_json, draft, approve, signal?)`
MUST authenticate the original ORDER with the current complete hybrid, and the originals of the nance and related documents.
SIGN_SIGNET_CONTROL /SIGN_SIGNET_REJECT independently approved an accurate preview. MUST does not keep decryption while waiting
Oh, seed, use original 30 Seconds, wall clock retreat/uni-direction/cancellation/locking gate. Strect saving prepared intent
Must be signed earlier. Controlled original signatured and new ledger MUST completed, failed to keep.

Add a new signature-control/signet-reject prefix MUST to protocol lock, full CAS reader and full wallet restoration
Capacity check. Nonce may cross ORDER/ TAKE / ACCEPT/control/denial/watch reuse. Control and
The rejected nance is not a new exchange of identities. GetMakerControl / getMakerReject / getMakerActions
MUST history authentication read, restore copy only read-only, and prohibit new signature, sending or appointment.

Control and ACCEPT MUST replayed according to the exact only chain of before/ after ledger, not just ACCEPT
Sort. Old ACCEPT sequence remains the same. Control independence and consistency with control.
Fork, missing items, error pre-plug/original, count or failed ender. Prepared control or
ACCEPT suspends the new control/acceptance of the order. Cancel only new acceptances, MUST does not release appointments and delete old ACCEPT
or blocking original binding/watch/refund obligations. ♪ get MakerLedger added
Reading digests, keeping old originals in database format.

REJECT does not enter the chain of inventory, releases or consumes inventory. It quotes the before ledger MUST as currently mixed
History prefix for authentication. The same TAKE prepared/signed REJECT is prohibited from reacceding or resigning REJECT.
The same TAKE prepared/signed ACCEPT also prohibited RJECT. The rebuke must cover ratification, intent, completion.
And restore, not click TTL to clear. RECEECT from different TAKEs need not wait for the undetermined inventory control to be completed.

PublicMakerControl and SendMakerRejectMust independently approved PUBLISH_SIGNET_CONTROL/
SEND_SIGNET_REJECT, reuse out of station frame, strict try, accurate ACK and unknown history. Control over disclosure
Release the original Canonical event. Encrypted along original marker identity/taker mailbox denied. GetOrderDeliveries
Add control/ re subject route. AK is not a release or settlement. Unknown result does not automatically playback.
ACCEPT is valid, even if the order is cancelled, and May sends independently and keeps protective observation as it stands.

This instruction does not grant final inventory/funds/READY /reactivation rights, interface, terminal/receipt, prepared
Manual recovery and integrity Phase8–9 acceptances still completed as planned. Old client cannot write to a new version in the substitute.

## API and local records

`ControlDraft` MUST is `{message_type:"ORDER_UPDATE",expires_at}` or
`{message_type:"CANCEL",reason_code,expires_at}`, `RejectDraft` MUST is
`{reason_code,expires_at}`. The duration is the UTC second string, and reason uses the original Native Limited ASCII
Rule. No transfer to arbitrary inventory, revision or forwards. `getMakerActions(order_nonce)` Return authentication
`{controls,rejects}` Array. Single matter uses action_nonce, does not use parent status nonce. Cannot initialise Evolution's mail component.
returns the nulla in one instance, exists but authentication failed. Step by Return to Local Original.

Common record fields are Wallet_id, session_nonce (action_nonce, order_nonce, draft_json,
prepared_json, created_at_utc, approval_deadline_utc, status, event_json, event_id，
And fixed false's funds_authorized/ broadcast_authorized. Control log for
`purity-signet-maker-control-v1`, with additional sequence, ledger_before_json,
edger_after_json and completed_at_utc. Rejects logat as
`purity-signet-maker-reject-v1`, with the addition of take_json, take_id, ledger_before_json and
completed_at_utc. Additional or missing field MUST rejected. The completed fields in the prepared are full.
Signed to record the MUST reconstruction preview, signing, checking events and completion time. The completion time of the MUST is not earlier than the creation time.
Strictly earlier than the deadline for approval and not in the future of the current wall clock. Controls must be replayed by the time records are completed.

The parameters for the public/private method of dispatch are `(action_nonce, relay_urls, approve, signal?)`.
Approval only covers exact originals, endpoints and durations. Return to the original SignetOrderSendResult or nuld that you refused to send,
No automatic change of inventory or other authorization. `getOrderDeliveries(route, action_nonce)` Usage original
Send History Structure. Route only specifies local originals, not the original protocol event signature object.
