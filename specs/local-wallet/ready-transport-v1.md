# Experimental protected wallet READY transport v1

The active `runSwapWatch` callback port adds `sendReady(relays, options)`, `receiveReady(relays)` and `getReadyHistory()`. All ports expire with their callback round; these operations do not grant funding, settlement, inventory release, secret exposure or recovery reactivation.

## Separately approved send

`sendReady` MUST require a warm, unpaused current SDK writer, exact queued wallet READY original, bound session/origin/namespace and the same signed original in the SDK local READY/outbox. A `SEND_READY` approval exposes only the original READY, session, canonical relay list and bounded UTC expiry. It does not expose identity/encryption keys or secret. Signature and send approvals MUST remain separate.

Two to eight distinct configured browser-compatible relays are required. One UTC/monotonic/real 30-second budget starts before approval and is clamped to the original READY expiry. The reference uses the existing SDK publisher's three-second per-endpoint exchange budget. Refusal or expired approval opens no PUBLISH path. The current owned source MUST remain consistent, including pending maker controls and taker conflicts. The unsigned order/TAKE/ACCEPT transport expiry MUST NOT be renewed; historical acceptance checks do not reopen negotiations. This send is of an already signed READY, so current time validity comes from that READY and the SDK's agreement/watch gates rather than re-accepting an expired proposal.

The existing publisher MUST remain responsible for HELLO/WELCOME, original recipient/identity binding, size bounds, HPKE sealing, strict SDK attempt persistence, exact request/event ACK matching and delivery persistence. Each relay gets a fresh PRIVATE outer envelope carrying the same unchanged READY inner original. The reference deliberately preserves existing SDK attempt/outer nonce semantics instead of adding a second transport format.

The wallet wraps publisher writer reads/commits with exact root, session, origin, READY and captured current source checks, including a post-attempt-commit reload before PUBLISH. A source change after durable attempt persistence MUST emit no PUBLISH and retain that attempt. Each result is accepted, rejected, unknown or already_acknowledged. Partial success remains; before an explicit approved repeat, previously accepted endpoints are skipped. No automatic republish or re-sign occurs. SDK outbox ACK is not global relay synchronization or proof that a peer received the message.

## Peer control intake

`receiveReady` is an explicit local read action using the original session HPKE key internally. It MUST authenticate original session/origin/namespace and run the existing `pollPrivateControl` path per configured relay. The SDK pins local/peer authors, network/trade/agreement/roles, recipient mailbox/key ID, current envelope/event validity and exact peer READY bytes. Sources and peer evidence are durably saved in the original encrypted journal. A snapshot-complete result is not a confirmation/funding proof.

The control receiver also retains the SDK's ABORT, ABORT_ACK and FUNDING_NOTICE dispatch rules. Paused/cold observers may receive needed control data, but a new READY is authenticated without activating peer READY under isolation. Intake MUST NOT clear recovery or authorize funds. This path is not an alternative ACCEPT/REJECT negotiation or a matching engine.

## Historical projection

`getReadyHistory` MUST first apply existing Native `validate_browser_private_history` to the current SDK snapshot/revision/epoch. It returns local/peer event IDs, public peer READY, bounded per-relay source progress and READY publication attempts/deliveries. Internal keys, seed, secret and private source material MUST NOT be returned.

Publication rows include relay, request/event/action IDs, encrypted outer original, attempt UTC, completion UTC, status and code. Accepted rows are protected local claims about a previously matched unsigned relay ACK; they do not cryptographically authenticate the relay. Unknown/uncompleted attempts remain and cannot imply non-delivery. Cold history may be read without send authority, expiry renewal or recovery activation. All returned action flags remain false.

## UI

The static page queues send/receive/history requests into the current watch callback. It MUST NOT join a second SDK writer lock held by the observer. Send has a distinct dialog; refusal continues observation. The UI distinguishes waiting for a callback, active operation, endpoint facts and failures. Incoming peer ID and transport history are read-only. Send is disabled while cold/paused; control/history read remains available during isolated observation.

Browser foreground constraints and each-endpoint three-second budgets remain unchanged. A relay ACK or both READY flags MUST NOT appear as settlement or funding approval. Complete funding/notice, chain risk/fee, redeem/refund, current-source-to-funds fencing, inventory/receipt and backup/recovery flows remain separate Phase8 work. Synthetic chain fixture acceptance does not replace actual dual-Core user funds acceptance. Phase8/9 remain incomplete; mainnet disabled.
