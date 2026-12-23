# Browser confirmed recovery contract observation

This local regtest interface supplies confirmed funding and spend semantics to [complete recovery authorization](recovery-authorization.md). It MUST NOT reactivate a journal, sign, send, expose a locally held secret or release inventory. Mainnet remains disabled. Both chains, all historical candidates, the joint dual-chain window, ownership and protected independent approval still require a complete recovery review.

## Authenticated binding

`validate_browser_recovery_binding(context,actor,binding,now_utc)` MUST validate the historical signed agreement and the actor's membership. The strict local binding MUST be exactly one of:

- `{type:"frozen",request_json,frozen_at_utc}`: existing complete native frozen-funding validation MUST establish the actor's own leg, exact funding txid, inputs, amount, script and signatures. frozen_at_utc MUST not exceed current UTC.
- `{type:"notice",leg,event}`: leg MUST be first or second. The FUNDING_NOTICE signature, network_context, author for that leg, agreement/trade, exact txid/vout, amount, script hash, both signed READY events and funding cutoff MUST be verified under existing notice rules. txid MUST be canonical lowercase hex; vout MUST be a canonical u32 decimal string. The event is validated at its historical creation time, not treated as a fresh trading grant. created_at MUST not exceed now_utc even when it is later than the immutable agreement context timestamp.

Current UTC MUST not precede the agreement context's historical UTC. Duplicate/unknown fields and numeric JSON tokens MUST fail under the existing strict local parser and its size bound. Validation MUST perform no chain requests. The no-authority `purity-browser-recovery-binding-v1` result commits trade_id, agreement_id, local_author_pubkey, leg, chain_profile, script_pubkey, outpoint_txid, outpoint_vout, binding_type and nullable notice_event_id. Four permission flags MUST be false.

## Confirmed Electrum observations

`BrowserRecoveryPoolScan.from_electrum(context, actor, binding, proof, now_utc)` repeats binding validation against the active Electrum profile, script history, indexed positions and bound outpoint. The history and outpoint reports MUST agree on confirmation location and witness. A different output matching the agreed script and amount, a coinbase at the bound outpoint or a wrong funded amount MUST fail. Frozen bindings accept a different confirmed witness only after verification of all inputs against the frozen prevouts. `confirmed_observation()` reads the resulting confirmed record.

The result format MUST be `purity-browser-recovery-contract-v1`, with the scan's profile/network/source/start_height/tip_hash/tip_height/tip_chainwork and UTC observation/check/expiry fields, agreement/trade/accept/local-author identifiers, leg, outpoint_txid/vout, binding_type, nullable notice_event_id, funding, spend, status, utxo_status=`unknown`, mempool_status=`unknown` and four false permission flags. It MUST NOT contain raw transactions or a secret preimage.

`funding` is null or the exact confirmed ChainScriptMatch without its nested spend, plus wtxid. `spend` is null or txid, wtxid, block_hash, height, confirmations, parent_mtp, branch, agreed_payment and secret_publicly_observed. Status MUST be one of:

| status | Meaning |
| --- | --- |
| not_observed | The bound funding is absent from the returned confirmed script index. |
| confirmed_no_confirmed_spend | The index reports the bound output with no confirmed spend. |

| confirmed_spent | Exact confirmed spender witness checked; branch may still be unknown or payment unagreed. |

A confirmed spend MUST match the transaction and witness reported by both the script and outpoint indexes. Native HTLC verification classifies the branch and checks the expected payout or refund destination, minimum net amount and positive fee within cap. Refund payment requires parent MTP strictly above the locktime. A matching preimage in the spending input sets secret_publicly_observed, including on unknown branches. The summary MUST omit the preimage. Previous exposure or public knowledge remains recorded.

Only a known branch with agreed payment can contribute successful settlement evidence. Recovery additionally requires the authenticated history, both chain observations, ownership and independent approval.

## Current local pool semantics

The Electrum-backed handle retains the reviewed tip MTP and expiry. `observe_mempool` strictly decodes the scoped pending transactions and binds relevant funding or spend bytes to the authenticated outpoint.

`finish(now_utc)` MUST reject time before construction or after the verified path's expiry. Its `purity-browser-recovery-pool-v1` result MUST retain agreement/actor/outpoint/profile/verified-tip/start/UTC binding and four false permission flags, with `tip_mtp`, `pool_transactions_supplied`, `pool_completeness="caller_must_verify"`, `mempool_admission="unverified_node_hint"`, `utxo_status="unknown"` and `mempool_status="unknown"`. `funding` is null or the bound local-pool funding's `{txid,wtxid}`. `spend` is null or `{txid,wtxid,branch,agreed_payment,secret_publicly_observed,refund_mature}`. No raw or preimage may appear in this summary.

The shared native HTLC signature/template and payment checks MUST be used for both confirmed and pool spends. Pool refund maturity MUST use the verified current tip MTP strictly greater than the locktime; it MUST NOT use wall-clock UTC. `refund_mature` only reports this timelock predicate, and does not assert script validity, network admission or refund success. `agreed_payment` describes the signed proposed payment, even when its parent is not confirmed; it MUST NOT mean settled. Invalid templates/signatures MUST remain branch=unknown, with no agreed payment. A matching witness preimage MUST still mark public observation for that bound input, including unknown templates. No false/null result may erase existing secret exposure or public knowledge.

The scanner depends on the selected Electrum service for scoped transaction membership. The browser compares independent reads of the same script before and after confirmed and candidate observations. Missing spends provide no global absence or inventory-release authority.

## Combined browser reader

`BrowserChainBackend.getRecoveryContractObservation(snapshot,script_pubkey,start_height,candidates,context,actor,binding,signal?)` MUST validate the native binding and reader profile and script before the first online request. Reuse the candidate and script observation deadline and byte budget for both the contract outpoint and the additional confirmation positions.

The reader MUST bind the confirmed funding and spending transactions to the indexed outpoint and confirmation positions. A pending funding or spender returned by the service MUST appear byte-for-byte in the scoped script mempool. A final scoped mempool read and tip recheck MUST agree before the observation is returned. Online responses MUST contain a classified confirmed spend or a state with no confirmed spend.

The deeply immutable result format is `purity-browser-recovery-contract-observation-v1`: script (complete confirmed/script and decoded local pool), candidate_scan, contract, pool_contract and four false permission flags. Candidate raw MUST NOT be uploaded as a selected query; the contract summary contains no raw or preimage. Public pool transaction bytes remain in the local existing script observation. This per-chain operation MUST NOT claim a simultaneous dual-chain authorization window, consensus finality or network mempool admission. Complete authorization MUST reconcile both chains, bind authenticated full catalogue/revision/epoch, consume the current pool classifications, prove keys and independently recheck observations around approval before its protected atomic transition.

The joint funded-trade observation wrapper is specified in [browser-recovery-review](browser-recovery-review.md). It is not protected recovery authorization.
