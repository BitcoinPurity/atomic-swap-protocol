# Owned wallet refund preparation v1

`WalletWatchActions.prepareRefund(options)` is local regtest-only wallet signing.
It MUST operate in the original active writer callback, with the authenticated
wallet session, agreement and journal origin. Cold/recovery-only, stopped, paused
or settled sessions MUST NOT sign through this interface.

Options contain only `fee_sat`, `local_fee_cap`, `local_min_net_amount` and an
independent approval callback. Parameters MUST use canonical integers and pass
the existing Native refund plan and wallet signer template validation. The
refund leg MUST derive from the original frozen funding, not caller selection.

The local chain backend MUST obtain a verified current snapshot and complete
original HTLC script scan. The existing `BrowserRefundPlan` MUST prove the exact
frozen outpoint, agreed amount/script and no confirmed spend. The tip MTP MUST
be strictly greater than the agreed refund locktime. Wall-clock UTC MUST NOT
substitute for this condition. Fee and net-amount bounds remain the original
Native checks.

Approval MUST show the secret-free signing template and immutable public refund
plan. Signing MUST use the original owned refund key; neither a private key nor
secret preimage may enter the approval or external request. Exact current wallet,
source predecessors, journal revision/snapshot and reviewed tip MUST be checked
before approval, after approval, after strict intent persistence and around the
signer/result persistence. Original encrypted signing intent/history rules apply.
An action rejected or interrupted after intent persistence retains its last
record; it MUST NOT silently regenerate or reuse approval.

The result contains the refund leg, chain profile, unsigned-template txid and
local signed refund request. It MUST report `funds_authorized`,
`broadcast_authorized` and `secret_exposure_authorized` as false. It MUST NOT
queue an SDK action, disclose a signed transaction to a chain service, broadcast,
release inventory, expose a secret or activate recovery. Queueing, signed-raw
service disclosure and broadcast require subsequent independent runtime approvals.

This interface does not establish mempool absence, complete recovery, fee
replacement admission, mainnet safety or successful refund settlement.
