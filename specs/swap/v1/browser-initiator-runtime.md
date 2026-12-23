# Browser Initiator public-secret recovery runtime

Status: experimental regtest product integration; comprehensive Phase 7 approval remains open. This contract supplements [the Native plan](browser-initiator-redeem.md) and [the reader](browser-initiator-reader.md). It MUST NOT authorize first private-secret disclosure.

## Fixed source and target

`prepareInitiatorRedeem`, `dispatchInitiatorRedeem` and `validateInitiatorRedeemHistory` MUST use the Initiator's original first frozen funding as the public-secret source and the signed second funding notice as the target binding. The runtime MUST recover the signed Context/control identity, require original READY/watch/funding flags and the durable monotonic `secret_exposure_possible` flag, and compare the snapshot/control state except for the existing recovery-only projection.

At least one independently verified public mempool-preimage or confirmed funding-spend record MUST be retained with its matching public-observation flag. A local secret alone MUST NOT satisfy this condition. Confirmed knowledge MUST match the retained observed-secret metadata and spend record; all supplied public knowledge MUST agree on the secret. Native MUST verify the source evidence, original first funding, second notice, original READY pair and complete signed redeem record. Source-chain disappearance after public knowledge was verified MUST NOT erase that knowledge or require a new private reveal.

The second notice MAY be retained in `private_peer_funding_notice.inner_event_json` or the existing first-reveal risk request. Every present source MUST identify the same signed event and original READY pair. The retained raw inner event MUST be passed to the strict Native notice validator before chain IO; parsing and reserializing it MUST NOT suppress duplicate-key checks. The current reader MUST reject future notice creation and provide owned second-chain proofs/current fee and outpoint hints before preparing an action.

## APIs and independent consent

The role-specific `InitiatorRedeemCandidate`, `InitiatorRedeemOptions` and `InitiatorRedeemDispatchOptions` MUST retain the corresponding Native Initiator record types. Shared runtime code MAY implement both roles; callers MUST NOT change the target role through options, records or approvals. The Participant's existing APIs, history domains and first-chain target MUST remain compatible.

Preparation options are `backend`, `parameters_json`, `creation_height`, `fee_policy`, `approve`, `signer`, optional `clock` and `signal`. Unknown options MUST fail. The `STAGE_INITIATOR_REDEEM` approval MUST bind a fresh tagged digest of the complete review, including trade/agreement/actor, original snapshot digest, journal revision/writer epoch, recovery origin, random nonce, verified assessment and bounded UTC interval. Signer requests MUST contain only context/spend-request JSON, unsigned transaction, signing pubkey, sighash, secret hash and approval context. They MUST NOT contain the secret or assembled witness.

The runtime MUST recheck writer ownership, current revision, clock, cancellation, fresh target and fees around consent, signer invocation and encrypted persistence. Native MUST assemble and validate the complete signed spend after consent. No staging action MUST upload the signed transaction.

Dispatch options are `backend`, `fee_policy`, `max_fee_sat`, `approve`, optional `clock` and `signal`. A separate `BROADCAST_INITIATOR_REDEEM` approval MUST commit the exact candidate, fresh assessment, signed spend and fee cap. The public approval view MUST exclude the signed record/raw witness. Before dispatch, Native MUST rebuild the current plan with the retained signature and require the exact original txid/wtxid/raw. New fee/signature candidates require a separate staging action and consent.

## Encrypted lineage

The protected private fields are `initiator_redeems`, `initiator_redeem_attempts` and `initiator_redeem_deliveries`. Ordinary journal commits MUST NOT introduce, remove or rewrite them. Each array MUST have at most 128 entries; empty present arrays, orphan attempts/deliveries, unknown fields, duplicate contexts, invalid Native records and noncanonical counters MUST fail. Existing histories MUST be revalidated before writer takeover, after authenticated decryption, during ordinary commits and before every protected append.

Each staged candidate is `{review, context, record}`. Its review MUST have exactly `kind`, `trade_id`, `agreement_id`, `local_author_pubkey`, `journal_revision`, `writer_epoch`, `origin`, `state_digest`, `nonce`, `assessment`, `reviewed_at_utc`, `expires_at_utc`. Its kind is `purity-browser-initiator-redeem-stage-v1`; context is the tagged JCS digest under `Purity/BrowserInitiatorRedeemStage/v1`.

Each attempt is `{body, context}`. Its body has the same review fields, kind `purity-browser-initiator-redeem-dispatch-v1`, plus `candidate_context`, exact signed `record` and `max_fee_sat`. Its context uses `Purity/BrowserInitiatorRedeemDispatch/v1`. Attempt revision MUST follow its candidate; ordered revisions MUST precede the current journal revision and writer epochs MUST not exceed the current epoch. Review UTC bounds MUST equal the Native plan's original bounds, and historical fee/node hints MUST bind that plan's exact target, profile, pinned node version and false authority flags.

Each delivery is `{attempt_context, observed_at_utc, result}` and MUST refer to one exact prior attempt. Accepted/rejected/unknown transport outcomes MUST NOT imply inclusion, settlement, receipt, inventory release or recovery reactivation. Historical transport errors MAY retain their original supported RPC code; they MUST NOT be converted into success.

`BrowserSwapWriter.stageInitiatorRedeem` MUST validate history, encrypt the append and compare-and-set the current journal before returning. `dispatchInitiatorRedeem` MUST durably encrypt/commit the exact attempt before the first raw preflight or broadcast. Failed attempt persistence MUST cause zero raw uploads. A failed delivery append after upload MUST leave the durable attempt unresolved. A reopened writer MUST NOT automatically resend or reuse consent.

## Isolation and recovery catalogue

Protected appends MUST preserve original state/control, public knowledge, outbox, recovery origin, isolation and inventory checkpoint. If an inventory checkpoint exists, the journal MUST authenticate the original checkpoint on every local writer gate. This permits only the independently approved original HTLC protection action; it MUST NOT permit new funding, first reveal, changed inventory, automatic dispatch or ordinary recovery activation.

The watcher's complete recovery catalogue MUST validate these histories and include every Initiator candidate on the second chain as `BROADCAST_REDEEM` with `redeem:<txid>`. Exact duplicate candidates and the original queued first-reveal candidate MAY be deduplicated only when leg/kind/action/raw agree. Conflicting witnesses, unknown financial fields or unbound financial outbox actions MUST fail before new chain queries. An Initiator history MUST NOT pass the locally-unfunded recovery predicate.

The current Native cancellation-source projection MUST reject the entire `initiator_redeem*` family until its independent semantic projection is supported. It MUST NOT silently omit it, whitelist arbitrary records, or treat transaction decoding as complete history validation. This limitation blocks obtaining a new Native cancellation source from such a snapshot; it does not invalidate an independently authenticated earlier checkpoint. Full Native source/authorization semantics and actual checkpoint/reorg recovery are separate remaining gates.

## Verification boundary

Synthetic Node/WASM and actual Chrome/IndexedDB checks MUST be identified separately from actual two-Core acceptance. The latter MUST cover both assets/party mappings, current positive second target, independent approvals/signatures, accurate encrypted attempts before upload, cold reopen, original checkpoint/ledger/quarantine preservation and confirmation/reorg outcomes. This contract alone MUST NOT close those tests, independent antirollback, the complete Phase 7 gate or mainnet approval.
