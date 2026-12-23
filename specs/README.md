# Normative specification index

Status: **draft-v3 baseline frozen by user approval on 2026-09-22 (c85fd59)**. MUST/SHOULD/MAY use BCP 14 meaning. Only these specs define bytes and semantics; explanatory docs cannot override them. [status.json](status.json) records the freeze gate and the network scope. Mainnet is enabled for the browser wallet only.

- [Wire and identities](common/wire.md)
- [Machine-readable signed message shapes](common/messages.schema.json) (semantic validation also required)
- [HPKE](common/private.md)
- [SettlementTerms and time domains](common/settlement.md)
- [Order v1](order/v1/README.md)
- [Swap v1](swap/v1/README.md), [state transitions](swap/v1/state-machine.md), [funding](swap/v1/funding.md), [risk](swap/v1/risk.md), [isolation](swap/v1/isolation.md)
- [Relay v1](relay/v1/README.md)
- [Chain profiles and source evidence](chain-profiles/README.md)

Schemas define shape only; semantic constraints in these documents MUST also hold. Unknown main versions, critical extensions, chain profiles or required capabilities fail closed. No cross-version downgrade without a new agreement. Test profile IDs are not production chain IDs.

The historical draft-v3 revision and draft headings are retained to identify the approved baseline; they do not mean Phase 0 approval is pending. This freeze does not approve later implementations. Mainnet use of the browser wallet was authorized separately under [REQ-015](../input/requirements.md#req-015-browser-swaps-on-mainnet) and follows [mainnet chain evidence](local-wallet/mainnet-chain-evidence-v1.md). The browser wallet specifications named `signet-*` also apply on mainnet with the substitutions in that document.
