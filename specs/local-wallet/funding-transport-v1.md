# Experimental owned funding transport v1

The active `runSwapWatch` callback adds `queueFunding(options)` and `dispatchFunding(options)`. Options contain the exact funding input locators, explicit `FundingFeePolicy`, optional confirmed first-funding height for Participant, an SDK `approve` callback and the broadcast-only `approveDisclosure` callback. All ports expire with the callback round. Mainnet is disabled.

## Current review and dispatch

Each operation MUST use current Electrum snapshots owned by the two configured readers. The SDK obtains the indexed coinbases, funding ancestry and exact outputs needed for the frozen candidate. Participant also requires the indexed confirmed, unspent first-leg HTLC. Native checks the signed transaction, the original READY pair, negotiated scripts, amounts, fee and risk limits. Electrum fee estimates set a local minimum under the explicit fee policy.

`QUEUE_FUNDING` requires local approval and commits the original candidate and action to the outbox. This operation sends no signed bytes and creates no disclosure record.

`BROADCAST_FUNDING` requires an existing queue and independent disclosure and broadcast approval. The disclosure descriptor identifies the original session, trade, agreement, endpoint, txid and wtxid. It includes the frozen request digest, current assessment, fee policy and expiry. The thirty-second UTC and monotonic scope is clamped to the original leg deadline.

The adapter MUST revalidate the owned session, paired READY, authenticated source predecessors and exact frozen candidate before approval and before writing an attempt. It MUST strictly persist the encrypted disclosure approval and the exact broadcast attempt. The SDK MUST also preserve its own durable attempt and recheck the two chain tips and relevant outputs. Only then may the adapter send `electrum_funding_broadcast` with the original signed bytes. Refused, expired or invalid approval allows no submission.

## Local record schema and recovery

The encrypted record uses `purity-local-wallet-funding-disclosure-v1`, stored under `funding-disclosure/<wallet>/<session>/<nonce>` with AES-GCM route AAD `<trade_id>/<nonce>`. Session and nonce are exactly 64 lowercase hex digits. The body contains format, nonce, session/binding/trade/agreement IDs, SDK operation, endpoint, txid/wtxid, frozen-request digest, fee policy, approval/expiry UTC, status, attempts, closure UTC and result. At most thirty-two records per session and sixteen attempts per record are supported.

Statuses are `approved`, `attempted`, `completed` and `unknown`. Attempts contain operation and started UTC in nondecreasing order; each is inside its original scope. Approved has no attempts/result/closure. Attempted retains started facts without closure. Completed broadcast binds the accepted, rejected or unknown SDK result with the same txid. Older completed queue records bind `funding:<txid>` and may retain `funding_preflight` attempts. Unknown means the control operation could not complete; it MUST NOT imply non-delivery. A completed record with result.state=unknown remains uncertain delivery. Source/expiry/write failures may prevent recording closure; then the last approved/attempted facts MUST remain.

`getFundingDisclosures(session)` decrypts/authenticates exact identity/AAD, schema, fee bounds, state/time prefix and current encrypted predecessor. It returns read-only local claims with all funding/broadcast/secret action flags false. It does not consult chains, authenticate remote service behavior, activate recovery or renew consent. Root approval/attempt records and SDK journal are separate databases: no cross-database atomicity or rollback immunity is claimed.

An unknown outcome or an interrupted attempt MUST retain the original candidate for observation. Electrum dispatch of an attempted candidate uses the original transaction identity for reconciliation. Historical preflight attempts may have disclosed the signed bytes. Preserve the original watch and refund obligations when opening those records.

## Scope

This API covers ordinary funding. Funding notices, secret handling, redemption, refunds, inventory and receipts use their respective operations. Local fixture runs establish the approval and transport contract. Public chain acceptance records require observed transactions on the selected services.
