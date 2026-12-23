# Signet Wallet Original HTLC Cost Review v1

REQ-006 / REQ-009 / TASK-010. Reuse [Native binding and semantics](signet-contract-spend-v1.md) and [Include proof](signet-confirmed-spend-v1.md), do not modify the wree protocol or chain rules. Mainnet disabled, and Signet's actual funds received and accepted are released for delay.

## API and sources of funding

`reviewSwapContractSpend(tradeId,leg,reader,signal?) -> SignetWalletContractSpendReview` For read-only methods, leg MUST is first or second. Active wallets and copies of recovery_only are available without signing or sending approval. Caller MUST NOT fills in the other contact text, actual, point, wtxid, Raw or HTLC templates.

The wallet MUST derived ownership from the original AEAD watch, nance and signed up for ownership. This leg MUST reads and independently approves the original freeze/incorporate funding, generates frozen binding using the original request_json, personal chain wallet public key, full signature transaction and original UTC. The other leg was re-certified as READY/peer READY and original signature funding notice, creating notis binding. Watch must be consistent with the original subject. Missing source of funds MUST rejected before chain I/O and not replaced by any identical script output.

Native capability MUST captured during wallet construction, failed to shut down. This validation is done using original contracting constext and original author, without updating the original signature time, READY or closing. Native binds summary must be identical to original trade/agrement/leg/chain, actual, amount, script, unpoint and original nonice or local wtxid. Native summary ownership_verified remains false. Local ownership checks of wallets do not constitute external antiroll/complete source proof.

## Current chain and loan certificate

Reader MUST binds the Signet chain/activate, original anchor, tip not earlier than the anchor, and observes that UTC cannot in future. Not informed of commitment. Wallet MUST has correctly identified the only unpoint from a full verified script of the same tip and checked amounts, scripts, noncoinbase and wtxid. MUST NOT Supposing Wtxid or trust mempool hint from notification. Native then contains proof of complete re-checking the point and accuracy of wtxid, which cannot be considered as final cost proof.

Call Reader. withConfirmedSpend, borrow the original Native confird-send object from the original anchor. MUTC checks the strict inclusion summary provided by proof.finish and Reader (permissible to check-up with current inspection), including full field collections, current tip, precise funding/spender identity, amount, script and original duration. MUST calls proof. review_contract only in this borrowing field, and cannot save handles, copy JSON as proof or release the handles owned by Reader itself. Reader is responsible for free and final tip reviews in case of success/failure/cancellation.

The results of the review, MUST, only changed format, send_semantics and added binding and send. The rest of the complete content fields must be maintained. It's got to be the same as independent Native. Spend fields correspond to Branch, agreed_payment, secret_publicly_observed, refund_mature. Accept only the. Redeem must observe the secret. Refund must mature and the original MTP of the stender block is more strict than the original locktime. No UTC or current tip MTP should replace the mature judgement of the refund. Native remains responsible for the real ECDSA signature, strict HTLC template, agreed payments and fees cap.

## Time frame, source and output

This 30 sec UTC/single budget MUST from the time of the source lock application to deliver the cancelled/lifetime signal to the original source Web Lock and subsequent lock waiting. Wall clock retreat, timeout, cancellation or closure of MUST refuses to be late. The current Tip and Native deadlines must be reviewed before final return.

MUST checks the original vault before and after reading, as well as the secret texts of the original watch, the frozen/signed funds or each other's notice/ READY, and two previous observational states. Sources must be rejected if they appear, disappear or change. This check does not cover all logs or external rollbacks of other transactions, so it cannot mark the name of the other transaction(s). Method MUST NOT for sustained observation, covering the original secret exposure/reorganization of history, rewriting suspension, signature, broadcasting or de-separation.

Return precise read-only packaging:

```text
{format:"purity-signet-wallet-contract-spend-review-v1",wallet_id,trade_id,leg,
 funding_source:{local_wtxid}|{notice_event_id},contract_json,
 reviewed_at_utc,expires_at_utc,source_authenticated:false,history_completeness_proved:false,
 funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,
 recovery_reactivated:false,inventory_release_authorized:false,receipt_authorized:false}
```

Capt_json spent on the original contract of Native in the form of Canonical JSON. MUST NOT contains original transactions, preimage, feed or private keys. Expires_at_utc is the lesser value of the duration of the Native to this 30 second, and no extension of Native certification. Return package and funding_source must be frozen.

This time, reeem/refund only describes the currently verified monolegic meanings. MUST NOT removes any existing secret exposure mark because of refunds, current non-detection of secrets or chain reorganization. Single leg authorization through non-representation of double chain risk/historical integrity, input isolation, terminal, inventory release or receipt. The combination, the resolution of the Stict, the complete funded restoration and independent audit remain closed as a follow-up door.
