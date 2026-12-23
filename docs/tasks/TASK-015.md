# TASK-015 Electrum chain access

Requirement [REQ-013](../../input/requirements.md).

## Scope

Replace online Core RPC observations and transaction submission with Electrum for supported regtest and Signet paths. Preserve offline historical verification and the evidence requirements of each runtime.

The public Signet demo accepts the selected services' chain observations under its explicitly limited trust policy. Local transaction binding, signing boundaries and fresh spend and reorg checks remain applicable. Other runtimes follow their own evidence requirements.

## Validation

Exercise chain identity, tip and transaction observations, historical ancestry, fees, unknown submission results, stale and inconsistent responses, reorgs, replacement evidence and recovery. See the [API contract](../api-contract.md), [chain profiles](../../specs/chain-profiles/README.md) and [security policy](../security.md).

## Status

The Electrum migration and automated regression coverage are implemented. The demo-only trust decision remains documented and authentication of public chain evidence is required for production.
