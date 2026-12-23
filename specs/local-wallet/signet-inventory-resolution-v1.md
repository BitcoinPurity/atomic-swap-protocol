# Signet's own inventory resolution primary interface v1

REQ-006 / REQ-009 / TASK-010. Dependency [Alive Native parent input quarantine and double-chain settlement combination](signet-isolated-settlement-v1.md). This item provides only local requests, limited three key signatures and original order book preparation/historical playbacks without wallets, receipt signings and no changes to wirre. Open Signet funds for acceptance and approval, mainnet banned, Phase8 – 9 still open.

## Authority and scope of application

The current request, signature and preparation of the MUST to use Brownser SignetSettlement Review, which survived in the same case of the WASM, is being re-assigned with its Native Father check and single check. MUST NOT restores such, upgrades permission from summary records or treats old signed records as current chain facts from JSON. Only original contract, marker can resolve the original order inventory. Ester objects, other orders/ TAKE/ ACCEPT, different account prefixes or other network MUST rejected. Only Settled and RefundConfird come from the chain review, without extrapolating the finals from ABOT or RPC. The unfunded maker abort below is the only other outcome.

History Resolution is a local statement signed by the manker as an identity and two-chain HTLC key. Historical books verify the original contract, marker, original acceptance record, signature, full prefix summary, resolution value status machine and original recording time. It does not reprove the current chain, latest wallet source or antiroll, MUST NOT creates new Native permissions. Replays after the historical record has expired as it was originally recorded_at_utc. Can not replace this submission with the current one. Writer must certify the original AEAD source, complete local history and strict intent and atom CAS, not just call this API to claim completion of source authentication or inventory permanence.

## Tie and Encoding

Local binding contains the following string fields, and unknown MUST rejected:

```text
wallet_id, order_nonce, fill_nonce, ledger_revision, source_digest, operation_nonce
```

Non-zero, fixed long 32 byte lowercase hex except for ledger_revision. REDGER_revision is the norm for u64 decimal string, and MUST is equivalent to the original account book entries.legth, including Accept, Control and other completed Resolution. Not order revision, not using regtest SDK swap_review/ writer_epoch. Source_digest is the current source commitment for application of the declaration, and operation_nonce is the random nance that applies each operation to its new generation. Native only checks format and signature consistency, which does not prove source integrity or global nonce. Modern constext's order_nonce MUST equals the original maker_identity_nonce and is different from the other side of the story. The same MUST as the old context that does not fit the field still requires actual three-key ownership.

The body contains these fields.

```text
{
 kind: "signet-maker-inventory-resolution-v1",
 context_json, order_id, trade_id, take_id, accept_event_id, agreement_id,
 ledger_digest, binding, resolution, keys, review, issued_at_utc, expires_at_utc
}
```

Contact_json is the full original local string containing signed ORDER/ TAKE/ ACCEPT, fixed Signet asset_limits, previous context time and applicable maker_identity_nonce, without accessing online messages. LEDger_digest reuse Purity/BrowserMakerLedgerState/v1 against JSS tagged SHA256 complete original certified book. Keys are the existing three-key pledges of RecoveryKeyProof: identity_pubkey, first_pubkey, second_pubkey. Maker is the Initiator, first leg refund and second leg reeem. For Participant, refeem and refund for second leg. Report is a full public summary of the Native combination, excluding original transactions, torrents or preimage. All changes in amounts and status continue to be determined by the original order, the Inventory Status Machine.

`context = tagged_SHA256("Purity/SignetInventoryResolution/v1", JCS(body))`. This domain is strictly separated from the regtest inventory area. And record happens to be:

```text
{ format: "purity-signet-inventory-resolution-v1", context, body, key_proof }
```

Key_proof re-enactment RecoveryKeyProof:education_signature is right 32 Bytecontext's BIP 340 signature. First_signature, second_signature is a low-standard S DER ECDSA signature (no transaction sigash suffix) for the same context. All three MUST checks. No optional digest, no trade or extra fields.

## Native interface and key life cycle

```text
new BrowserSignetInventorySigner(context_json, wallet_id, order_nonce, fill_nonce, seed)
review.inventory_resolution_request(context_json, ledger_json, binding_json, now_utc)
review.sign_inventory_resolution(ledger_json, binding_json, body_json, now_utc, aux_hex, signer)
review.prepare_inventory_resolution(ledger_json, record_json, binding_json, now_utc)
```

Signer constructs the MUST to verify fixed signature policy, original marker identity/mailbox, correct secret commitments (if any) for each transaction, both keys of the original contract between the two parties and a collection script for his own wallet. No other feed, no parent or no bill branch is accepted. Native only retains three Zeroizing keys and unacknowledged bindings, does not keep food or swap secrets, does not provide private keys/any signage. Construct a copy of the feed to zero on all Native returns. JS Caller MUST self-move original JS seed buffer. The subsequent wallet should be used in a short-acting area and released upon cancellation, and the wallet approval process has not yet been achieved.

