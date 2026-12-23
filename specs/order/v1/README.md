# purity-order-protocol v1 (draft)

Experimental browser persistence is specified separately in [maker ledger](browser-maker-ledger.md); it does not alter wire v1 or approve new funds actions.

protocol=`purity-order`. All payload fields below are required unless marked optional; unknown payload fields rejected. Common envelope commits all fields. ORDER expires_at is order expiry; maker=author. order_id=ORDER.event_id.

| Type | Payload |
| --- | --- |
| ORDER | context, side(BUY/SELL base), price{N,D}, amount, min_fill, initiator_party, capabilities, contact |
| TAKE | order_id, observed_revision, fill_amount, base_amount, quote_amount, keysets, destinations, contact, constraints, optional secret_hash |
| ACCEPT | order_id, take_id, trade_id, fill_amount, price, settlement, agreement_id, reservation_deadline |
| REJECT | order_id, take_id, reason_code; optional retry_after |
| ORDER_UPDATE | order_id, revision, previous_update_id, remaining_amount, reserved_amount, status |
| CANCEL | order_id, revision, previous_update_id, reason_code |
| TRADE_RECEIPT | receipt_id, receipt_body |

capabilities `{swap_versions,template_ids}` arrays sorted unique strings. TAKE keysets = array sorted chain_profile of `{chain_profile,redeem_pubkey,refund_pubkey}` (compressed33); destinations analogous `{chain_profile,payout_script,refund_script}`. Both chains present exactly once. constraints `{swap_versions,template_ids,min_lock_gap,max_lock_gap,latest_first_funding_utc,latest_second_funding_utc,latest_reveal_utc,risk,fees}`; fees sorted per-chain objects `{chain_profile,max_fee,min_net_amount,min_cpfp_reserve}`. Risk structure in swap risk spec. TAKE contains no independent role field. Accepted terms MUST meet every TAKE constraint and ORDER mapping.

In v1, ACCEPT `risk` MUST equal TAKE `constraints.risk` exactly. This avoids ambiguous negotiation of incomparable observation modes and budgets; each application MAY apply stricter local gates before funding or revealing. ACCEPT deadlines MUST be no later than the corresponding TAKE latest deadlines; `T1-T2` MUST be within the inclusive TAKE lock-gap interval. Per-chain `fee_cap` MUST NOT exceed `max_fee`, `min_net_amount` MUST NOT fall below the TAKE minimum, and `cpfp_reserve` MUST NOT fall below the TAKE minimum. The taker's key and destination for each leg MUST match the role-specific field in TAKE.

ORDER context IDs derive envelope context. All later events resolve context from referenced ORDER. Contact owner=event author. TAKE author=taker; ACCEPT/REJECT/CANCEL/UPDATE author=maker. TRADE_RECEIPT only maker/taker of referenced agreement. Unknown/mismatching role is rejected even with valid signatures.

The current market is `BTC1/BTC`, as defined in the [wire context](../../common/wire.md#context-and-profile-hashes). BUY and SELL are with respect to the BTC1 base asset. The BTC quote asset supplies the price units.

## Price and fills

S=10^base_decimals (0..18), N/D quote minimal units per whole base, gcd(N,D)=1. Positive u64 N,D,amount; checked u128 for b*N and S*D, no rounding. quote=b*N/(S*D); fill_step=(S*D)/gcd(N,S*D). amount/min_fill/fill divisible by step, step<=amount, min_fill<=amount, all results <= chain MAX_MONEY. min_fill is mandatory except fill==remaining AND reserved==0; dust and net fees still apply. BUY/SELL refers to maker buying/selling base; terms map amounts independently of generic Initiator role.

## Maker inventory

Initial remaining=amount/reserved=0 inferred once; receiving old ORDER never overwrites state. available=remaining-reserved. Maker alone decides acceptance, atomically persists reservation+ACCEPT+outbox before send. Concurrent TAKE serialized; same TAKE returns same ACCEPT. Amount conflicts reject, no relay authority. ACCEPT deadline strictly before first funding deadline. Before READY it limits negotiation; after READY/funding its expiry cannot release recovery obligations.

Revision 0 implicit ORDER. Revision 1 previous_update_id=order_id. Each subsequent CANCEL/UPDATE revision increments one and references previous control event. Missing predecessor -> pending+fetch; same revision different event -> equivocation, stop new TAKE/accept. CANCEL terminal; replacement means new ORDER. A valid CANCEL received with a missing predecessor still suppresses new fills while history is fetched. Cancellation/expiry never undo existing ACCEPT.

Public statuses OPEN/PARTIALLY_FILLED/RESERVED/FILLED/CANCELLED are maker declarations; EXPIRED is local time derivation. FILLED only when remaining=0. Refund/confirmed cancellation releases reserved, not previously settled remaining. Confirmation reorg triggers recovery and conservative reservation; no automatic re-opening of terminal orders. Expired order release needs local journal, not public UPDATE. Public updates are not trade evidence.

## Roles and replay

ORDER initiator_party immutable, default maker. Taker Initiator must provide secret_hash in TAKE; otherwise TAKE MUST omit it and maker selects fresh hash in ACCEPT. Rejected/unaccepted expired hashes retired, accepted secrets retained for recovery. Initiator locks earlier/longer but owns the final price option; Participant is exposed to its exercise decision. Neither role is universally fair.

## Receipt negotiation

See swap receipt flow. Two normal signed TRADE_RECEIPT events with identical body and recomputed receipt_id; outer event IDs/nonces may differ. Single signature is a unilateral claim. Index by funding outpoint pair as well as receipt_id; reorg invalidates chain evidence. Voluntary public signature consent required; no receipt requirement for settlement.
