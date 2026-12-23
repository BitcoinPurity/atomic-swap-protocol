# Native base for original order control signature restoration v1

REQ-006 / REQ-009 / TASK-010. This instruction defines only my original prepared ORDER_UPDATE/CANCEL candidate for verification and account book. Wallet persistent original, independent approval, complete journal CAS, resource consumption, cold/read-only restoration and interface connection remain the next deliverer. Mainnet is disabled, and the public funds acceptance is delayed.

`recover_signet_control_signature(seed, order_nonce, ledger_before_json, draft_json, original_prepared_json, event_json, adopted_at_utc)` MUST NOT signature or dispatch. Seed limit the origin of this device to mailbox, not return key. Event MUST is the exact norm for JSON, strictly rejecting repetition keys/overweights and authenticating BIP340 signatures. MUST used the event originally created_at to recreate its own fixed doubleSignet market, original before ledger, draft, nonce, review/previous_update_id, actual inventory and actual act, complete preview object and body after signing field.

`adopted_at_utc` UTC, MUST is the norm for u64 decimals and not earlier than the moment of validation of the original event or final adoption of the account book. Event `created_at` is a historical reference, MUST Not claims it proved the time of signature. The expired event MAY resumed the original signature evidence and control effects, and could not extend the order/control/exchange period. Normal prepare/sign/send still following the current time rule and cannot be re-routed to restore entrance.

Candidate for `purity-signet-control-signature-recovery-v1` for [format], including message_type, original before/newafter book, originalevent_json/event_id, evaluated_at_utc/ adopted_at_utc, signature_time = `not_proved` and preor_propagation_possible=true. Source_authenticated,history_completes_proved and six-way power of the MUST false: funds_authorized,  broadcast_authorized,  secret_exposure_authorized,  recovery_reactivated,  inventory_release_authorized,  receipt_authorized. The candidate does not prove that the wallet actually holds the prepared and does not authorize any permanent record modification.

Keep the account book of `Control` type, `recorded_at_utc` MUST is actually adopted at the time of actual adoption, adding an optional `signature_recovery` object:

```json
{"format":" purity-signet-control-recovery-stamp-v1 "," original_prepared_json ":"The whole preview," evaluated_at_utc ":"" signature_time ":" not_proved "," prior_propagation_possible ":true}
```

Replay the single-tangular order of MUST verification complete tags/original body, fixed markt and historical references. Historical references should not be earlier than the actual time of the previous record or later than the entry. The signature and validity of the transfer is verified by historical reference, and the subsequent account clock moves to the actual adoption. Unknown/overload tag field or ACCEPT tag wrongly rejected with MUT. Normal Control does not sequence this field, and old regular books are maintained with ACCEPT restore tag bytes.

ORDER_UPDATE MUST still equals the prefix ' s real remaying/reserved inventory and maintains a pre-modification chain. CANCEL MUST ceases to accept new appointments and existing ACCEPTs and may not treat reinstatement or expiry as evidence of refund/settlement. Repeat control, error front-runner or closed account book MUST refused. The new controls and TAKE/ACCEPT can only be advanced with current UTC, current revisions, real surplus inventory and original independent approvals. Current expired originals may not be re-entitled to send or fund. Account book 128 item/ 524288 byte ceiling maintained, history not cut.

Authentication of the original wallet, independent approval and storage of the wallet by [Wallet approval](signet-control-signature-recovery-v1.md) Definitions. This Native function still returns only the candidate and does not undertake durability.
