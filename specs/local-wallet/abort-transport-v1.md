# Protected wallet local ABORT transport v1

The current `runSwapWatch` callback adds `sendAbort(relays,{approve})` and `getAbortHistory()`. Peer intake continues through the existing `receiveReady(relays)` control receiver, which dispatches READY, ABORT, ABORT_ACK and FUNDING_NOTICE through the SDK's separate verified handlers. This naming does not make ABORT into a READY message.

## Independently approved send

The wallet MUST authenticate its bound session, original created journal origin and queued encrypted ABORT record. The exact signed original MUST match the SDK terminal control and outbox. `checkTerminalControlPermission` on the original held writer MUST succeed before approval and at every guarded source reload. Local ABORT necessarily pauses/quarantines the SDK state; this send MAY operate within that original held writer but MUST NOT authorize a cold/takeover writer or clear isolation.

`SEND_ABORT` approval MUST expose only session ID, original signed ABORT, canonical relay list, UTC deadline and false funds/secret-exposure flags. It MUST be independent from SIGN_ABORT. Two to eight distinct browser-compatible endpoints are required. One UTC/monotonic/real 30-second budget starts before approval and MUST be clamped to original signed expiry. Refusal, nonboolean approval, expiry, closure or callback-round loss MUST prevent PUBLISH.

Current root, wallet session, maker/taker source, original origin and encrypted ABORT record MUST match their captured sources. The publisher MUST use original SDK terminal methods rather than generic journal commit. Wrapped `stageTerminalAttempt` and `stageTerminalDelivery` MUST check these sources before and after the original SDK strict transaction. The post-attempt source check MUST complete before PUBLISH. Concurrent source change MUST retain a committed attempt and reject sending; this is not a cross-database atomic transaction or external rollback detector.

Existing `BrowserPrivatePublisher.publishTerminalControl` MUST retain HELLO/WELCOME, HPKE, the same signed inner original, distinct fresh PRIVATE outer per relay, original recipient/author, size limits, exact request/event ACK matching, strict attempt/delivery persistence and its three-second endpoint budget. Before an explicitly approved repeat, accepted rows for this action and endpoint MUST be skipped. Global outbox acknowledgment MUST NOT be interpreted as acknowledgment by every relay. Partial success remains; interrupted or unknown attempts MUST NOT be interpreted as non-delivery. A relay ACK proves neither peer receipt nor settlement nor safe inventory release.

## History and peer controls

`getAbortHistory` MUST run Native `validate_browser_private_history` over the original SDK snapshot/revision/epoch before projection. Native format, trade/agreement, role and all six permission flags MUST match, with all permissions false. The returned projection MAY include original local ABORT/ACK, received peer ABORT/ACK, per-relay source progress and terminal attempt/delivery facts. It MUST NOT return seed, keys, secret, funding raws or internal negotiation material.

Cold history MAY be read inside an isolated watch without fresh send permission. Peer control intake MUST preserve SDK identity/agreement/mailbox/event validity and protected source/history rules and MUST NOT reactivate the session. Received ABORT, optional received ACK and transport ACK are different facts. The receipt-only ACK commits `stopped_actions:[]` under the existing contract; this subproject does not yet generate it from the owned wallet. No history or send result grants funds, secret exposure, recovery reactivation, receipt publication or inventory release.

Actual ACK wallet signing/queue/send, exit UI, UnreleasedAborted/CancelConfirmed inventory, funded cancellation and complete recovery remain separate Phase 8 deliverables. Current acceptance is synthetic-chain browser API testing; no mainnet, production TLS, independent audit or new Core claim follows.
