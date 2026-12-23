# Native browser current receipt proof

REQ-006 / TASK-009; experimental regtest. This is the read-only foundation for the
existing optional receipt workflow, not a local/public signing or publishing API.
Frozen v1 wire schemas and Purity/Receipt/v1 digest rules remain unchanged.

BrowserSettlementReview.prepare_receipt_body(now_utc) MUST require an opaque current
paired settlement review with verified recorded history AND its independently bound
complete journal source. Its original source/current-risk deadline MUST still hold.
Outcome MUST be redeemed on both legs; refund, mixed/unknown, mempool-only, source-free
or reduced-history evidence MUST NOT produce a body. Cold isolation MAY permit this
read-only proof; it MUST NOT grant signing, recovery or publishing permission.

The body MUST have exactly the existing receipt_version, trade_id, order_id,
agreement_id, maker_pubkey, taker_pubkey, context, base_amount, quote_amount, price,
first, second and settled_time_mtp fields. Identity/price and gross agreed atomic
asset amounts MUST come from the validated original ORDER/TAKE/ACCEPT, including
first/second-to-base/quote profile mapping. Net payout amounts MUST NOT replace
agreed gross amounts. Each leg MUST commit funding_txid/funding_vout, redeem_txid,
block_hash/block_height and block_mtp from the authenticated active reference spend.
The block MTP MUST be independently derived from the already verified header path at
that redeem height. settled_time_mtp MUST equal max(first.block_mtp,second.block_mtp),
not wall-clock signing time. Receipt ID MUST be tagged JCS digest Purity/Receipt/v1.

Result format MUST be purity-browser-current-receipt-proof-v1 with receipt body/ID,
network_context, local author, bound journal_revision/writer_epoch/state/source
digests, both current tip hashes, current checked UTC and original clipped expiry.
Six permission fields MUST all be false: funds_authorized, broadcast_authorized,
secret_exposure_authorized, recovery_reactivated, inventory_release_authorized,
receipt_authorized. No keys, raw transactions or secret witness MAY be returned.

BrowserSettlementReview.verify_receipt_pair(first_json,second_json,now_utc) MUST
repeat current body/risk/source checks, verify both current normal signed wire events
with zero future tolerance, and reuse original order-protocol receipt-pair rules.
Original accepted transcript signatures MUST be checked at their original acceptance
window; expired ORDER MUST NOT erase recovery obligations. Receipt signature expiry
is checked at current UTC and MUST NOT be inherited from that historical window.
Events MUST be two distinct maker/taker purity-order TRADE_RECEIPT signatures,
matching original network context and exact current body/receipt ID. Either signature
order MAY be supplied. A valid signature on a different body/block/outpoint/amount or
MTP MUST fail. A deep reorg may invalidate current proof despite signatures remaining
historically valid; previous signatures MUST NOT replace new active chain proof.

Pair result MUST retain the same proof fields and six false permissions, with format
purity-browser-current-receipt-pair-v1 and maker_event_id/taker_event_id. checked UTC
MAY advance after asynchronous work; the original source expiry MUST NOT renew.
A proof generated earlier and a later pair check MUST retain their respective original
timestamps; evidence MUST NOT be rewritten to pretend simultaneous checks.

Both interfaces MUST remain sans-I/O and perform no signing, writes, inventory
release, recovery activation or relay transmission. Existing watcher/source/current
tip and held-writer checks MUST surround consumption. A completed pair is conditional
current evidence under the declared regtest risk policy, not global finality or price
oracle authority. Peer private proposals/intake, independent privacy consent, signature
factory/history, publication queue/consent/transport, recovery and index handling
remain separate browser implementation gates; receipts stay optional/default-off.
