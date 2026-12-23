# TASK-013 Browser access to two public Signets

Requirement [REQ-011](../../input/requirements.md).

## Scope

- Support browser-local test wallets on Bitcoin Core Signet and Bitcoin Purity Signet without local nodes or node credentials.
- Support authenticated order and swap records, chain observations, original-case funding and spend handling, refund and funded recovery.
- Preserve original records, signed deadlines, transaction identity, backup limits and applicable authority across interruption.
- Use Electrum under the network and trust policies in [TASK-015](TASK-015.md).

## Validation

Exercise independent browser profiles, original transaction reconciliation, BUY and SELL test scenarios, funded refunds, recovery and chain observation failures. Refer to the [Signet runbook](../signet-manual-acceptance.md), [chain profiles](../../specs/chain-profiles/README.md) and [recovery guide](../recovery.md).

## Status

Live Signet acceptance records include funded exchanges, refunds and recovery scenarios. The current demo settlement verification is recorded in [TASK-014](TASK-014.md). The experimental trust assumptions and production release gates remain in force.
