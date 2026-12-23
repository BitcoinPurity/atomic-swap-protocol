# Protected wallet private receipt transport v1

Status: local regtest wallet transport API subtask verified; complete Phase 8–9 and mainnet remain unapproved.

The original active wallet watch exposes `sendReceiptProposal(relay_urls,{action_id,approve})`, `receiveReceiptProposals(relay_urls)` and `getReceiptTransportHistory()`. Relay URLs MUST be 1..8 distinct canonical endpoints, WSS except loopback WS. The caller MUST NOT provide identity/encryption keys, arbitrary events or its own proof.

## Independent send grant

The sender MUST match the exact latest SDK action to the wallet's completed private receipt signing record and authenticate the current wallet, negotiation and created origin. Native send permission MUST be checked before independent `SEND_PRIVATE_RECEIPT_PROPOSAL` approval. Signing consent MUST NOT imply sending consent. The approval binds exact signed proposal, action ID, relay set and the original nonrenewable 30-second UTC/monotonic action budget. Refusal MUST return null without grant, envelope or network publication.

Before encapsulation or SDK send staging the wallet MUST strictly persist an encrypted `purity-local-wallet-receipt-send-v1` grant under source CAS. The original SDK publisher MUST capture and await the wallet `sourceGuard` before encapsulation, attempt commit, each connection/PUBLISH and delivery commit. The SDK MUST retain its original Native permission/expiry/identity/outbox checks and immutable packet bytes. Any late source change MUST reject while preserving the last durable grant/attempt/delivery; no automatic retry or signature renewal is permitted. Wallet and SDK stores are not atomic.

One fanout uses one identical fresh PRIVATE envelope for all configured relays, as required by the frozen private receipt transport specification. The existing rule allowing one accepted ACK to acknowledge the advisory action remains unchanged. An ongoing fanout MAY finish its other configured endpoints. After action acknowledgement no new attempt may be made. `already_acknowledged` MUST be returned only for a requested relay with a persisted accepted result for this action. Other requested relays MUST be reported unknown; an ACK for one relay MUST NOT fabricate acceptance by another. An ACK does not establish peer receipt or settlement.

## Protected intake and read-only history

Intake MUST use the wallet's original encryption key internally and the original watcher/SDK dedicated peer receipt API. Captured wallet sourceGuard MUST run before connection/intake and after any commit. The existing signed identity/context checks, mailbox subscription/snapshot boundary rules, limits and deduplication MUST remain enforced. Receipt intake MUST NOT update inventory or imply verified settlement/public signature consent. Unknown outcomes MUST not discard accepted historical records or claims.

Cold/recovery-only or paused sessions MUST reject new sending/intake before approval or network access. `getReceiptTransportHistory` MAY authenticate saved Native proposal/attempt/delivery/peer histories and original encrypted wallet grants in a cold watch. Its output MUST contain only public/encrypted wire metadata with funds, broadcast, secret exposure, inventory release, recovery reactivation and receipt publication permissions false. Saved history is not a grant to resume activity or a current chain proof.

Public TRADE_RECEIPT consent/signature/publication, actual UI and full recovery remain separate flows.
