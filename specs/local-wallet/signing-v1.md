# Experimental protected wallet signing v1

REQ-006 / REQ-009 / TASK-010. Local user-owned signer adapter. This changes no wire,
HTLC or settlement schema. It returns valid signatures, not permission to publish
orders, send transactions, expose secrets, settle inventory or activate recovery.

`signFunding(id,request_json,unsigned_tx_hex,max_fee,options)` and
`signSpend(id,request_json,unsigned_tx_hex,max_fee,options)` MUST require an unlocked
root and the session's authenticated [single agreement](binding-v1.md). Caller MUST
NOT provide another context, seed, identity or HTLC key. All private material remains
inside the wallet and native signer. SignRequest MUST NOT contain the preimage.

Preflight MUST match the actor's leg/branch, chain-specific input/change scripts,
branch public key, independent nonzero canonical u64 ceiling, request local fee cap,
complete native-reconstructed unsigned transaction, trade/agreement/profile IDs and
original signed terms. Unknown request fields and malformed transactions MUST fail.
Native signing MUST repeat its complete ownership/template validation. Result metadata
and signatures MUST be validated again by native funding finalization or spend-signature
verification before a signed result is recorded or returned. Refund presigning does
not prove MTP maturity, current unspent status or sufficient fees for broadcast.

options is `{approve,clock?,monotonic?,signal?}`. Default clock is local UTC seconds,
default monotonic is performance.now milliseconds. Injected clocks MUST be trusted
local application/test clocks, never relay or remote RPC clocks. A single scope starts
before wallet-lock acquisition and MUST cover decryption, preview, confirmation,
strict intent write, signing, result validation and strict completion write. UTC and
monotonic readings MUST NOT decrease. Both UTC expiry and 30000ms elapsed are strict
upper bounds; a real 30-second cancellation timer additionally bounds pending work.
UTC addition MUST fit u64. Funding expiry is the earlier of review+30 seconds and
the original first/second funding deadline. Expiry MUST NOT renew after an await.

Each approval body is exactly
`{format:"purity-local-wallet-signing-request-v1",wallet_id,session_id,binding_id,
nonce,operation,request_json,unsigned_tx_hex,max_fee_sat,reviewed_at_utc,
expires_at_utc,template}`. nonce is fresh CSPRNG raw32 lowercase hex. operation is
SIGN_FUNDING, SIGN_HTLC_SPEND or SIGN_FUNDING_FEE. template is the complete native preview. The callback
receives deeply frozen `{operation,body,context,binding,funds_authorized:false,
broadcast_authorized:false}` and the scope AbortSignal as a second argument. context
is TaggedHash(Purity/LocalWalletSigning/v1,canonical UTF-8 body). It MUST NOT receive
private scalars, the seed or secret. Callback MUST NOT reenter the same wallet lock.
It MUST return an actual boolean. false returns null without signing/history; nonboolean,
closure, cancellation, stale source or expiry MUST reject. Cancellation MUST release a
pending approval/queued wallet lock; late callback results MUST NOT authorize anything.

Signing records share the sessions store under
`signing/wallet_id/session_id/nonce`. Exact envelope:
`{format:"purity-local-wallet-signing-v1",wallet_id,session_id,binding_id,nonce,
iv,ciphertext}`. IV is fresh raw12 lowercase hex, ciphertext includes GCM tag. AAD
is UTF-8 JSON.stringify of
`["Purity/LocalWalletSigning/v1",root_hash,wallet_id,session_id,binding_id,nonce]`.
Plaintext is exactly `{format:"purity-local-wallet-signing-body-v1",status,body,
context,signed_at_utc,result_json,funds_authorized:false,broadcast_authorized:false}`.
It is encrypted with the root unlock key; no plaintext request/history enters public
settings or network traffic. Authenticated-read ciphertext limit is 524288 hex chars.

