# TASK-017 Nostr relay transport

Requirement [REQ-006](../../input/requirements.md).

## Scope

- Replace the in-project reference relay with public Nostr transport.
- Wrap complete signed Purity events and verify the Nostr envelope, inner event and applicable filters locally.
- Adapt native publication and mailbox pages, and browser snapshot and live delivery, to the [relay transport specification](../../specs/relay/v1/README.md).
- Query private mailboxes with a single mailbox tag and explicit limits. Apply client-side validation and support delayed relay responses.

## Validation

Exercise signed wrapping and unwrapping, invalid events, incomplete snapshots, duplicate events, delayed messages and reconnects. Use Nostr relay fixtures for integration and regtest; keep public Signet test outcomes distinct from local test coverage.

## Status

The reference relay and its fuzz target have been removed. Rust, integration, fuzz-smoke and regtest CI passed for the source snapshot. A live Signet demo also completed as recorded in [TASK-014](TASK-014.md). Additional browser coverage and overall release gates remain as documented.
