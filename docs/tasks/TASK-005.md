# TASK-005 Chain backends and capabilities

Requirements [REQ-005–007, REQ-013](../../input/requirements.md). Phase 3.

## Scope

- Provide chain identities, tips, confirmation and spend observations, fee and replacement policy, and median-time-past information for supported test networks.
- Keep chain access replaceable and bind observations to the selected chain and transaction.
- Electrum supersedes Core RPC as the runtime's online access path under [TASK-015](TASK-015.md).

## Validation

Cover wrong-chain responses, stale observations, reorgs, historical queries, backend failures and controlled two-chain regtest behavior. See the [chain profiles](../../specs/chain-profiles/README.md) and [API contract](../api-contract.md).

## Status

Experimental chain access and tests are implemented. The public Signet demo's explicit trust boundary and the independent production validation gate remain in force.
