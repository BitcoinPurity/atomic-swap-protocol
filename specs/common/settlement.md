# SettlementTermsV1 and clock domains (draft)

Exactly one terms object is shared by order and swap. Hash excludes no fields: agreement_id=TaggedHash(`Purity/Settlement/v1`,UTF8(JCS(terms))). Terms contain no self-hash/signatures. ACCEPT embeds terms and agreement_id; recipients MUST recompute. No funding txid in terms.

Required fields:

| Field | Type / constraint |
| --- | --- |
| terms_version, swap_version | `1` |
| template_id | `p2wsh-sha256-cltv-v1` |
| trade_id, order_id, take_id | hex32 |
| context | full network context body from wire |
| maker_pubkey, taker_pubkey | x-only keys |
| initiator_party | maker or taker, equal ORDER |
| first, second | Leg objects, distinct profile IDs, first funded by Initiator |
| secret_hash | hex32 SHA256, never preimage |
| secret_size | `32` |
| deadlines | first_funding_utc, second_funding_utc, latest_reveal_utc |
| risk | RiskRequirements object from risk spec |

Leg: `{chain_profile,asset_profile,amount,redeem_pubkey,refund_pubkey,payout_script,refund_script,refund_locktime,fee_cap,min_net_amount,cpfp_reserve}`. ECDSA keys compressed33; v1 payout/refund scripts P2WPKH. amount u64 within MAX_MONEY, positive; fee cap and reserve in minimal asset units; amount-fee_cap >= min_net_amount > dust. Refunder controls funding/change; recipient controls redeem key. No reuse across chain/role. first.refund_locktime > second.refund_locktime, both in [500000000,4294967295]. swap semantically checks role/side/payment mapping, constraints and budgets; order validates shape and recomputed digest only.

trade_id=TaggedHash(`Purity/Trade/v1`,order_id32||take_id32||ACCEPT.nonce32). Maker nonce is exactly ACCEPT envelope nonce. Construct trade_id then terms then agreement_id then ACCEPT, avoiding circular hashes.

## Clock domain rules

created_at/expires_at/reservation_deadline and `*_utc` are wall-clock Unix UTC seconds, no leap seconds. Refund locktime is chain timestamp finality value, not a UTC deadline proof. Retry elapsed uses monotonic process time and is never serialized as UTC.

Message future tolerance default 120s only in reference testing policy; created_at <= UTC estimate upper bound + tolerance. Trade action MUST occur with conservative local UTC upper bound strictly less than its deadline and all other gates true. Message expiry MUST NOT be extended by tolerance. Clock jump/unknown uncertainty disables new funding/first reveal, not observation or recovery. On restore reacquire clock/tips, never reuse stale monotonic elapsed.

Refund tx MUST have nLockTime >= contract locktime and nonfinal input sequence. Next-block finality requires tip.MTP > tx.nLockTime, not >=. UTC now alone cannot authorize refund. UTC and MTP may only be related through explicit advance/lag risk assumptions. Deadline expiry stops new cooperative actions, not monitoring of released transactions. Runtime elapsed budgeting assumes a bounded scheduler/clock; it is not chain consensus.
