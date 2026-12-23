# Browser funding fee preparation, protected staging and dispatch

This experimental regtest coordinator implements preparation, encrypted staging and separately approved dispatch. Mainnet MUST remain disabled. [Funding](funding.md), [fee templates](browser-funding-fees.md) and the signed agreement remain authoritative for the original contract. Each publication MUST be independently approved and durably recorded before broadcast. Preparation and staging MUST NOT disclose signed transactions to the chain service.

## Electrum cancellation

Ordinary `CANCEL` requires the original funding to be unconfirmed and every original input to be confirmed and available on the selected Electrum service. The dual-chain isolation verifier MUST bind the original inputs, exact prevout amounts and scripts, and both current tips. A pending spender blocks the ordinary route. The current fee target uses the Electrum estimate if available and permitted by the local fee policy. The minimum also covers the original funding fee plus the explicit increment and any greater retained cancellation fee plus the increment.

The Electrum quote uses `pool`, `ancestors`, `package_hint` and `change` set to `null`. Its `inputs` bind each original txid, vout, amount, script, creation height and block hash, confirmations and coinbase status. The `fee_hint` records `electrum_fee_quote` for the same tip. The browser and native archive validators MUST independently authenticate the quote, signature and exact candidate. Dispatch MUST revalidate the quote and both tips before and after committing the approved attempt. `electrum_cancel_broadcast` publishes the single original candidate. The gateway rechecks current availability, input signatures, the owned return output and exact fee. A current conflict blocks publication. Cold reopen keeps the same candidate and attempt for observation. Further explicit attempts require a fresh quote and approval of the same signed bytes.

## Electrum CPFP

Ordinary `CPFP` MUST authenticate the exact pending funding transaction, each of its confirmed inputs and available owned change at vout 1 using the selected Electrum index. The inputs MUST satisfy the same dual-chain isolation policy. Each indexed input MUST be occupied by that funding transaction, including its witness. With all parent inputs confirmed, use the authenticated parent's fee and vsize to calculate the parent-child rate. The child fee MUST meet the individual rate, the parent-child rate, the configured minimum increment, and each previous child fee plus the increment.

The Electrum quote uses the same compact inputs and fee hint. `pool`, `ancestors` and `package_hint` MUST be null. `change` MUST contain the parent `txid`, `wtxid`, `vout`, `amount_sat` and `script_pubkey`. Browser and Native archive validation MUST independently bind the original change and recompute the required fee. `electrum_cpfp_broadcast` binds the approved child and `parent_wtxid` to the same tip. The gateway MUST check live parent inputs and change, the same owner script, the child signature and the exact fee. A pending change spender stops the ordinary route. The wallet preserves the approved child and broadcasting record if the response is unknown.

The legacy node-specific pool, preflight and fee schemas below document the existing archive format. Their recorded data remains readable. The Electrum service does not supply global pool or replacement-admission facts.

## Preparation

`prepareFundingFee(snapshot,revision,epoch,verifier,options,check)` MUST authenticate the exact historical frozen funding, original signed agreement, both durable READY bytes, actor, leg and control checkpoint. Historical authentication MUST NOT renew deadlines. Current money eligibility MUST be checked separately: a settled trade, irreversible secret exposure/public knowledge or any retained funding confirmation disallows these fee preparations. CPFP additionally requires no recovery isolation or funding termination.

Options MUST capture both distinct `BrowserChainBackend` instances with their local verified chain profiles, explicit `CANCEL`/`CPFP`, fee policy, positive fee cap and increment, minimum net amount, owned return script, local abort choice, original input locators, quote age (1–30 UTC seconds), local approval, public-only external signer, clock and optional cancellation signal. Policy, locators and scalar options MUST be captured before awaiting user callbacks. Each local approval MUST return boolean `true`; a truthy string MUST NOT approve.

The whole operation MUST have a 30-second elapsed deadline, cancellation and an active writer/CAS fence. Application UTC and each reader UTC MUST not rewind or diverge beyond the signed clock uncertainty. A quote expiry MUST be the minimum of the original operation age and all verified evidence expiries; repeated checks MUST NOT renew it. CPFP requires each current UTC upper bound to precede its own funding cutoff. CANCEL requires explicit local abort or a current UTC lower bound after that cutoff. Neither condition is evidence that original funding can never confirm.

Both tips MUST remain identical in profile/hash/height/MTP/chainwork. The target chain MUST have exact supported node version and reliable full RBF policy. The original HTLC MUST be absent from the complete confirmed-script scan. Every original input MUST have freshly revalidated positive dual-chain isolation/ancestry and target-chain no-confirmed-spend proof with exact amount/script. Local pool hints MUST bind one complete membership/sequence window. Inputs MUST all be unspent in both chain and mempool views or all consumed by the same exact authenticated original funding/known CANCEL bytes. Partial, unknown or confirmed conflicts MUST fail.

CPFP additionally requires the exact parent in that pool, its original base fee/vsize, complete ancestor fee/vsize and a positive owned change vout 1, or an exact known CPFP conflict with its complete descendant fee package. CANCEL MUST include a complete descendant package for a known conflict. These node hints MUST NOT be labeled global consensus or finality proofs.

