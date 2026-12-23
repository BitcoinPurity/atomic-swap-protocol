# Owned funding transport UI v1

Status: regtest reference frontend. This specification extends
[funding-transport-v1](funding-transport-v1.md) and
[funding-form-v1](funding-form-v1.md); it does not change wire protocols.

The UI MUST use the original owned live watch callback and writer for queue and
broadcast. It MUST NOT construct a second watcher to activate a cold session.
The UI MUST enable queue only after a locally successful original freeze and
current unpaused, non-recovery-only, paired READY observation. Broadcast MUST
additionally require a successful queue result. These UI checks do not replace
the original wallet/Native/SDK gates.

Each explicit operation MUST collect the original input locators, optional
Participant first-leg inclusion height and a fresh explicit integer fee policy.
`target_blocks` MUST be in 1..1008, `min_sat_per_kvb` MUST be positive, maximum
MUST be no smaller than minimum and no larger than 2100000000000000. Estimate
requirements MUST be boolean. The form MUST NOT modify the frozen candidate or
its agreed amounts, fee or settlement terms. Locators MUST still be proved by
the original chain readers; typed text is not chain evidence.

Queue requires local `QUEUE_FUNDING` approval for the original candidate and
the current Electrum assessment. The UI states that approval saves the locally
checked candidate. Queue consumes no disclosure approval.

Broadcast requires separate disclosure and `BROADCAST_FUNDING` approvals for
the exact candidate and recipient. The dialogs identify the original action,
trade, agreement, txid, wtxid, fee, assessment and expiry. The user may refuse
either broadcast approval. Form edits, wallet locking, timeout, watch
termination and source changes revoke pending consent. Preserve existing
encrypted history when consent is revoked.

The UI distinguishes service acceptance from chain confirmation. An unknown
result directs the user to check the original transaction on the selected
Electrum service. The same attempted candidate is retained for reconciliation.

Passive history MUST show original per-operation statuses, endpoint, candidate,
signed-raw attempts and result. It MUST NOT return or display signed raw, private
keys or preimages. Cold history MUST NOT enable queue, broadcast or general
recovery activation; original observation/refund obligations remain.

Historical frozen-funding observation MUST validate the original candidate at
its immutable `frozen_at_utc` before rebuilding the historical READY-bound
funding plan at that same time. The journal's older creation-time context MUST
NOT reject a READY legitimately signed before freeze. The observation itself
MUST still reject time before freeze, stale/incomplete/wrong-chain scans or an
altered candidate. This does not grant present queue/broadcast/reveal authority;
those actions MUST still consume fresh current evidence and original SDK gates.

Synthetic policy acceptance is not Core mempool acceptance. Mainnet, complete
reveal/redeem/refund UI, recovery and Phase9 independent audit remain gated.
