# TASK-010 Static browser application and wallet workflows

Requirements [REQ-004–009, REQ-011](../../input/requirements.md). Phase 8.

## Scope

- Implement the static workbench and local encrypted wallets for orders, agreements, READY exchange, observation, funding, redemption, refunds and progress.
- Preserve original signatures, approvals, transaction candidates and delivery evidence across failures and cold opens.
- Bind new obligations to explicit authority, supported network profiles and current policy. Keep isolation and protective operations available according to the recovery contracts.
- Support portable backups, original-case recovery, independent writer control and read-only review of restored evidence.
- Expose the separate public Signet presentation specified by [TASK-013](TASK-013.md) and [TASK-014](TASK-014.md).

## Validation

Use browser integration and controlled regtest coverage for approval, refusal, timeout, unknown results, reload, lock, stale observation, reorg, conflict, recovery, accessibility and cross-browser behavior. See the [browser architecture](../browser-architecture.md), [wallet specifications](../../specs/local-wallet/), [recovery guide](../recovery.md) and [testing guide](../testing.md).

## Status

The experimental web application and regression suites are available. Supported scenario results are distinct from overall acceptance and independent security review.
