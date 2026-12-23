# Experimental owned funding fee disclosure and dispatch v1

REQ-006 / REQ-009 / TASK-010. Local regtest API, no wire/settlement change.
`WalletWatchActions.dispatchFundingFee(options)` MUST act only in the current
original owned watch/held writer, created wallet journal and original binding.
Options MUST be exactly `{candidate_context,fee_policy,max_fee_sat,
min_fee_increment_sat,max_quote_age_seconds,approve,approveDisclosure}`.
Caller-supplied backend, signer, raw transaction, clock or signal MUST NOT be accepted.

The latest retained SDK candidate MUST match candidate_context. Its original frozen
funding, parameters, complete unsigned transaction and signatures MUST match a
completed SIGN_FUNDING_FEE entry authenticated by the [protected signer history](signing-v1.md).
The current stored signing envelope MUST also be decrypted with its original
signing AAD and compared field-for-field with that validated entry before any
approval. Capturing unvalidated current ciphertext after reading history MUST NOT
be sufficient. The exact current envelope becomes an additional source predecessor.

Original session, swap origin, READY, maker ledger/TAKE/ACCEPT or taker reply/binding,
signing envelope, frozen funding and latest candidate MUST remain unchanged through
approvals, attempt writes, uploads and result writes. Existing SDK funding fee quote,
Electrum outpoint, input isolation, fee cap, time and state gates remain required.
The optional SDK sourceGuard MUST refresh before/after attempt/delivery persistence
and run its synchronous check inside CAS. It MUST only add safeguards.

BROADCAST_FUNDING_FEE and DISCLOSE_SIGNED_FUNDING_FEE MUST be independent explicit
boolean approvals. Disclosure MUST identify endpoint, kind, candidate/dispatch
contexts, txid/wtxid, fee policy, expiry and request_digest. The latter is
SHA256(UTF-8 lowercase signed_tx_hex), not the decoded transaction bytes. The prompt
MUST state service_can_broadcast=true because the selected gateway receives the signed bytes for publication.
No preimage or private key may enter either approval or signer request.

One UTC/monotonic/real timer scope (1–30 seconds) MUST start before wallet-lock
acquisition and MUST NOT renew after awaits. The deadline MUST be no later than
the original SDK review expiry. Callback cancellation, closure, expiry, nonboolean
approval or changed source MUST fail without subsequent raw upload. Explicit refusal
returns null while retaining the original staged candidate/signature.

## Encrypted disclosure records

Store at `funding-fee-disclosure/wallet_id/session_id/nonce`, at most 32 records.
Nonce is fresh CSPRNG raw32 lowercase hex. Envelope is exactly
`{format:"purity-local-wallet-funding-fee-disclosure-v1",wallet_id,session_id,iv,ciphertext}`.
IV is fresh raw12. AAD is UTF-8 JSON.stringify of
`["Purity/LocalWalletAccept/v1",root_hash,wallet_id,session_id,
"purity-local-wallet-funding-fee-disclosure-v1",trade_id+"/"+nonce]`.
The encrypted plaintext MUST contain exactly format, nonce, session_id, binding_id,
trade_id, agreement_id, candidate_context, dispatch_context, kind, leg, chain_profile,
funding_txid, endpoint, txid, wtxid, request_digest, fee_policy, approved_at_utc,
expires_at_utc, status, attempts, closed_at_utc and result.

The wallet approved record and SDK sending attempt MUST both be strictly persisted
before the first raw upload. The `electrum_cancel_broadcast` and `electrum_cpfp_broadcast` requests MUST
bind the signed transaction, txid, wtxid, fee and tip. CPFP also binds the parent wtxid. Each appends one wallet attempt
`{op:"broadcast",started_at_utc}` before fetch. Historical `funding_preflight`
and `broadcast` attempts retain their original format. At most 16
requests are retained per record. Only the actor's chain, bound endpoint and exact
retained signed transaction may pass the upload gate. The gate MUST verify the
corresponding durable SDK dispatch context/candidate attempt.

Statuses are approved, attempted, completed or unknown. Completed is a returned
local delivery result, never chain confirmation. Accepted/unknown/rejected responses
MUST retain their exact txid; no acceptance may be fabricated. An upload or result
write may fail after earlier durable effects. Preserve the last committed attempts;
if an unknown update itself cannot commit, keep the prior approved/attempted record.
SDK and wallet writes are separate transactions, not one atomic transaction.

`getFundingFeeDisclosures(id)` MUST authenticate root/session/binding, each AAD and
strict schema/context/role/timestamp/result linkage, and reread the stored envelope.
It returns frozen metadata with funds_authorized/broadcast_authorized/
secret_exposure_authorized all false. Reading MUST NOT sign, reconnect to a service,
restart dispatch, establish latestness, release inventory or authorize recovery.
Cold ordinary watch MUST NOT reuse an approval or create a new upload. Recovery,
confirmed cancellation evidence, actual Core and fee UI are separate subsequent
requirements. Mainnet remains disabled.
