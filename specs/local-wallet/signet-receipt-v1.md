# Signet currently has a receipt certificate for sale v1

REQ-006 / REQ-009 / TASK-010. Follow existing strategy-order TRADE_RECEIPT, receipt_version = 1 and Purity/Receipt/v1 tagged JCS Hashi without adding wre format. Reliance to the original [Full parent input quarantine and double-chain settlement combination](signet-isolated-settlement-v1.md). This item is a read-only certificate/twinning check of optional receipts, does not sign, publish or change inventory, does not complete privacy clearances or the history of persistent receipts. Public Signet funds received and accepted, closed down on mainnet.

## Exchange block MTP

SignetHeaderPath. median_time_past_at (right) MUST first confirms that the altitude is within this path verified blocks. Not accept a nickpoint or future height. Current tip uses the median of verified recent 11 header time. Use earlier block for verified direct follow-up. The two must be equal to the MTP when the height itself is a tip, and cannot impersonate the piece as an platium_mtp or the latest MTP. BrowserSignetHeaderPath. block_mtp (height) opens the same read semantic, height is the norm u64 decimal string.

BrownserSignetConfirdSpend gets a spend.head block MTP from its own verified path to keep as a fixed private mark when building a double-chained settlement object. Not injected by JSON, caller tips or the public parent MTP summary. Former public output and request ID maintained. Legs original path, inclusion, HTLC signature/subdivision, history, risk policy and Native minimum duration to continue.

## Native Current Certificate

```text
review.prepare_receipt_body(context_json, now_utc)
review.verify_receipt_pair(context_json, first_event_json, second_event_json, now_utc)
```

Review MUST as a survivor of the same example. JSON Old receipts or double-signed declaration MUST NOT replaces it. Each time the MUST refinishes and check fixed Signet programs, original contract label/ acceptance/ACCEPT, original marker or taker actor and original duration. Now_utc MUST is smaller than the original expires. Double-chainoutcome can only be reRED, both legs are expected_htlc/redeem/ agreed_payment = true. Refunds, mixed branches, mempool-only expired/refunded or lack of proper isolation shall not produce current transaction certificates.

Receipt_body_version, trade_id, order_id, agreement_id, maker_pubkey, taker_pubkey, context, base_amount, quote_amount, price, first, second, settled_time_mtp. Identity/price/content from proven original ORDER/TAKE / ACCEPT. Agreed gross atom amount in original file map of first/second leg without net collection, floating point or fixed trading role assumption. First/second each of which includes the funding_txid, funding_vout, redeem_txid, block_hash, block_height, block_mtp, all from the MTP currently confirmed by Native to the above-mentioned private sector. Settled_time_mtp = max (block_mtp on both legs), not signing UTC, refunding parent MTP or extra caller time.

receipt_id=tagged_SHA256("Purity/Receipt/v1", JCS(receipt_body)). Local certification format=purity-signet-current-receipt-proof-v1, including network=signet, receipt_body/ receipt_id, original network_context/ local_author_pubkey, isolated_settlement_request_id/accept_event_id, first_tip/ second_tip, checked_at_utc/ expires_at_utc, and source_authpicated/history_completness_proved and six-action privileges. Not manufacturing regtest journal_revision/ writer_epoch, not exporting raw transactions, feeds or preimage, and not authorizing signature/broadcasting/restoration/receipts/receipt of receipts.

verify_receipt_pair MUST validates two normal signature events at the current UTC with zero value tolerance, reverting to original order-protocol validate_receipt_pair. Both must be the original maker/taker-order TRADE_RECEIPT, original network work, identical body and receipt_id, and equal to the current body that Native was born again. Signing input order is exchanged and returns the customization of maker_event_id/taker_event_id. Format=purity-signet-current-receipt-pair-v1. Original ORDER/TAKE/ACCEPT validates the original acceptance window and the original order cannot be expired without deleting the recovery obligation. The receipt itself is still subject to the current UTC inspection. A valid signature is not a substitute for the current chain to prove that old receipts can be degraded into historical statements after deep reorganization.

