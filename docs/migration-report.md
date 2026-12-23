# Currency naming and market migration

[REQ-014](../input/requirements.md#req-014-currency-names-and-protocol-market) establishes the current naming and wire market for the exchange between Bitcoin Purity and Bitcoin Core.

| Field or designation | Current value |
| --- | --- |
| Base chain display name | Bitcoin Purity |
| Base ticker | `BTC1` |
| Quote chain display name | Bitcoin Core |
| Quote ticker | `BTC` |
| Signed market | `BTC1/BTC` |
| Internal base chain identifier | `purity` |
| Internal quote chain identifier | `bitcoin` |

## Effect on protocol identity

The former base ticker `PUR` and market `PUR/BTC` occur in canonical signed data. The base asset ID changes when the asset body's `ticker` changes. The network context ID also changes because its body commits both that asset ID and the `market` value. New protocol vectors must recompute the dependent order, trade, agreement, event and receipt identities and signatures where their canonical inputs change. See [wire context and profile hashes](../specs/common/wire.md#context-and-profile-hashes).

The field names and internal chain identifiers, tagged hash domains, chain consensus parameters and transaction and wallet key derivations retain their established meanings. The Bitcoin Core ticker stays `BTC`. Display names and ticker labels do not determine the chain of a transaction or the authority of a peer message.

## Historical evidence

Legacy signed records preserve their original ticker, market, canonical bodies, IDs, and signatures. Original agreements and transactions retain their original identifiers and deadlines. A migration must preserve this evidence and distinguish it from the new market. Substituting new ticker or market values into an old signed record would invalidate the original identity. The historical validation and recovery paths use the original context and applicable validation rules. New orders use the current market. Native validation checks that the signed market matches the canonical base and quote asset profiles. The historical and current contexts cannot be combined. Historical evidence cannot authorize a current-market order or swap. Any original-case funds action requires the implementation's supported recovery path, fresh chain observations and applicable approvals.

## Validation scope

The updated naming, asset and context identity, schema and signatures are subject to [TASK-018](tasks/TASK-018.md) regression coverage. Recorded historical evidence remains specific to its original profile and test case. The mainnet browser wallet came later under [REQ-015](../input/requirements.md#req-015-browser-swaps-on-mainnet) and uses only the current market for new orders.
