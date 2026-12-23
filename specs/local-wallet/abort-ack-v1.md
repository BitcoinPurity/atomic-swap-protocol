# Protected owned receipt-only ABORT_ACK v1

The active wallet watch port exposes `queueAbortAck({expires_seconds,approve})` and `sendAbortAck(relays,{approve})`; `getAbortAckRecord(session_id)` reads protected public signing/queue history. ACK confirms receipt of one exact peer ABORT. It MUST commit `stopped_actions:[]` and MUST NOT attest to unbroadcast funds, stopped chain actions, settlement or inventory release.

## Original ownership and peer evidence

The wallet MUST capture original terminal eligibility from the first original held SDK writer snapshot, before installing/running its watcher: no recovery-only state or recovery origin. New ACK signing MUST reject an ineligible cold/takeover session before approval. Receiving peer ABORT may legitimately pause/quarantine this same live writer; it MUST NOT revoke its receipt-only control eligibility or clear its isolation. The original SDK terminal stage/permission methods remain authoritative and MUST still succeed; the captured eligibility does not replace SDK commit gates.

The wallet MUST authenticate the bound session, created journal origin and queued own READY, with that exact READY in SDK history. Native full private-history validation MUST establish the durable original peer ABORT and source/history consistency before constructing the ACK. Trade/agreement, author and fixed role MUST match. ACK creation MUST not precede peer receipt; it MUST use original network context, fresh 32-byte hex nonce, empty extensions, UTC seconds and a 1–3600 second lifetime within u64.

`SIGN_ABORT_ACK` approval MUST commit the exact unsigned body and expose no key or secret. Its UTC/monotonic/real budget MUST be at most 30 seconds and end before event expiry. Refusal, nonboolean approval, closure, expiry, callback-round loss or any captured wallet/SDK predecessor change MUST prevent signing. Native local ACK validation MUST bind own READY, original peer ABORT and signed ACK; unsigned fields MUST match exactly.

## Durable boundaries and recovery

Encrypted strict prepared intent MUST complete before Native signing; signed completion MUST precede original SDK stageTerminalControl; queued completion MUST follow exact SDK control/outbox validation. The record MUST retain original READY and peer ABORT, creation UTC and source revision/epoch. SDK and wallet storage are not atomic. Failure MUST retain the last committed boundary; a signed wallet record may coexist with an already queued SDK ACK if the last wallet write failed. Pending ACK MUST NOT be automatically signed again. ACK intent MUST fence new funding preparation and SIGN_FUNDING, alongside local ABORT intent. Cold history MUST remain readable and MUST NOT acquire new signature/send, funds, recovery or inventory permissions.

## Separate transport

`SEND_ABORT_ACK` MUST be independent from SIGN_ABORT_ACK and MUST expose only its original `ack_json`, session, relay list and bounded UTC deadline. It shares the original terminal transport implementation with SEND_ABORT, while selecting its own encrypted `abort-ack/` source and ACK SDK action. Existing strict attempt/delivery source checks, per-relay fresh HPKE outer, exact ACK matching, accepted-endpoint skipping, unknown-delivery preservation and cold rejection MUST apply unchanged. The other party's existing SDK control receiver MUST bind incoming ACK to its exact durable local ABORT. Relay ACK and peer ABORT_ACK are different facts; neither releases inventory.

The static exit UI, UnreleasedAborted/CancelConfirmed inventory, funded exit/fee paths and full recovery/receipt phase gates remain separate. Current owned acceptance is synthetic-chain browser API testing; mainnet remains disabled.