## Double-signed declaration of independence

validate_signet_receipt_pair_claim (context_json, first, second, now_utc) Only the identity/network/price/number of body and Hash of two current wres were verified for fixed signature of Signet. Returns the power-signet-receipt-pair-claim-v1, receipt_body/ ID, regularizes the maker_event_id/ taker_event_id, settlement_verified = false and all false privileges. It MUST NOT claims to search for or verify the two-chain, HTLC or final. Both authors can sign the wrong chain together. These statements must be rejected by the current evidence of surviving Native, and cannot be counted or priced separately.

receipts are optional and are not published by default. Follow-up signature/private RECEIPT_PROPOSE/public privacy clearance, durable intent of strict, transport and restoration still require independent connection. Independent indexer must verify the current two-chain settlement by weighting the chain files and the original funding outpoint paper, not just by number of signatures or by adding receipt_id. Reorganization requires the reversal of the corresponding chain of evidence. The system is not official price oracle, ORDER/ TAKE/ACCEPT cannot be a trade.

## Wallet read only SDK

```text
reviewSwapReceipt(tradeId, readers, settlementPolicy, isolationPolicy, clockUncertaintySeconds, signal?)
reviewSwapReceiptPair(tradeId, readers, settlementPolicy, isolationPolicy, clockUncertaintySeconds,
                      first_event_json, second_event_json, signal?)
```

MUTS follows the original unified 30 seconds UTC/single budget, original watch/full signature/positioning/both parties READY/notice and complete historical preservation, fixed double snapshot, source lock and final Native consumption. No two public json reviews. Native used to enter with wallet certified watch, callers cannot assign a separate funding point, Raw, consult or MTP. Read-only copies of maker/taker and cold/separation. No application for Writer, no changes to logs, signatures, broadcasts, release of suspension or release appointments.

SDK MUST independently checks the full shape of Native results, original identity/value/price/dual leg funds and exchange point/block identification, height, original request/tip/duration and false privileges, and independently recalculate JCS receipts ID with WebCrypto. The MTP itself is still validated by actual Native private labels and is not replaced by a JS statement. After the hiking Hashi, MUST re-examines the double and all original sources/vaault, refinishes the same Native and redos the current receipt/dual-check. Only kicked UTC is allowed to push, body/ID/ original deadline must remain unchanged.

returns format=purity-signet-wallet-current-receipt-review-v1, retains original wallet/trade, double-legged funding_sources/ last_record_ids, latest reviewed_at_utc and original call cut-off period, add new canonical receipt_proof_json/ receipt_id. Do not return the full-solated summary copy. Internal Native certificates of longer parentexpicires, but the call period for the outer SDK is still applicable and cannot be used to renew or sign permissions. Signature forgery, refunds, errors, changes in format/authorities/summary, cancellation, closing, clock/source/tip changes failed and the owner of Native released.

## Verify Border

Real Signet header fixtures independently rerun rolling 11 median of block, overwrite the height of the tip and history, the difference between father/self and range rejected. Rust's current high chain of receipt is currently containing/separating/risking a cfg (test) model, MTP getting signed with the original funding/HTLC syntax. Model vector signaturet-receipt-model-v1.json is clearly not a public financial certificate. Node independently checks the JCS, BIP 340 and common wirre declarations, and the browser chain/current receipt method remains a clear model. Actual signing tests only with local test wallet seeds and timely wiping of test buffers, for which the SDK product did not provide signature. This item shall not be counted as publicly available Signet funds, complete receipt process, fully funded reinstatement or independent audit approval. Phase8 – 9 Keep open.

See the subsequent increments.[Signing v1 Locally of Signet Secret Receipt Proposal](signet-receipt-proposal-v1.md). It is pre-existing, independently approved local signing and stict encryption history. This read-only interface itself does not produce signature/send/public permissions.
