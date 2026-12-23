# Complete workspace history review, v1

Status: standalone Native/browser runtime accepted; funded and complete lineage/install acceptance pending.
REQ-006 / REQ-009 / TASK-010 / Phase 8 A10.

`BrowserWalletRecoveryWorkspace.reviewWorkspaceHistory(verifier, {signal?})`
MUST review the immutable encrypted workspace held by this handle. It MUST NOT
open ordinary wallet/session/SDK databases, acquire a writer or lease, sign,
fetch chain data, publish messages, or restore trading authority. It MAY read its
already-open quarantine workspace store before and after review to reject a
changed source. It MUST capture verifier functions, the original signal and one
wall-clock UTC second before the first asynchronous boundary. The embedded
original archive review MUST use that same second.

The report format is `purity-wallet-recovery-workspace-history-v1`. It contains
workspace/archive/wallet IDs, `evaluated_at_utc`, the complete original archive
report, and `sessions`, `sdk_rows`, `recovery_rows`, `orders`,
`unreviewed_sdk_rows`, `unreviewed_recovery_rows`. Each inventory MUST retain the
container's original sorted keys, including null, orphan and unknown rows.
It MUST NOT return row values, encrypted records, ledger JSON, secret keys,
preimages, signed context JSON or raw transactions. Returned data is frozen.

For each owned created SDK source with both original and current records,
review MUST authenticate both sealed records against the immutable original
session and initial signed agreement, and enforce the existing full retained
history rules. It MUST compare checkpoints from independent obligations and
reference readers. Queue totals/pending counts and the monotonic funding and
exposure flags MUST describe the current sealed snapshot. An authenticated SDK
history is not evidence that its recovery registration graph was resolved:
`registration_lineage_verified` remains false in this standalone container.

Maker SDKs MUST also match their authenticated parent order. Existing original
projections require retained projection and SDK-pair checks. A legacy original
wallet ledger followed by a current projection MUST use the dedicated ledger
projection pair contract, with `source_order_revision: null`. The implementation
MUST NOT fabricate an original projection or revision. With neither projection,
it MUST validate the existing immutable wallet ledger pair. A required original
projection lost from a present SDK pair is an error, not an authenticated pair.

Known ownership/commit/retry/refund-sign/refund-send/redeem-sign/redeem-send rows
MUST have exact routes and nonce shapes. For an owned created SDK with both
snapshots, all seven original sidecar readers MUST authenticate their records;
the returned count MUST equal the scoped row count. Existing sidecar/SDK linkage
rules MUST verify signatures, candidate/attempt/delivery identities, writeback
revisions and pending or network-reconciliation obligations. Missing origins or
SDK snapshots MUST remain explicitly unresolved. Corrupt authenticated records
MUST reject review; errors MUST NOT be converted to successful empty history.

A `wallet-install` row MUST have the exact archive/wallet/source route. Its
existing sealed v1/v2 reader MUST authenticate the intent, recovered root and
v2 SDK manifest. Standalone workspace data does not contain the required
lineage graph: the row MUST be `intrinsic-only`, with
`reason: missing-lineage-source` and `source_graph_verified: false`, and MUST
remain in `unreviewed_recovery_rows`. This is not installation acceptance.

Unknown rows MUST remain `unreviewed`. Known records without authenticated
owners/references MUST remain `orphan`. Null current SDK records MUST remain
`missing`; a present SDK without an original baseline MUST remain
`missing-baseline`. Neither absence nor missing dependencies implies no funds,
no pending action or release of inventory.

`records_validated`, `runtime_restored`, `source_latestness_verified`,
`funds_authorized`, `signing_authorized`, `broadcast_authorized`,
`secret_exposure_authorized`, `inventory_release_authorized`, `receipt_authorized`
and `recovery_reactivated` MUST remain false; `recovery_only` MUST remain true.

Cancellation, close and a changed immutable container MUST reject the operation.
The report is evidence about this historical container, not current chain state
or latestness. Full G/S lineage, installation-source resolution, all record
families on funded data and new-device recovery remain separate mandatory A10
acceptance work; this contract does not redefine their completion criteria.
