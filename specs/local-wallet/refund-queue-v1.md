# Owned wallet refund queue v1

`WalletWatchActions.queueRefund(request_json, options)` MUST require the original
active owned wallet writer callback. The wallet session, signed agreement,
journal origin, current negotiation predecessors and frozen funding MUST remain
authenticated. Cold/recovery-only, paused, stopped or settled contexts MUST NOT
queue through this interface.

The exact fee, local cap, minimum net amount and signature MUST correspond to at
least one completed authenticated `SIGN_HTLC_SPEND` history entry for the refund
branch of this frozen funding txid/vout and leg. Incomplete or truncated signing
history MUST NOT establish that correspondence. No remote signature or signature
for another branch, outpoint, leg or fee may substitute. The existing Native
refund review MUST independently verify the cryptographic signature, original
script/payment and current strict MTP maturity; history matching alone is not a
signature verifier.

A new queue action MUST require independent `QUEUE_REFUND` approval of the exact
Native refund record, original trade/agreement, writer epoch/revision, owned
session and current expiry. Approval is bounded by UTC, a monotonic 30-second
budget, the reviewed evidence expiry and cancellation. The approval callback MUST be captured before asynchronous preparation; later
mutation of its options object MUST NOT replace consent. Nonboolean approval MUST
fail. Refusal MUST leave no new queued refund. Source or writer changes during
approval MUST reject before accepting consent.

The original SDK MUST re-review the current chain and persist its encrypted
refund record/outbox before returning the action. The wallet MUST recheck its
sources and frozen funding after the SDK operation. Wallet and swap journals are
in separate databases; this MUST NOT be described as a cross-database atomic
transaction. A failure after SDK persistence retains that record and does not
authorize delivery or erase it. Later delivery MUST revalidate current sources.

An identical existing SDK queue may return the same action without another
approval or signature. It MUST NOT alter the original action or acknowledge it.
The result MUST keep `funds_authorized` and `broadcast_authorized` false. Queueing
MUST NOT send signed raw bytes to a chain service, broadcast, expose a preimage,
release inventory or activate recovery. Signed-raw service disclosure and
broadcast remain separate subsequent operations.
