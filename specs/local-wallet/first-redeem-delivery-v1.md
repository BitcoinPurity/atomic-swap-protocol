# Owned wallet first redeem delivery v1

`WalletWatchActions.dispatchFirstRedeem(options)` MUST require the original active
Initiator callback, authenticated wallet/negotiation/journal origin, durable
exposure marker, exact Native-validated first redeem queue and corresponding
completed owned `SIGN_HTLC_SPEND` history. Cold, paused, settled or stopped
contexts MUST NOT use this ordinary delivery interface. Existing recovery
isolation MUST NOT be cleared by reading disclosure history.

Options are exactly `{risk_request_json, policy, approveDisclosure, approve}`.
Policy is the SDK `FirstRedeemPolicy`; callbacks and policy MUST be captured before
asynchronous work. UTC monotonicity, a single real monotonic 30-second window,
evidence expiry and cancellation MUST bound both grants and all uploads.

Before disclosure approval the client MUST recheck both chains with the original
secret-free signature, exact transaction template and fresh risk/fee evidence.
The `DISCLOSE_SIGNED_FIRST_REDEEM` request MUST bind session, trade, agreement,
endpoint, txid, wtxid, exposure ID, SHA256 of the exact risk JSON UTF-8 bytes,
SHA256 of signed transaction bytes, policy and expiry. It MUST contain
`secret_will_be_public: true` and `service_can_broadcast: true`. The request MUST
NOT contain the preimage or assembled signed transaction. A raw preflight is
already secret disclosure, even if no broadcast follows.

Refused disclosure MUST cause zero raw requests and no new disclosure record.
Accepted disclosure MUST be encrypted and committed with strict durability before
invoking the SDK delivery operation. SDK `BROADCAST_REDEEM` approval is independent
and MUST bind the exact queued action/template with fresh dual-chain and node
policy evidence. Refusal MUST NOT cause any raw upload. The completed signature
MUST be reused; delivery MUST NOT request a new signature or clear exposure.

The wallet MUST persist a separate strict attempt before every raw preflight or
broadcast and recheck sources after the commit before fetch. The raw gate MUST
accept only the exact queued transaction on the second-leg endpoint. SDK attempt
persistence MUST precede raw upload; wallet source checks MUST surround SDK
commits. These separate databases MUST NOT be described as an atomic transaction.
Source changes or storage failure MUST prevent the next upload and retain the
last committed marker, queue and attempts. An attempt can exist even when no
network request was made.

Once the preimage is disclosed, the SDK's subsequent chain checks focus on the
target chain as specified by its delivery protocol. Wallet source checks still
apply. Failure after disclosure MUST preserve the exposure marker and unresolved
financial obligations; it MUST NOT reset the swap to an unreleased state.

History MUST distinguish approved, attempted, completed and unknown operations.
Only observed `accepted`, `rejected` or `unknown` service responses may populate a
completed result. Accepted/rejected results require a recorded broadcast attempt;
no missing response may be fabricated as acceptance. Accepted is not confirmed or
settled. No retry, outbox acknowledgment, inventory release, receipt or price
record is implied. Any retry requires fresh independent grants.

`getFirstRedeemDisclosures(session_id)` MUST authenticate and decrypt bounded
history (at most 32 records, 16 attempts each), reject malformed/context-mismatched
records, and return metadata with all three authority flags false. History MUST
NOT contain raw transaction bytes or preimages and MUST remain readable after
cold reopen without granting financial authority. Disclosure records and SDK
history MUST retain the original transaction and exposure commitments.
