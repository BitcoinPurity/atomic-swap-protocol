# TASK-007 Native state machine, durable dispatch and recovery

Requirements [REQ-004–009](../../input/requirements.md). Phase 5.

## Scope

- Implement the native durable journal, negotiation and inventory state transitions, authorized dispatch and persisted observation history.
- Bind local operations to original agreements and transaction candidates. Preserve signing, disclosure, dispatch and reconciliation boundaries across interruptions and writer changes.
- Preserve protection and recovery records, including cooperative termination, refund, conflicting spends and restored state. Keep recovered copies isolated until the relevant recovery authorization is established.
- Maintain receive, send and publication histories for signed public and private protocol messages.

## Validation

Cover legal state transitions, conflicting observations, duplicate delivery, signature and approval boundaries, interrupted commits, cold recovery and guarded writer takeover. Inspect the [runtime](../../swap/runtime/README.md), [recovery guide](../recovery.md), [specifications](../../specs/README.md) and controlled regtest suites.

## Status

The experimental native runtime and its regression suites are available. Complete end-to-end and production validation remain separate from a state-machine test pass.
