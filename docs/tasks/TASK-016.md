# TASK-016 Relay-negotiated WebSocket compression

Requirement [REQ-006](../../input/requirements.md).

## Scope

Allow browser clients to use WebSocket connections that negotiate permessage-deflate. Keep transport compression independent of signed-message validation and relay authority.

## Validation

Use integration fixtures with negotiated extensions and the [browser compression test configuration](../../playwright.deflate.config.mjs). Validate that message verification, snapshot processing and reconnect behavior remain correct.

## Status

Browser support and regression tests are implemented. [TASK-017](TASK-017.md) supplies the current Nostr transport.
