# Experimental owned TAKE primitives v1

This regtest-only Native/WASM interface supports the future wallet negotiation adapter. It does not change wire v1, send messages, allocate reservations, accept agreements, bind sessions or authorize funds. It is not the completed Phase8 negotiation UI.

## Public review

`prepare_wallet_take(profiles_json, asset_limits_json, public_session_json, order_json, controls_json, draft_json, nonce, now_utc)` returns `{body, quote_amount, fill_step, funds_authorized:false}`.

Draft MUST contain exactly `observed_revision`, `fill_amount`, `expires_at`, and `constraints`. Integers are canonical u64 decimal strings. Constraints use the existing TAKE schema without introducing a second definition. Public review MUST validate the independent Bitcoin Core/Bitcoin Purity regtest market, signed original ORDER and current controls through the discovery projection. Revision MUST match that current projection and the order MUST permit local selection. This is not proof of globally current inventory; maker acceptance is still required.

The fill MUST be positive, satisfy the exact integer price step and not exceed remaining minus reserved. A fill below min_fill is permitted only when it equals all remaining and reserved is zero. The quote MUST be computed without rounding. Keys/destinations MUST contain both chain profiles once in sorted order, with valid compressed ECDSA redeem/refund keys and the user's P2WPKH payout/refund script derived from the supplied wallet public key. The current v1 destination is the wallet funding address; this does not claim fresh destination addresses for each session.

The role is derived exclusively from signed ORDER.initiator_party. Taker Initiator MUST commit its own secret_hash; Participant MUST omit secret_hash from the wire payload. No private preimage belongs in public review or the signed event. Contact MUST be reconstructed from the local identity, encryption public key and mailbox salt, including exact mailbox/key-id commitments. An owned maker-fill origin or an identity equal to maker MUST be refused as a taker.

TAKE expiry MUST be later than now and no later than both ORDER expiry and latest_first_funding_utc. The first/second/reveal UTC deadlines MUST be strictly ordered; lock-gap bounds and chain capability arrays MUST satisfy existing v1 rules. Risk/fee entries MUST name the two chain profiles in sorted order. For each chain, gross and min_net_amount MUST satisfy the locally approved dust threshold, max_fee plus min_net_amount MUST not exceed gross, and min_cpfp_reserve MUST not exceed local MAX_MONEY. These are proposal consistency checks, not current fee estimation, chain observations or a reveal safety decision.

## Owned signature

`sign_wallet_take(seed_hex, session_nonce, signer_material_json, contact_material_json, profiles_json, asset_limits_json, order_json, controls_json, draft_json, entropy_json, now_utc)` returns a standard signed TAKE.

Signer material is the existing wallet signer format; private Participant material requires explicit null secret_hash. Contact material and nonce/aux entropy reuse the existing maker types. The signer MUST derive both chains' keys/scripts and identity from the actual supplied seed/session material, reconstruct its encryption contact, run public review and complete wire preflight before BIP340 signing. The signed result MUST then pass wire verification and order-protocol TAKE checks. No seed, identity key, encryption key or preimage may be returned.

The caller MUST supply fresh CSPRNG nonce/aux and enforce root profile pins, one-session use, independent user consent, encrypted intent-before-signature persistence, matching prepared body and exact predecessor checks. Those persistent wallet/runtime controls are not implemented by these pure primitives. A signed TAKE MAY later be carried through the existing PRIVATE/mailbox transport only after separate authorization. Signing alone grants no transport or settlement capability.
