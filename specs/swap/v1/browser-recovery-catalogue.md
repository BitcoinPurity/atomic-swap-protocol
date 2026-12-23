# Authenticated local browser recovery candidate catalogue

This regtest-only local interface supplies the complete supported historical candidate list to [candidate observations](browser-recovery-candidates.md). It is a prerequisite for [complete recovery authorization](recovery-authorization.md), not that authorization. Mainnet MUST remain disabled.

## Historical validation and lifetime

`BrowserSwapWatcher.getRecoveryCandidateCatalogue(signal?)` MUST be a single-use operation under a live journal writer. It MUST validate the signed agreement, local identity and role, both approved chain profiles, immutable funding/ordinary refund/first-redeem records and their attempts, installed script watches and birthdays, and the persisted local/peer READY bindings. Dedicated fee, emergency-refund and participant-redeem histories MUST undergo their existing full historical schema, digest, lineage and native transaction/signature validation. Orphan attempts or deliveries MUST fail. A READY boolean alone is insufficient evidence.

Private or runtime money-history fields outside supported exact schemas MUST fail rather than silently omit a candidate. A retained money outbox action MUST match a validated record, action ID, kind and exact `{type,txid,raw_hex}` payload. Outbox contents MUST NOT select or establish the completeness of the catalogue. Historical attempts/observations/deliveries MUST remain intact; the catalogue MUST NOT modify them or ACK an action.

The operation MUST capture the current journal revision, writer epoch and full snapshot, and MUST reject a changed revision, epoch, snapshot or revoked/aborted writer before returning. Positive revision/epoch values MUST not exceed 1048575. At every asynchronous boundary the writer MUST still be live, UTC MUST not move backwards or exceed the initial UTC by 30 seconds, and elapsed monotonic time MUST be less than 30 seconds. These boundary checks do not guarantee cancellation of a non-returning local writer read. The native control object MUST be freed on success or failure.

## Complete deterministic projection

The local candidate shape is exactly `{action_id,kind,txid,raw_hex}`, using the kinds and prefixes in the candidate-observation specification. The own funding leg is first for Initiator and second for Participant. Candidates MUST be projected from all retained records in this fixed group order, preserving insertion order within each history:

1. Frozen original funding on the own leg: BROADCAST_FUNDING.
2. Queued ordinary refund on the own leg: BROADCAST_REFUND.
3. Every emergency-refund generation on the own leg: BROADCAST_REFUND.
4. Queued Initiator first redeem on the second leg: BROADCAST_REDEEM.
5. Every Participant redeem generation on the first leg: BROADCAST_SECOND_REDEEM.
6. Every funding-fee generation on the own leg: BROADCAST_CPFP or BROADCAST_CANCEL.

Projection MUST deduplicate a repeated txid only when its leg, kind, action ID and complete signed bytes are identical. The same txid with different witness bytes, kind or leg MUST fail, even when both witnesses are otherwise valid. Such ambiguity requires a later contract-aware recovery design; this interface MUST NOT silently choose a witness. Cancellation, expiry or failed delivery MUST NOT remove the original funding or older fee candidates. At most 1024 unique candidates across both legs and 1 MiB encoded catalogue bytes are permitted; each raw hex string MUST be canonical lowercase, nonempty, even-length and at most 800000 characters.

## Output and privacy boundary

The deeply immutable result MUST use format `purity-browser-recovery-catalogue-v1` and contain trade_id, agreement_id, local_author_pubkey, role, journal_revision, writer_epoch, state_digest, first, second and four false flags: funds_authorized, broadcast_authorized, secret_exposure_authorized and recovery_reactivated. Each leg MUST contain its exact chain_profile, HTLC script_pubkey, positive birthday start_height and ordered candidates. Installed watches MUST supply their validated persisted birthdays. An otherwise valid journal with no installed watch MAY use the v1 initial start height of 1; that projection MUST NOT claim a watch installed or discharge a READY observation obligation. `state_digest` MUST be lowercase hex of `TaggedHash("Purity/LocalRecoveryState/v1", JCS(snapshot))`; the full snapshot, including private history, is committed. Temporary encoded plaintext buffers MUST be zeroized; this does not guarantee erasure of JavaScript strings or caller-owned objects.

Raw candidates MAY contain an unrevealed secret. The entire catalogue MUST remain local and MUST NOT be uploaded, logged, attached to public evidence or used as a remote chain query. Producing it MUST perform no chain requests, signing, journal commit, broadcasting or inventory release. An empty leg or candidate list MUST NOT establish that a trade never funded or that its assets can be released. Reopened/imported journals MUST remain recovery-only.

Full recovery still MUST perform fresh dual-chain contract/spend/candidate observations, preserve paused/terminated/exposed state, prove ownership, obtain independent current approval and atomically record a protected recovery authorization. Later money actions retain their own risk/fee/time/writer gates. This catalogue MUST NOT bypass any of those requirements.
