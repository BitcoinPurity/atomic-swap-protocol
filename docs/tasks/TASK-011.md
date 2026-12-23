# TASK-011 Release hardening

Requirements [REQ-007, REQ-008, REQ-009](../../input/requirements.md). Phase 9.

## Scope

- Maintain dependency checks, fuzz coverage, reproducible build inputs, security regression tests and recovery exercises.
- Review trust assumptions, unresolved risks, evidence requirements and release boundaries.
- Record that no independent external security audit has taken place. The audit stopped being an enablement condition on 2026-12-23, see [TASK-018](TASK-018.md).

## Validation

Run the [testing](../testing.md) and build checks. Confirm the security assumptions in the [security policy](../security.md) and [threat model](../threat-model.md), including authentication of mainnet chain evidence.

## Status

Local hardening and automated checks are available. Final Phase 8 acceptance and public release authorization remain open. The mainnet browser wallet is recorded in [TASK-018](TASK-018.md).
