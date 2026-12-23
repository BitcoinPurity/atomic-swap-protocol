# Owned funding preparation form v1

Status: regtest reference frontend, not a mainnet risk policy.

The form MUST collect canonical unsigned decimal strings for the funding fee,
local fee cap, change/CPFP reserve, and every `WalletFundingRiskPolicy` field.
It MUST NOT substitute floating-point values or silently choose safety limits.
The fee MUST be positive and no greater than the local cap; that cap MUST be no
greater than the policy cap. Amounts and counters MUST fit unsigned 64-bit values.

Inputs MUST be bounded positive ancestry locators, with exactly the fields in
`IsolatedInputLocator`, at most 32 distinct outpoints and at most 128 steps per
locator. Unknown fields, noncanonical integers and duplicate outpoints MUST be
rejected. These locators are hints; the original Native-backed readers MUST
prove ownership by the selected session key, ancestry and confirmed consumption
before requesting a signature. Root-wallet balance is not session inventory.

Initiator MUST leave `first_funding_height` absent. Participant MUST supply the
first-leg inclusion height; the original notice, confirmation/work policy and
tip-bound pre-sign checks in [participant-funding-v1](participant-funding-v1.md)
remain mandatory. Neither the form nor its submitted height is chain evidence.

Preparation MUST run within the original live watch callback and writer. A
paused, cold/recovery-only session or incomplete READY pair MUST NOT prepare new
funding. Editing a queued form MUST discard the request; editing during the
approval dialog MUST revoke that dialog. Approval MUST show the original
template digest and identifiers, amount, fees, current positive input evidence,
local risk limits, fee hints, deadline and unknown mempool/global UTXO limits.

The original encrypted signing intent MUST commit before signing. The completed
signature and frozen candidate MUST use existing wallet/SDK validation. An
unfinished operation MUST retain its history and MUST NOT automatically sign
again. Passive history MAY be read after restart; it MUST NOT grant activation
or prove that a candidate was frozen, broadcast or confirmed.

This operation MUST NOT upload signed raw to a chain service. Signed-transaction
disclosure, queueing, broadcast and notice transport remain separate approvals
under [funding-transport-v1](funding-transport-v1.md). A chain service receiving
signed raw can broadcast it; rejecting a later action cannot revoke that fact.
