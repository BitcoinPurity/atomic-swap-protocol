# Experimental protected REJECT transport and maker UI v1

`publishReject(parent_session, take_id, relay_urls, options)` requires separate SEND_REJECT approval after [the protected signed decision](reject-v1.md). `getRejectPublications(parent, take)` authenticates exact per-endpoint history without re-signing or extending deadlines. Original maker session, ORDER, signed rejection and current maker-state MUST be authenticated; an accepted TAKE MUST NOT be rejected or sent a contradictory local decision.

The existing Native private negotiation contract already supports maker REJECT. Shared browser NegotiationStorage MAY therefore contain a REJECT action in addition to TAKE/ACCEPT; all existing Native action/request/event/recipient/author/time/ACK checks still apply. No new signature/encryption encoding or wire message is introduced.

Each run has one 30-second UTC/monotonic/real scope from queue entry, clamped to original REJECT expiry, and 2–8 distinct canonical user-configured endpoints. Refusal emits no socket/envelope. A single freshly sealed PRIVATE envelope of the exact original REJECT MUST be used for all endpoints in that run; no preimage or private key is returned.

Endpoint history wraps the existing NegotiationStorage in AES-GCM, binding root ciphertext digest, wallet/parent-session, reject-transport format, TAKE ID and SHA256(canonical endpoint) in AAD. At most 32 endpoints per TAKE and 128 attempts per endpoint are retained. A strict transaction MUST commit an attempt before PUBLISH; exact parent session, ORDER, maker-state, rejection record and previous endpoint source MUST match. Those sources MUST be reread before transmission. A changed source emits no PUBLISH. Completion MUST bind the exact request/event ACK; unknown cannot erase an accepted fact elsewhere. SDK per-endpoint budget is three seconds within the overall scope. Each retry requires new consent; acknowledged endpoints are skipped without rewriting the original history.

Historical decode resolves original signed context at each attempt UTC through existing Native verification, validates source endpoint/IDs/envelope/time/ACK and remains readable after expiry. It does not authorize current sending, cancellation, settlement or inventory release. Relay ACK does not prove taker reception. Taker reply intake MUST still verify the original REJECT and cannot bind it as ACCEPT.

## Actual maker UI

The static regtest page uses original maker ORDER identity, authenticated candidates/current ledger and stored rejection decisions. A user selects a TAKE, bounded reason code and duration; independent SIGN_REJECT dialog MUST show original identities, references, reason and expiry. Already accepted or prepared/signed rejected TAKEs MUST not be offered for signing. SEND_REJECT requires a second dialog showing original event, taker/mailbox, relay list and expiry. Refusal, editing captured fields, changing session or locking wallet cancels the current approval scope.

Cold reads recover original decision and per-endpoint statuses/IDs without re-signing or resending. Lock clears displayed data. Long event IDs MUST wrap on narrow screens. The UI MUST distinguish local signing, relay acceptance, peer receipt and settlement. Neither signing nor sending cancels ORDER, rewrites ACCEPT, releases inventory or funds assets. Other independent TAKEs retain their normal inventory policy.

Complete maker controls/terminal inventory, READY/funding/refund/receipt/recovery UI and actual dual-Core user-flow/Phase8 gates remain required. Mainnet is disabled; full Phase8/9 gates remain open.