The integer fee MUST cover the conservative full witness size at the maximum of local floor, relay/mempool floors and any required estimate, within explicit local ceiling and total cap. CPFP MUST also cover the ancestor-plus-child package target less actual ancestor base fees. Conflict replacement MUST cover all descendant base fees plus positive increment and strictly exceed the direct predecessor fee rate using the conservative new size. Every prior same-operation candidate MUST impose its retained fee plus the new positive increment. Mining modified fees MUST NOT supply transaction costs. Insufficient reserve/cap MUST fail without weakening the policy.

The quote MUST be re-read byte-semantically unchanged after approval, after signatures, after encryption and immediately before the indexed write. The external signer receives only the original public context/request/actor/frozen time, exact parameters, approval context and Native checked template. No private key or preimage is provided. Native finalization MUST independently verify all original input/change ownership, template and low-S SIGHASH_ALL signatures.

## Exact local records

A candidate is exactly `{review,context,record,signatures}`. `record` is the Native finalized fee candidate; `signatures` is the ordered public signature array.

`review` is exactly `{format,trade_id,agreement_id,local_author_pubkey,leg,journal_revision,writer_epoch,state_digest,nonce,kind,termination,quote,input_locators,fee_policy,max_quote_age_seconds,min_fee_increment_sat,reviewed_at_utc,expires_at_utc}`. Format is `purity-browser-funding-fee-review-v1`; nonce is 32 random bytes in lowercase hex. `state_digest` uses `Purity/LocalRecoveryState/v1` over sorted local snapshot JSON. `context` is a SHA256 tagged hash using `Purity/BrowserFundingFeeCandidate/v1` over recursively key-sorted JSON of the entire review. This local storage encoding MUST NOT replace the protocol wire signing encoding. Integers are canonical decimal strings; `termination` is null for CPFP, `LOCAL_ABORT` or `CUTOFF_PASSED` for CANCEL.

`quote` is exactly `{parameters,required_fee_sat,effective_sat_per_kvb,max_vsize,funding_observation,tips,pool,inputs,ancestors,package_hint,change,fee_hint}`. Tips bind both profiles and full header summaries. `funding_observation` is exactly `{status:"not_observed",txid,wtxid,tip_hash}`. Pool, input/change, ancestor, descendant and fee hints use the corresponding strict reader schemas. `ancestors` and `change` are null for CANCEL; `package_hint` is null if there is no known conflicting candidate. The reviewed Native fee equals the computed integer requirement. Unknown fields and mismatched bindings MUST fail.

## Protected encrypted journal

`BrowserWriter.stageFundingFee(options)` MUST prepare against its exact revision/epoch and append only through the protected writer path. Ordinary `commit` or initial journal creation MUST NOT inject, append, rewrite or remove `funding_fee_candidates`, `funding_fee_termination`, `funding_fee_attempts` or `funding_fee_deliveries`. Candidate and attempt counts MUST each be bounded to 128.

A first CANCEL candidate MUST atomically persist `{format:"purity-browser-funding-fee-termination-v1",candidate_context,reason,terminated_at_utc}`, authenticated recovery origin, Native recovery-only control/state and paused watch. Later CANCEL candidates MUST retain that first termination. CPFP after any CANCEL MUST fail. An active watcher noticing termination MUST halt ordinary funding/reveal actions while continuing original script/funding and public-secret observation. Cancel preparation MUST NOT ACK or delete any prior outbox item, release inventory, change the HTLC or silently reactivate the journal.

Decryption and generic future commits MUST independently reconstruct every Native template/signature/transaction, recompute context, validate strict quote/policy schemas and fee arithmetic, retain increasing revisions and the entire candidate lineage, and validate termination/state consistency. Historical authentication MUST remain possible after current confirmations, public secret observation or recovery takeover; that readability MUST NOT authorize a new money action. A failed write or lost writer scope MUST leave no staged candidate/termination and publish nothing. Reopening preserves history and remains recovery-only without automatic signing or sending.

Protected CANCEL staging MUST record the canonical `FUNDING_TERMINATED` pause cause with null leg/tip, the retained watch round and candidate review UTC, unless that cause already exists. All earlier pause causes MUST remain unchanged and ordered. An already paused watch with no recorded cause MUST first retain a canonical `LEGACY_UNKNOWN` cause. Protocol termination alone MUST NOT be mislabeled as an unknown chain-observation failure; existing chain/reorg/legacy faults MUST NOT be erased. The causes and paused watch MUST commit atomically with the candidate/termination and isolation.

An already active watcher MUST adopt the exact durable pause-cause prefix before adding causes discovered locally. It MUST retain any previously detected but not yet persisted distinct reason/leg pairs after that prefix. It MUST NOT regenerate a persisted cause at a later UTC, round or tip. A protected CANCEL committed within that original writer session MUST allow subsequent observation to persist without rewriting the termination cause or granting new financial authority.

## Independently authorized dispatch

