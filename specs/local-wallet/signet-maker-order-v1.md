# Exportal himself Signet ORDER

REQ-006 / REQ-009, Phase8 increment. Do not change freeze. Fixed Bitcoin Core/Bitcoin Purity
Signet chain/asset profile. Mainnet is disabled.

## Native

`prepare_signet_maker_order(session, draft, event_nonce, now_utc)` MUST Use
`public_signet_market_profile` two files ID complete asset forms, reused
ORDER integer, amount, min_fill Prices, role, mailbox, 24 Hour validity and format verification.
session only `identity_pubkey`, `role`, `contact`. This preview does not prove private key ownership. An optional fifth argument, `network_context`, selects the exact supported original context when replaying a historical intent. New ORDER signing uses the current BTC1/BTC context. An unknown context is rejected.

`sign_signet_maker_order(seed, session_nonce, role, draft, entropy, now_utc)` MUST
From existing Signet branch identity and contact, recreate the same preview and sign event_id. ♪ Oh, seed for ♪ 32 bytes,
session_nonce Non-zero 32 bytes lower hex, role is initiator or participant, entropy
Byte lowercase with 32 noce/aux. Enter a copy of the seed, private key and its hex MUST to clear in situ.
Return value is original only ORDER. MUST NOT Contains secret_hash, secret or wallet/HTLC private key.

`verify_signet_maker_order(seed, session_nonce, role, draft, event, now_utc)` MUST
Independently born, rebuilt created_at of the same body, authenticate canonical bytes, event_id and signatures,
and original created_at MUST not later than current UTC. Historical expired orders MAY Verify, MUST NOT Extension.
The public entrance to regtest still accepts only the original regtest profles.

## Wallet API

`stageMakerOrder(nonce, role, draft, approve, signal?)` MUST Use the active personal wallet,
Generate random events, nonce/aux freeze this draft, complete preview and 30 seconds to approve deadline, request individually
`SIGN_SIGNET_ORDER` Ratification. Rejection, cancellation, locking, wall clock retreat, expiry or change of source MUST
Stop New Signature. Keep decryption feed pending approval MUST NOT.

After approval MUST encrypted retention of intended intent in strict matters, signature, self-check and final submission
Signed originals only return. Share unique with signed `maker-order/wallet_id/session_nonce`
slot. With any intention of nonce MUST to prevent re-signature. Signature/writing failed MUST Reservations submitted
Intent, MUST NOT automatically retry, overwrite or delete. This increment did not restore the signed interface intended.
Authorize not to authorize release, READY funds, confidential exposure or stocking appointments.

`getMakerOrder(nonce)` MUST Decrypt and recreate preview. Signed state also MUST Verify original signature.
Cold-reading and encrypted restoration of copy MAY Read original, MUST NOT For readactivation or resignature. Original with existing
encrypt export, original seed-only backup does not contain the journal.

This increment is not attached TAKE / ACCEPT, has a branch, has part of the transaction or has been issued UI. Follow-up marker identity
The binding of a secret to each transaction of independence MUST is otherwise verified, MUST NOT re-uses a session of security to
Multiple ACCEPT.

## Completed volume increment

Add a new local negotiation to sign MUST compliance [Capacity set-up before signing](signet-intent-capacity-v1.md) Retain with Strict services the original v1 intent to offset the resource consumption statement/account growth with a separate resource line. The old record format and time/signature rules remain unchanged.
