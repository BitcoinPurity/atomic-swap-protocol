# TASK-012 Protected control after wallet recovery

Requirements [REQ-006, REQ-009](../../input/requirements.md). Phase 8.

## Scope

Restore access to supported original-case protective actions after wallet recovery. Validate the archived records and current state, preserve prior authority and durable history, and require the applicable new approval for subsequent actions.

## Validation

Cover the original-case recovery contract, restored-copy isolation, writer takeover, failed and interrupted approvals, recovery of the original transaction candidate and controlled cross-browser cases. See the [control recovery specification](../../specs/local-wallet/control-recovery-v1.md) and [recovery guide](../recovery.md).

## Status

Local protected recovery acceptance was recorded on 2026-10-27. Broader browser, live-chain and independent audit gates remain separate.
