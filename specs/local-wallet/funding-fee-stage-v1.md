# Experimental owned funding fee staging v1

REQ-006 / REQ-009 / TASK-010. Local wallet/runtime API, no wire or settlement change.
`WalletWatchActions.stageFundingFee(options)` MUST run only in the current callback
of the original created wallet journal, with its held writer and original watch.
Cold recovery MUST NOT acquire new ordinary fee-staging authority through this API.

Options MUST be exactly `{kind,fee_policy,fee_cap,min_fee_increment_sat,
min_net_amount,local_abort,input_locators,max_quote_age_seconds,approveFee,
approveSigning}`. Caller-provided backends, signers, return scripts, clocks or signals
MUST NOT be accepted. The wallet MUST supply its bound backends and its own funding
return script. Plain values and callback references MUST be captured before awaits.
The original SDK MUST enforce current UTXO/positive ancestry, funding/change ownership,
mempool/package/RBF/fee policy, confirmation/secret conditions and termination rules.
Successful wallet staging MUST NOT weaken any existing SDK gate.

STAGE_FUNDING_FEE and SIGN_FUNDING_FEE MUST be independent approvals. The former
commits the original SDK quote/review; the latter uses the [protected signer](signing-v1.md)
with internal keys and Native preflight. Signing intent and completion MUST remain
strict encrypted writes. The signing deadline MUST NOT exceed the original staging
scope or SDK review expiry. A single original local UTC/monotonic/real timer budget
of at most max_quote_age_seconds (1–30 seconds) MUST NOT renew after an await.

Original authenticated session, swap origin, local READY and maker ledger/ACCEPT/
TAKE or taker reply/binding sources MUST remain unchanged through both approvals,
intent, signing, completion and candidate commit. The SDK's optional local
`sourceGuard={check,refresh}` second argument MUST capture its functions at invocation;
check is synchronous scope validation, refresh asynchronously rechecks wallet source.
The SDK MUST invoke refresh within its existing current-state checks, including
after signature/quote revalidation and encryption but before candidate CAS, check
inside CAS, and refresh after successful persistence. Without a guard the original
SDK behavior MUST remain compatible. A guard MUST only add checks, never authority.

Wallet and SDK stores are separate; no cross-store atomicity is claimed. A source
change detected before CAS MUST prevent candidate persistence. A late change after
CAS MUST reject the caller while preserving the committed candidate and signing
history. Failure MUST NOT erase or automatically recreate earlier records. Later
broadcast MUST require fresh source and independent SDK approval again.

Return only `{context,txid,kind,chain_profile,fee_sat,funds_authorized:false,
broadcast_authorized:false,secret_exposure_authorized:false}`. Explicit refusal
returns null without fee signing or candidate persistence; malformed approval,
source change, expiry or persistence error MUST fail. CANCEL MUST retain original
funding/observation/refund obligations and paused history. A staged cancellation
MUST NOT release inventory. Actual dispatch and confirmed cancellation evidence
are independent subsequent operations. Mainnet remains disabled.
