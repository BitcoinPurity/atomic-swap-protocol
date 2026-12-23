# Experimental taker reply and independent binding UI v1

The static regtest page selects the local session that signed the original TAKE. Receive/read MUST use [the protected reply adapter](take-replies-v1.md), original wallet identity and saved relay settings. Reception and historical reading MUST NOT bind a session, send PUBLISH/READY or authorize funds.

The page displays each authenticated ACCEPT/REJECT event ID, original signed content and source count. ACCEPT displays exact BTC1 fill quantity, price and agreement digest; REJECT displays the signed reason. Source metadata is not a completed-trade proof. Distinct valid replies are shown as conflict, never resolved by relay priority or event arrival order. Existing binding/history stays intact. Missing/unverifiable history suppresses binding.

Only one unconflicted ACCEPT with no original binding/decision MAY enable the independent bind button. The adapter still checks current expiry, reservation, original TAKE, owned keys/scripts/hash and full Native settlement commitments at action time. A UI button is not a safety proof.

BIND_ACCEPT dialog MUST show exact order/TAKE/ACCEPT, maker and local identity, session, role, exact BTC1 fill and price, agreement digest, both chain lock timestamps, UTC funding/reveal/reservation/expiry deadlines, and full double-chain amounts/scripts/keys/fees/risk terms. The dialog starts at its heading, supports Escape/refusal and adapter cancellation/expiry. Locking or changing wallet/session cancels the pending scope and clears displayed reply data. Refusal leaves passive replies with no decision or binding.

After protected atomic commit, the page reads back authenticated history/decision and displays the original binding. It MUST disable rebinding, including after cold reopen. Historical reads MUST not need a new discovery round, re-sign, renew deadlines or authorize funds. Conflict after binding retains the original decision while disabling new binding.

This UI does not enable READY, funding, secret reveal, redemption, inventory release or receipts. Maker REJECT production/transport, current conflict handling in funds runtime, complete funds/recovery UI, actual dual-Core user flows and complete Phase8/9 gates remain required. Mainnet is disabled.