`BrowserWriter.dispatchFundingFee(options)` MUST accept only the latest authenticated candidate context, two correctly bound owned backends, explicit current fee policy, positive total cap and replacement increment, quote age 1–30 seconds, a separate boolean approval callback and optional clock/cancellation signal. The total cap MUST cover the candidate fee. The increment MUST NOT weaken its preparation increment. Dispatch MUST NOT sign again, alter funding or infer approval from preparation.

Dispatch MUST re-run the same current eligibility, positive input ancestry, dual tips, exact pool membership/sequence, conflict package and fee checks. The immutable candidate fee MAY exceed the newly calculated minimum but MUST cover it. The current quote MUST remain unchanged through independent approval, encryption/CAS and the first raw-bearing preflight. The original overall 30-second elapsed deadline and UTC quote expiry MUST NOT renew. Unknown or confirmed conflicts, secret knowledge, funding confirmation, changed tips/fees or revoked writer scope MUST fail. CPFP remains unavailable in recovery-only; explicit CANCEL may retain recovery isolation.

An attempt is exactly `{review,context}`. Its review has the preparation review fields with format `purity-browser-funding-fee-dispatch-v1`, plus `candidate_context` and `max_fee_sat`. It binds its own current revision, epoch, full current state digest, fresh 32-byte random nonce, current quote and policy. Its context is the tagged hash `Purity/BrowserFundingFeeDispatch/v1` over recursively key-sorted review JSON. The referenced candidate MUST have been the latest at that attempt's revision. Preparation and each explicit retry MUST have distinct contexts; a prior attempt MUST NOT authorize another upload.

The dedicated writer MUST encrypt and append `funding_fee_attempts` under the active CAS fence before a raw transaction leaves the local runtime, including for `funding_preflight`. The backend MUST independently reconstruct and verify the exact Native transaction/template/signatures before upload. It MUST verify the preflight's exact txid/wtxid/size/fee/tip and current fee budget, then re-read the quote before broadcast. A failure after a raw-bearing preflight MUST preserve the attempt and return `unknown`, suppressing subsequent broadcast if gates changed. A remote preflight service can publish the uploaded transaction.

Delivery is exactly `{attempt_context,observed_at_utc,result}`. `result` is `{state,txid}` for accepted/unknown, or `{state:"rejected",txid,code}` with a safe integer RPC code. The time MUST be no earlier than its attempt. A result MUST reference one retained attempt and the exact candidate txid; duplicate results MUST fail. Saving a post-upload result does not require renewing an expired funding quote. If result storage fails, the pre-upload attempt MUST remain durable without fabricating a result.

Decryption and all future commits MUST validate strict attempt/delivery schemas, rehash contexts, re-verify Native signatures and complete quote arithmetic, and preserve ordered revisions and the entire history. Orphan, forged, wrong-candidate, weakened-policy or conflicting records MUST fail. No result is confirmation, consensus, settlement or inventory authority. Neither candidate/attempt nor delivery MUST ACK original funding or delete an outbox entry. Cold reopen MUST retain all records and remain recovery-only without automatic upload or signing. A current candidate already observed in the pool is handled by observation/recovery, not a fresh grant inferred from that presence.

## Remaining gate

Replacement observation/reconciliation, original funding late-confirmation refund handling, independently approved recovery reactivation and inventory finality still require full integration acceptance. Normal TLS and official-service disappearance acceptance remain open. Passing this subtask MUST NOT close Phase 7, Phase 8 or Phase 9. Actual two-chain Chrome acceptance MUST distinguish fixture negotiation/READY and test-wallet signing from browser-generated durable funding and fee actions; one confirmation MUST NOT be reported as global finality.

## Optional local wallet source guard

`BrowserWriter.stageFundingFee(options,sourceGuard?)` MAY receive a local
`{check:()=>void,refresh:()=>Promise<void>}` guard. Its function references MUST be
captured at invocation. The guard MUST only add validation and MUST NOT bypass the
original quote, Native history, current writer, time, chain or CAS checks. refresh
MUST run within the existing asynchronous current-state checks, including after
signature/revalidation and encryption before CAS; check MUST also run inside CAS.
After persistence the writer MUST retain the new revision/current snapshot before
refresh/check run again. A failed post-commit guard MUST reject the caller and
preserve the committed candidate. Separate wallet/journal stores MUST NOT be
represented as one atomic transaction. The [owned wallet adapter](../../local-wallet/funding-fee-stage-v1.md)
MUST revalidate its original wallet/READY/negotiation sources using this guard and
MUST require fresh independent source checks again before any later dispatch.
Calls without a source guard MUST remain compatible with the original SDK behavior.

The same optional local sourceGuard applies to
`BrowserWriter.dispatchFundingFee(options,sourceGuard?)`. Guard refresh MUST run
in the existing current-state checks and before/after each attempt or delivery
persistence; synchronous check MUST also run inside CAS. Record/current/expected
revision MUST first retain a successful commit, even if a later guard fails.
A committed attempt MUST survive failure and MUST NOT imply any raw upload occurred.
The [owned disclosure adapter](../../local-wallet/funding-fee-transport-v1.md) adds
its separate encrypted disclosure and upload attempts. Guards and disclosure
approval MUST NOT weaken the original SDK quote or action gates.
