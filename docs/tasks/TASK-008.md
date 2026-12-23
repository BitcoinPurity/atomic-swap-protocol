# TASK-008 Controlled two-chain regtest

Requirements [REQ-004–009](../../input/requirements.md). Phase 6.

## Scope

Exercise native negotiation, funding, redemption, refunds and recovery against isolated Bitcoin Core and Bitcoin Purity regtest chains. Cover both order sides and initiator roles, fee and replacement cases, reorgs, lost READY messages, inventory lifecycle and independent receipt handling.

## Validation

Use the [regtest documentation](../../tests/regtest/README.md), [development guide](../development.md) and persisted fixtures. Verify actual node results separately from modeled tests. Retain independent approval, exact original records and recovery isolation throughout fault cases.

## Status

Controlled two-chain regtest coverage and CI are available. These runs establish evidence for their tested scenarios. Public Signet and production authorization have separate gates.
