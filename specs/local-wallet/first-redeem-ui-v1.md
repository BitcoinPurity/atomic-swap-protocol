# Owned wallet first redeem UI v1

The static reference page MUST use the original owned wallet watch and approved
first-redeem queue/delivery APIs. It MUST NOT bypass Native script/signature,
current dual-chain risk, fees, origin or strict persistence gates. Only the
Initiator may initiate this workflow; Participant controls MUST remain disabled.
A current own funding confirmation alone MUST NOT establish second-leg safety.
The queue API MUST perform the complete dual-chain check before either grant.

The form MUST use canonical integer strings for fee, cap, net amount, trade value,
clock, timelock budget, confirmations, work, fee rates and node versions. Booleans
MUST be explicit. Local bounds MUST remain within the signed agreement's clock
and latest-reveal constraints; chain risk minima MUST still be enforced by Native
review. No floating point, raw secret, private key or raw signed transaction input
may be accepted. Original signed funding notices MUST be obtained from owned
records/history inside the active watch, not from an editable pasted notice.

Signing, revealing/queueing, service disclosure and broadcasting MUST each require
an independent dialog. Signing MUST show the secret-free template and current
dual-chain risk/fee evidence. Reveal MUST describe durable exposure-before-witness
ordering, irreversibility after network disclosure and local queue-only effects.
Service disclosure MUST explain that preflight reveals the secret and enables
the service to broadcast. Broadcast MUST distinguish service acceptance from
confirmation/settlement and warn that unknown is not proof of no disclosure.

The existing signed UTC interval is a hard validity window, including time spent
in dialogs. Dialogs MUST close by the earlier of that upper bound, proof expiry,
service grant expiry and enclosing cancellation/30-second budget. The page MUST
NOT silently extend the signed bound, refresh an already approved interval or
freeze the real clock. A short (for example two-second) window may be unsuitable
for manual approval; users must choose appropriate bounds during negotiation.
Changing an existing agreement to accommodate approval latency is prohibited.

Editing any pending form MUST revoke that page's pending approval and request.
It MUST NOT rewrite persisted signatures, exposure, queue or attempts. Once a
queue exists, the fee, local cap and minimum net amount MUST match the original
signed request; delivery form edits MUST NOT appear to change the signed spend.
Risk/fee-rate policy may be independently reviewed again for delivery.

A refused signature may allow a new explicit request only if authenticated
history establishes no signature or incomplete attempt. A refused reveal retains
any signature and MUST NOT automatically re-sign or reconstruct a queue. Failure
with ambiguous persistence MUST block automatic signing and require history or
separate recovery. Existing exposure and financial obligations MUST be retained.

History reads MUST authenticate the original session and suppress results after
lock/session changes. They MUST NOT select a historical candidate or reactivate
queue/delivery authority. Locking MUST clear pending requests, dialogs and visible
transaction/history metadata. Cold reopening MUST keep ordinary financial actions
disabled. No UI result may imply automatic retry, outbox ACK, inventory release,
trade receipt or completed trade price.
