# TASK-004 Message transport

Requirement [REQ-006](../../input/requirements.md). Phase 2.

## Scope

The original reference relay supported snapshots, live events and private mailboxes. It has been superseded by public Nostr transport in [TASK-017](TASK-017.md).

Retain the client-side session interface, verification, deduplication, expiry handling and reconnect behavior defined in the [relay transport specification](../../specs/relay/v1/README.md).

## Validation

Exercise delivery, delayed and duplicate events, invalid messages, interrupted snapshots, reconnects and bounded intake. A relay acknowledgement only records relay receipt.

## Status

The reference relay was removed. Current transport validation uses Nostr relay fixtures and the Nostr adapters.
