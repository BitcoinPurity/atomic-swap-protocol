# Browser recovery transaction candidates

This local regtest observation is an input to [complete recovery authorization](recovery-authorization.md). It MUST NOT reactivate a journal, sign, broadcast, expose a locally held secret, release inventory or assert global finality. Full authorization MUST derive every candidate from validated immutable historical records; accepting a caller-supplied list does not prove that list complete or authorize its contents.

## Local request and commitment

`BrowserRecoveryCandidateScan` MUST consume a strict local JSON request `{start_height,candidates}` with at most 1 MiB encoded bytes and 1024 candidates. Duplicate/unknown fields and numeric tokens MUST fail. `start_height` MUST be a canonical positive u64 decimal string not greater than the owned verified tip height. Each candidate MUST contain exactly `{action_id,kind,txid,raw_hex}`. The supported kinds and action prefixes are:

| kind | action_id prefix |
| --- | --- |
| BROADCAST_FUNDING | funding |
| BROADCAST_REDEEM | redeem |
| BROADCAST_SECOND_REDEEM | second-redeem |
| BROADCAST_CANCEL | cancel |
| BROADCAST_CPFP | cpfp |
| BROADCAST_REFUND | refund |

`action_id` MUST equal `prefix + ":" + txid`; txid MUST equal the recomputed displayed lowercase transaction ID. Duplicate txids, including across kinds, MUST fail. Candidate order MUST be preserved. Raw transaction hex MUST be lowercase, canonical and at most 800,000 characters, with nonempty inputs/outputs, unique non-null input outpoints and output total within the approved v1 profile bound. Coinbase candidates MUST fail. Transaction structure validation is not signature, HTLC template or consensus validation.

`candidate_digest` MUST equal lowercase hex of `TaggedHash("Purity/LocalRecoveryCandidate/v1", JCS({type:kind,txid,raw_hex}))`. This is the same payload commitment used by the native recovery review. Candidate bytes MAY contain a still-private secret: they MUST remain local and MUST NOT appear in chain-access requests, returned candidate summaries or public logs. The scanner MUST zeroize its retained candidate raw strings when freed; this does not promise erasure of caller-owned JavaScript strings or all temporary browser memory.

## Confirmed range and pool observations

Online candidates MUST bind a fresh Electrum snapshot. Derive one output script from each canonical local candidate, then read `electrum_script_transaction` with that script, txid and expected tip. The native scanner MUST compare the exact bytes and validate the reported classification and confirmation position.

`observe_mempool(txid,wtxid,raw_hex)` MUST recompute both identities and reject canonicality errors, duplicate supplied txids, conflicting confirmed or pending candidate classifications and mismatched candidate bytes.

`finish(now_utc)` MUST require every indexed candidate to have an observation and the snapshot to remain fresh. Its immutable `purity-browser-recovery-candidates-v1` summary binds profile, tip, scan start height and UTC window, supplied pool transaction count and ordered candidate outcomes. Pool completeness remains `caller_must_verify`. UTXO status and funds, broadcast, disclosure and recovery authority remain unknown or false as applicable.

- `{state:"confirmed",block_hash,height,confirmations}` for exact bytes in the validated range.
- `{state:"local_mempool_hint"}` for exact bytes in supplied local pool transactions.
- `{state:"not_observed"}` otherwise.

`not_observed` MUST NOT mean never funded, abandoned, globally absent, unable to confirm, or safe to release inputs/inventory. Standalone `finish` does not prove a complete pool, stable service observation or that all historical candidates were supplied. Confirmed witness differences remain an explicit failed observation requiring separate contract-aware recovery review; this structural scanner MUST NOT normalize them or silently substitute transactions.

## Combined browser reader

`BrowserChainBackend.getRecoveryCandidateObservation(snapshot,script_pubkey,start_height,candidates,signal?)` MUST validate the local candidate request before its first network query. Candidate lookups, confirmed script history, script mempool observations and final tip recheck MUST share one read deadline and streamed byte quota. The native scanner MUST be released on failure, cancellation and success.

The deeply immutable result MUST use format `purity-browser-recovery-candidate-observation-v1`, contain `script` (the complete combined observation) and `candidate_scan`, and set funds_authorized, broadcast_authorized, secret_exposure_authorized and recovery_reactivated to false. It MUST NOT send candidate IDs/bytes as selected remote queries or accept a transaction state from unverified RPC numeric metadata.

The [authenticated local catalogue](browser-recovery-catalogue.md) derives all supported historical candidates without caller selection. Full recovery still MUST establish agreement/role, both chains and READY progress, exact known funding and valid HTLC spend branches, every candidate lineage and journal/writer revision, ownership proof and independent observations around local approval. Neither this reader nor its supplied kinds establish those facts. Each later funds action MUST retain its dedicated current fee/clock/risk/writer gates.