returnbackbody,context, key_proof=nul record and six false. Sign asks the body to be field by field equal to the same surviving Native object, original book and original approved object reconstructed by binding, return to the same structure but include self-checking three signatures. Signer is the last option ownership parameter, Null/undefined failed. Once a normal Native calls a valid connection mover, both successful or unsuccessful consume and clean up, no re-use/release. Caller MUST uses only the actual type and handles of the example of WASM, not the shell to guess the transfer. Review continues to be retained as a consumer.

Prepare check again with the same current Native object, body and binding, then call the original order book preparer to add a Resolution {record_json, recorded_at_utc}. Returns candidate ledger_json and original false permissions without writing database. Real wallet approval, stict intent, source CAS and completion of submission pending follow-up. We can't take that candidate as a permanent release. Original regtest inventory format/domain/interface and account level format maintenance. The old client failed to close the MUST when he did not know the new record, and cannot ignore the fact that the transaction continues.

## Time versus no change

All UTC fields are the norm for u64 decimal seconds. Requested by the United Nations Security Council. Expices =min (issued+ 30, Native original period). MUST satisfied the present <expires, rejection of equal. The other read-only limits allowed by the original Native do not change. Request cannot be renewed, and subsequent re-signature is another independent operation.

Allows the same Native object to continue to be monotonous during the approval period, but signature/prepare must accurately reproduce the original body. Only current I.checked, S.checked/UTC windows and F.checked/F.inputs[].solation.checked back to issue. S window width fixed, predated/request IDs/original expires, chain facts, history and observation time maintained in full. Issued should not be created earlier than Native or later than the current check, and the actual inspection must remain within the original body period. Prohibition of retrogression or substitution of original chain facts against a Native object. JSON Project only, not back to Native fatherhood.

## Unfunded maker abort

An accepted trade that the maker aborted before ever signing its own funding leg can release its reservation as `UnreleasedAborted`. The review replaces the chain review inside the same body, record format, domain and three-key proof:

```text
{
 format: "purity-signet-unfunded-abort-review-v1", network: "signet",
 trade_id, agreement_id, accept_event_id, local_author_pubkey, local_leg,
 abort_event_id, abort_event_json, funding_cutoff_utc,
 local_funding: "never_signed", checked_at_utc, expires_at_utc
}
```

Native MUST verify that `abort_event_json` is the maker's own canonical signed ABORT for the original trade and agreement, created no earlier than the original acceptance and no later than `checked_at_utc`, and that it claims no transaction on the maker's own leg. `local_leg` is `first` for an Initiator maker and `second` for a Participant maker. `funding_cutoff_utc` is the agreement's funding deadline for that leg, and `checked_at_utc` MUST NOT be earlier. `checked_at_utc` equals `issued_at_utc`, and `expires_at_utc` is 30 seconds later. Historical replay recomputes the review from the recorded ABORT and the issue time, so any changed field fails.

`local_funding` is the wallet's attestation. Native cannot see the wallet's funding records. The wallet MUST hold the signed local ABORT and MUST NOT hold any signed funding, funding-signature recovery or funding signing intent for the maker's own leg. It MUST include that absence in the commit source. The release returns the reserved amount and keeps the remaining amount, as the original order state machine does for `UnreleasedAborted`. It grants no funding, broadcast, refund or receipt authority. It does not change the counterparty's leg.

```text
signet_unfunded_inventory_resolution_request(context_json, ledger_json, binding_json, abort_json, now_utc)
sign_signet_unfunded_inventory_resolution(ledger_json, binding_json, body_json, now_utc, aux_hex, signer)
prepare_signet_unfunded_inventory_resolution(ledger_json, record_json, binding_json, now_utc)
```

Signing and preparation MUST reproduce the original body exactly with `issued_at_utc <= now_utc < expires_at_utc`. Binding, signer ownership and consumption follow the rules above.

## Borders for acceptance and inspection

Rust is pre-validateing high-chain fact models by cfg(test) and actually authenticating original funding/HTLC syntax and three key signatures. The model is not open-chain proof. Test-vectors/local-wallet/signet-inventory-model-v1.json Complete historical record of certainty, clearly identified as a synthetic model, for independent JCS/III and account book return interoperating testing only. Production of a WASM non-model architectureer. The vector cannot create a viable native object. Node and browser tests cover actual Signer ownership and rejection paths, not making them public for the receipt and inspection of Signet funds. Source_authenticated / history_completeness_proved, six action privileges maintained false. Wallet final, receipt, complete source/recovery and external audit still pending.
