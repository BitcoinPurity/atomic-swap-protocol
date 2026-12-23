# TASK-003 Signed wire format and orders

Requirements [REQ-004, REQ-007](../../input/requirements.md). Phase 1.

## Scope

- Implement signed canonical wire events, encrypted peer messages, order negotiation and maker inventory accounting in the Rust core.
- Preserve exact integer amounts, order revisions, signed acceptances, reservations and cancellation semantics.

## Validation

Cover canonical serialization, signature and envelope validation, strict parsing, integer bounds, state transitions and cross-language interoperability. Use the [wire](../../shared/wire/README.md) and [order](../../specs/order/v1/README.md) specifications.

## Status

Experimental implementation and automated coverage are available. Funding and settlement authority are covered by the swap and runtime tasks.
