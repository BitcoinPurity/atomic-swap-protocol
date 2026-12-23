# Owned wallet refund transport v1

`WalletWatchActions.dispatchRefund(options)` requires a previously approved
ordinary SDK refund queue and the original active owned wallet callback. It MUST
verify the original frozen funding, Native refund record and completed own
signing history before accepting disclosure. Cold/recovery-only, paused, stopped,
settled or managed emergency replacement contexts MUST NOT use this ordinary
transport. Options contain only an explicit fee policy and two independently
captured approval callbacks.

The wallet MUST obtain a fresh verified own-chain snapshot and use the original
Native refund review and fee assessment without transmitting signed raw bytes.
Strict chain MTP maturity and the exact original outpoint/script/payment remain
required. The disclosure approval MUST bind session/trade/agreement, endpoint,
exact txid/wtxid, original refund request digest, fee policy, current assessment
and expiry, and explicitly disclose that a service receiving signed raw bytes can
broadcast. No private key or preimage is part of the request.

Refusing disclosure MUST produce no disclosure grant or raw request. After
consent the wallet MUST persist its encrypted grant with strict durability before
allowing SDK dispatch. The SDK MUST independently request BROADCAST_REFUND
approval, re-review the original action and persist its attempt before sending.
Every funding_preflight or broadcast request MUST pass a wallet gate binding the
exact own-chain endpoint and the original queued signed refund, and MUST persist
its encrypted per-request attempt before fetch. Current wallet, negotiation
predecessors, origin, frozen funding and original queue MUST be rechecked before
and after each persistence boundary and immediately before the request.

UTC, the reviewed evidence expiry, a monotonic 30-second budget, cancellation and
strict boolean consent bound both approvals. An unknown/rejected outcome MUST
NOT automatically retry, acknowledge the outbox, imply confirmation/settlement,
release inventory or activate recovery. An explicit new attempt requires new
approvals. Refusing the SDK operation after disclosure preserves the grant and
records an unresolved call without inventing a raw request.

Wallet grant/attempt and SDK attempt persistence use separate databases. They
MUST NOT be described as a cross-database atomic transaction. Failure after
persistence retains the last record; attempts denote started requests and do not
prove service receipt. A preflight response loss MAY produce an SDK unknown
result with only a preflight attempt, since the service may already broadcast.
An accepted or rejected result MUST have an actual broadcast attempt. Unsupported
managed results MUST NOT be reclassified as node acceptance.

`getRefundDisclosures(session_id)` authenticates bounded encrypted local history
under a distinct refund domain, original binding/role/chain and nonce. It MUST
report all financial/recovery permissions false and MUST NOT sign, send, mutate
history or claim external rollback detection. Cold history remains readable
without authorizing dispatch. The v1 stored format below includes exact operation, funding parent, endpoint,
hashes, fee policy, UTC grant/expiry, started requests and completed/unknown call
result. Unknown fields or cross-operation/role/context records MUST fail validation.

This is not a confirmation, full refund recovery or mainnet risk policy. Exact
ordinary refund replacement and protective recovery remain separately scoped
operations with their existing explicit review/approval requirements.

## Stored local format

All identifiers/digests below are exactly 32 bytes encoded as lowercase 64-character
hex. Quantities and UTC seconds are canonical unsigned decimal u64 strings.
Unknown fields are forbidden; the format is local encrypted state, not a new wire
message or an authorization token.

| Field | Required value/type |
| --- | --- |
| format | `purity-local-wallet-refund-disclosure-v1` |
| nonce | Fresh local CSPRNG identifier, equal to the record-key suffix |
| session_id, binding_id, trade_id, agreement_id | Exact authenticated local binding identifiers |
| operation | `BROADCAST_REFUND` |
| leg | `first` for Initiator, `second` for Participant |
| chain_profile | Exact binding terms profile for leg |
| funding_txid | Original frozen funding parent |
| endpoint | Canonical HTTPS URL, or HTTP localhost/127.0.0.1/[::1]; no credentials, query or fragment |
| txid, wtxid | Exact original queued signed refund hashes |
| request_digest | SHA256 of the original refund request UTF-8 bytes |
| fee_policy | Exact `target_blocks`, `min_sat_per_kvb`, `max_sat_per_kvb`, `require_estimate` |
| approved_at_utc, expires_at_utc | Increasing UTC seconds; lifetime at most 30 seconds |
| status | `approved`, `attempted`, `completed`, `unknown` |
| attempts | Ordered array, at most 16 objects `{op, started_at_utc}` |
| closed_at_utc | Null before completion, canonical UTC after completion/failure |
| result | Null or exact node delivery result |

Fee target MUST be 1..1008. Floor MUST be positive, ceiling MUST be at least the
floor and no more than 2100000000000000 sat/kvB. require_estimate is boolean.
Each attempt op is `funding_preflight` or `broadcast`, times are nondecreasing,
at least approved_at_utc and strictly less than expires_at_utc. Approved has no
attempts/result/close time. Attempted has at least one attempt and null
result/close time. Closed states have close time at least the last attempt or
grant. Unknown has null result. Completed has at least one attempt and result
`{state, txid}`, or `{state:'rejected', txid, code}` with a safe integer RPC code.
State is accepted/rejected/unknown and txid MUST equal the original refund txid.
Accepted/rejected MUST include a broadcast attempt; unknown MAY have only
preflight. Getter permission fields are an immutable all-false projection and
are not stored fields. AES-GCM uses a distinct refund domain plus authenticated
original wallet/session/root, trade and local nonce, rather than reusing funding
history AAD or changing financial journal authority.

Outer encrypted record has exactly format, wallet_id, session_id, iv, ciphertext.
Format is the refund-disclosure format above; iv is fresh CSPRNG 12-byte lowercase
hex and ciphertext includes the AES-GCM tag. Plaintext is UTF-8 JSON of the stored
body. AAD is UTF-8 JSON of this ordered string array:

`["Purity/LocalWalletAccept/v1", root_hash, wallet_id, session_id, "purity-local-wallet-refund-disclosure-v1", trade_id + "/" + nonce]`

The AES-256-GCM key is the original local wallet unlock key. The record key is
`refund-disclosure/<wallet_id>/<session_id>/<nonce>` in the existing local session
store. At most 32 disclosure records are permitted per session; exceeding the
bound MUST NOT silently omit history or authorize more sending. This local
storage format neither changes order/swap wire signatures nor supplies external
freshness evidence.
