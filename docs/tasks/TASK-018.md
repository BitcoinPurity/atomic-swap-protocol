# TASK-018 Currency names and signed market identity

Requirement [REQ-014](../../input/requirements.md#req-014-currency-names-and-protocol-market).

## Scope

- Use Bitcoin Core (BTC) and Bitcoin Purity (BTC1) in code, UI and documentation.
- Use the canonical `BTC1/BTC` market for new signed contexts and `BTC1` for the base asset ticker.
- Retain internal chain identifiers, protocol field names, and original historical signed evidence.
- Regenerate affected deterministic protocol vectors and align the contract descriptions with the new market.

## Validation

Check canonical asset IDs, network context hashes and corresponding signatures; run schema, wire, order, swap, cross-language, browser and recovery regression coverage. Verify historical evidence retains its original context and is never accepted as current-market authority. Check documentation references and terminology. See the [migration analysis](../migration-report.md).
