# Experimental Signet

REQ-006 / REQ-009 / TASK-010, Phase8 increment. Existing ORDER / TAKE / ACCEPT with
SettlementTermsV1 Byte Maintenance. Only fixed double Signet.

## Identity and independence

Maker Order Session nonce Only Original Identity with Mailbox. For each transaction MUST use another non-zero
32 Byte lowercase hex nonce birth HTLC Keys and Secrets. Two nonce MUST different. Order identity references
`maker_identity_nonce` MAY appears locally signed context, but MUST NOT enters event,
SettlementTerms, agreement_id, trade_id or Peer messages.

`derive_signet_maker_trade_public(seed, order_nonce, trade_nonce)` Return to original identity and this time
Independent HTLC Public key/ secret_hash, do not return secrets. `Context` The reference MUST is only used to fix
Signet, and you should be realistic about the man. TypMUST NOT carry this reference. Identity/content must be original
Signed ORDER Same, HTLC Personal keys, collection/refund scripts and Initiator secret_hash must be
The same branch as the independent one. READY, mailbox, notice use original identity/content. Redeem, refund
Use as a trade with original assembly. Cold Read & Restore MUST Keep this local reference without changing any signed sections.

## TAKE

`prepare_signet_take(seed, nonce, order, controls, draft, event_nonce, now_utc)` with
`sign_signet_take(seed, nonce, order, controls, draft, entropy, now_utc)` MUST From
ORDER Fixed role generation of two chain keys, collection/refund scripts, mailbox and only Initiator
secret_hash. MUST Re-use existing order to control viewing, revisions, availability, tailings, price limits, fees, risks
and the closing of verification, rejection of expired, cancelled, missing pre-discretion or conflicting orders. Do not return original or private key.

## ACCEPT

`prepare_signet_accept(seed, order_nonce, trade_nonce, ledger, take, draft,
event_nonce, now_utc ` and the corresponding ` sign_signet_accept (..., entropy, now_utc) `MUST
The raw maker identity and independent trade-off key, using the only common settlement to construct and swap verification.
LEDGER MUST Original sequenced using `public_signet_market_profile().asset_limits`.
MUST Rejects the recipientTAKE of the ledger, insufficient inventory, changed role, used in secret or used HTLC branch.
sign after MUST revalidate the original ledger appointment proposal and my own settlement ownership.

Output is preview/ original ACCEPT only, not letger, no reservation, no broadcast, no authorization READY,
Money or covert exposure. Application MUST Independently approved, strictly enduring intent and completed in atomic affairs
ACCEPT /Appointment/local branch binding to follow up process. This increment has not yet achieved the wallet interface.
Apply MUST to limit permanently the entire wallet TAKE / deal nonce does not cross orders, roles or trade for reuse,
Pure Native API does not cross the lidger global state, MUST NOT claims to be capable of detecting cross-order reuses.

## Compatibility

Existing external API continuation of only original regtest processes. No locally quoted context for Signet
Keep it with the derivatives. Failed to close the context with reference in old version, try signing without removing reference.
pure person signed context MUST Remove local references. The recipient only installs its own local references.
