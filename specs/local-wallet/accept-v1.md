# Experimental owned ACCEPT primitives v1

`prepare_wallet_accept(profiles_json, asset_limits_json, public_session_json, ledger_json, take_json, draft_json, nonce, now_utc)` returns unsigned body and funds_authorized:false. `sign_wallet_accept(seed, session_nonce, material, profiles, limits, ledger, take, draft, entropy, now)` returns a standard signed ACCEPT after repeating that preflight and validating the resulting ledger proposal and owned wallet binding.

The caller MUST provide an original maker identity's independently allocated per-fill session and authenticated current local ledger; root/wallet runtime still must enforce origin, single-use, user consent and atomic persistent reservation/outbox. These pure primitives do not themselves persist a reservation, bind a session, send ACCEPT or fund an HTLC.

## Deterministic terms

Draft contains exactly expires_at, reservation_deadline, first_locktime, second_locktime, first_funding_utc, second_funding_utc, latest_reveal_utc, all canonical integer strings. Locktimes are absolute chain timestamps for the existing v1 template; UTC negotiation deadlines are not chain MTP or observed tips. All risk/fees and sufficient lock headroom are checked by the existing swap agreement validator. Current risk/fee/UTXO observations remain mandatory before real funding/reveal.

Roles derive solely from signed ORDER.initiator_party. Maker Initiator uses the allocated session's own secret_hash; otherwise TAKE's creator hash is used. The allocated Initiator secret remains in encrypted local session material used to reconstruct its public hash. No preimage enters the draft, settlement terms, returned ACCEPT or an external signing request. First asset derives from maker side and initiator party. Each leg binds exact asset/chain profile, base/quote amount, role-specific maker-owned/taker-committed ECDSA keys and payout/refund scripts, timestamp lock, fee cap, gross-minus-cap net and CPFP reserve. Risk equals TAKE constraints. Template/swap versions remain the existing v1.

Trade ID is tagged hash of ORDER ID || TAKE ID || ACCEPT nonce; agreement ID is the unique common SettlementTerms digest. All terms and original order/taker linkage, price, fill, reservation deadline and IDs are signed in the standard ACCEPT envelope. The common unsigned validator checks complete event schema/commitments before private signing. No duplicate settlement schema is introduced.

## Inventory preflight

Native replay of current maker ledger MUST reject closed/expired/non-takeable view, stale observed revision, already accepted TAKE, reused secret hash, full entry capacity, insufficient availability or invalid fill/tail quantum. A cloned Inventory reserve checks the proposal without mutating caller state. Timestamp/reservation/expiry/deadline constraints must remain within original ORDER/TAKE and fixed negotiation constraints. Invalid roles/keys/scripts/timelocks and overflow fail before release.

After signing, prepare_browser_order_accept validates complete original TAKE/ACCEPT semantics and derives the next reserved ledger; validate_wallet_swap_binding checks actual seed/session keys, identity, role, hash and destination ownership. The signer returns only ACCEPT, never keys or a secret. This is not evidence of user-approved or persisted inventory; the next wallet adapter must atomically install reservation plus accepted outbox against exact predecessors before exposing a send action.

Four BUY/SELL × maker/taker Initiator mappings are supported. Source origin, antireplay/single-session lifecycle, private sender/receiver, application approval and recovery/latestness are wallet/application responsibilities. Mainnet remains disabled and full Phase8/9 gates remain open.
