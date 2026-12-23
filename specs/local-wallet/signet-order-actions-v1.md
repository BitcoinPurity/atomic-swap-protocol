# Experimental Signet order actions: Native prerequisite

REQ-006 / REQ-009 / TASK-010. Re-use ORDER_UPDATE/ CANCEL / REJECTwire with original marker ledger.

`prepare_signet_order_control(seed, order_nonce, ledger_json, draft_json, event_nonce, now_utc)`
and `sign_signet_order_control(seed, order_nonce, ledger_json, draft_json, entropy_json, now_utc)`
MUST certifies full original books, fixed double signaturet market/limites, personal identity and integrity.
draft is precise as `{message_type:"ORDER_UPDATE",expires_at}` or
`{message_type:"CANCEL",expires_at,reason_code}`. 1 – 64 ASCII letters,
Numbers, Underlined or Short-Speech. Unknown field, wrong identity/network, closed or expired original order MUST refused.

Control the final revision of the control chain from which it was removed + 1 and check for u64 spills, first driven to order_id, follow-up
For previous controlevent_id. The UPDATE remaining/reserved/status MUST came from a certified inventory, which was used to create a new database.
No caller ' s arbitrary inventory parameters are acceptable. Cancel only closes new acceptances, and MUST keeps an appointment and exchange obligation.
No TTL, no cancel or release ACK appointments. New Event Created_at with UTC sec, expires_at
MUST is strictly later than now and does not exceed the original ORDER deadline. All integers keep the rule of decimal string.

`prepare_signet_reject(seed, order_nonce, ledger_json, take_json, draft_json, event_nonce, now_utc)`
and `sign_signet_reject(seed, order_nonce, ledger_json, take_json, draft_json, entropy_json, now_utc)`
MUTC certifier of former TAKE signature, market, rival and order association, refusing to appear in the authentication ACCEPT history
- It's a "Take.". Draft is precise `{reason_code,expires_at}` with a duration of MUST not exceeding ORDER and TAKE.
Unaccepted late revision or closed order live TAKE May rejected. RJECT only promised.
order_id, take_id and reason_code, without changing inventory, clearing or binding, without secret or settlement.

Prepare returns `{body,funds_authorized:false}`. Sign back the original Canonical signed event JSON,
Sign as the original marker father, MUST delivers a key inside Native and clears temporary material without exporting private keys to JS.
Sign MUST re-build prepare and independently review signed results to control additional validations in the original book. Re-use
`{nonce,aux}` Format. Sign algorithm, domain and code unchanged. The interface is pure native, not a wallet,
No appointment, no publication or delivery. Callers ' Wall-cock, independent approval and enduring intent must remain separate.

Next wallet line MUST re-played ACCEPT and control to the full before/after account chain, prepared suspended
New acceptance of orders, cancellation of obligation not to remove existing binding/watch/refund. RJECT has to last and be with local ACCEPT.
Crust. These protections, transport and UI have not been pre-established by this Nature and cannot be claimed to have been completed.
Phase8 – 9, open funds, A10 – A12, independent audit and mainnet door-bans.

## Completed volume increment

Add a new local negotiation to sign MUST compliance [Capacity set-up before signing](signet-intent-capacity-v1.md) Retain with Strict services the original v1 intent to offset the resource consumption statement/account growth with a separate resource line. The old record format and time/signature rules remain unchanged.