After true approval and exact source revalidation, status=approved with null result
and signed_at MUST be create-only durably committed before native signing. The same
strict transaction MUST compare the exact bound-session predecessor. After native
signing and validation, status=signed with original body/context, current signed_at
and exact native result_json replaces only the matching approved record via another
strict compare-and-write transaction. A signature MUST NOT return before completion.
A completion or return can fail after earlier durable effects: approved means only
intent was approved, signed means a signature was stored, neither means it was delivered
or broadcast. Interrupted approved records MUST remain and MUST NOT automatically retry.
Another explicit approval creates another nonce and preserves prior records.

`getSigningHistory(id,afterNonce?)` MUST authenticate root, session and bound agreement,
then each record's exact fields/AAD/body digest, reconstructed historical template,
original identity/profile/role, signed timestamp window and native signature result.
It MUST recheck current stored values, return frozen data and never call a signing
primitive. Pages contain at most 128 entries in nonce order, with next_nonce or null;
nonce order is not chronological. It MUST NOT claim completeness/latestness from a
selected page. Histories do not provide current fee/chain proof, funding or recovery
permission. Root/session exports still do not include this separate history or replace
the full SDK trade journal; complete encrypted backup/import remains required.

`approveWalletSigning(request,signal)` is the optional reference dialog. It MUST
verify body digest, show operation/chain/role/amount/fee/ceiling/expiry/template txid,
require an explicit approval button, support refusal/Escape/abort and never send a
transaction. Initial focus MUST retain the heading and risk explanation at the top.
It is a signer UI component for the future accepted-order flow, not a complete funds UI.

Runtime MUST independently enforce current UTXO/isolation/fee/risk/READY/state and
durable SDK action/broadcast boundaries. It MUST persist exposure before constructing
a witness containing secret, and never infer redemption confirmation from signing.
The adapter does not protect compromised unlocked JS/WASM, prove external anti-rollback
or guarantee physical storage durability/full key erasure. Mainnet remains disabled.

## Funding fee approval and history

`signFundingFee(id,frozen_request_json,frozen_at_utc,parameters_json,
unsigned_tx_hex,max_fee,options)` MUST use the same encrypted strict intent/completion
workflow, with operation SIGN_FUNDING_FEE. Its request_json MUST be exactly the
JSON object `{frozen_request_json,frozen_at_utc,parameters_json}`. The full frozen
funding, CANCEL/CPFP parameters, complete unsigned template and independent fee cap
MUST be committed in the approval body and signing digest. The original authenticated
binding context MUST be used; callers MUST NOT supply a replacement agreement.

Before asking for approval, the public plan MUST validate the own funding leg,
all inputs/change and cancellation return destination, profiles, amounts and complete
Native template. The wallet MUST additionally invoke the [owned Native preflight](signer-v1.md)
with its internal material and compare the complete reconstructed template. It MUST
NOT put seed, identity keys or preimages in the approval or request. Native signing
MUST repeat ownership/template checks after the strict intent commit. The original
fee finalizer MUST verify signatures before strict completion and before returning.

The original context.now_utc and frozen_at_utc MUST be retained during preflight,
signing and cold history verification. Current trusted local UTC and monotonic
checks independently enforce the same single 30-second signing budget. The new
funding cutoff MUST NOT shorten this recovery-signature budget. A late CPFP signature
therefore does not establish permission to stage or broadcast it: the original SDK
MUST still enforce its current cutoff, quote, UTXO, package/RBF and action gates.

A successful result is exactly `{format:"purity-wallet-funding-fee-signature-v1",
signatures,fee_sat,funds_authorized:false,broadcast_authorized:false,
secret_exposure_authorized:false}`. Refusal or failed intent persistence MUST cause
zero signing. Signer interruption or failed completion persistence MUST leave the
approved-only encrypted record and MUST NOT return signatures. No automatic retry
is performed. Cold history MUST rebuild the original fee template and verify the
signed result through the original finalizer, without signing, staging or sending.
This local API does not itself install a runtime watcher, establish current chain
proof, stage a candidate, cancel funding or release inventory. Mainnet is disabled.
