# Signet wallet cancellation observation v1

Status: experimental local-wallet API; REQ-006 / REQ-009 / TASK-010. This is not a settlement-finality certificate.

## Boundary and APIs

`reconcileSwapFundingCancel(trade_id, reader, signal?)` MUST require an active wallet and an authenticated completed local cancellation candidate. `reviewRecoveredFundingCancel(...)` MUST require a read-only imported recovery wallet. `getSwapFundingCancelObservation(trade_id)` MUST authenticate the local original watch, signed funding, cancellation request and signatures before returning retained metadata. None of these APIs MAY sign, send raw transactions, resume cooperation, release inventory or authorize a receipt.

The Reader MUST bind the fixed Signet chain/activation and original local watch anchor to one current verified header path. Both the original HTLC script and the cancellation return script MUST be scanned on that same snapshot from the original watch height. The caller MUST NOT treat an empty scan as proof that the transaction cannot later confirm.

## Confirmations

Only the known original funding outpoint 0 and signed cancellation outpoint 0 are tracked in v1. The transaction identity, exact output value/script, creation block, height and inclusive confirmation count MUST agree with the scan and current verified branch. Each reported match MUST also be read using `getVerifiedTransaction` from the verified full block. Native canonical decoding MUST bind its txid and wtxid. When the witness identity matches the retained signed candidate, full transaction bytes MUST equal the retained original; this also commits every original conflict input and the cancellation return output. Different witnesses MUST be retained as conflicts, never adopted as a new candidate.

The runtime MUST reject simultaneous original funding and cancellation confirmations on one snapshot: those known transactions spend the same original inputs. A failed observation MUST NOT overwrite the previous journal entry.

Each distinct `(kind,wtxid,height,block_hash)` confirmation MUST be retained with its first observation time and observed tip. A later different branch or shorter tip MUST monotonically mark that anchor displaced, including after reappearance. Neither a missing current match nor a reorg MAY erase a retained confirmation. The maximum is 256 anchors; overflow MUST reject, not trim. `chainwork_delta` reports verified inclusive work, not a value-based risk threshold or chain finality.

## Mempool hints

Every configured verified source (1–16 distinct HTTPS or user-controlled loopback HTTP endpoints) MUST be queried independently for cancellation and original funding; ordering is cancellation endpoints followed by funding endpoints. Each hint MUST bind source kind, endpoint, txid, current tip, positive canonical sequence and false authorization flags. Known wtxid yields `match`, different wtxid `mismatch`, null wtxid `not_reported`; a failed query yields `unavailable`. Neither null nor failure proves absence. The first mismatch MUST remain retained across later missing/failed hints. This v1 record stores current hints and the first mismatch; it does not preserve every historical positive mempool sample.

## Persistence and recovery

Records MUST be AEAD encrypted with slot AAD and written using a strict transaction, checking the current vault, all authenticated source rows and previous target row. The transaction MUST count the replacement observation against the existing 32 MiB / 4096-row recovery budget and MUST NOT trim old history. Since the 2026-12-10 audit fix (L8) a protective observation is still written beyond that budget; the wallet then reports the backup as not exportable. The tip MUST be rechecked immediately before commit; cancellation/closure/source changes MUST fail without replacing the old observation. Concurrent observations MUST serialize and increment the canonical u64 revision. UTC observation time MUST not move backwards relative to the candidate or prior observation; chain MTP is stored separately and grants no refund eligibility.

Active records use `cancel-observation/<wallet_id>/<trade_hash>`. Imported recovery writes MUST use `recovery-cancel-observation/...`; the imported original MUST remain unchanged. The isolated record MUST bind `baseline_digest = fundingSlot(["Purity/SignetCancelObservation/v1", canonicalJson(imported_original)])`, or null if no imported observation existed. Every later isolated read MUST recheck that baseline. Histories carry forward the imported anchors and first mismatch. Cold reads are authenticated local metadata, not fresh chain observations or portable independent chain proofs.

Returned records MUST omit transaction/signature bytes, keep `source_authenticated`, `history_completeness_proved` and all six action flags false, and retain the cooperation pause, original funding/refund watches and reservation. Any retained confirmation anchor or first mempool mismatch MUST prevent ordinary new cancellation dispatch before approval; the full dispatch journal CAS MUST also detect concurrent observation changes. An ordinary clean observation does not permit replay of unknown/accepted attempts.

## Remaining scope

Explicit unknown-attempt continuation, fee-successor candidates, all-candidate finality/risk monitoring, full funded recovery and UI remain separate work. No inventory release is inferred from cancellation confirmation. The browser test Reader is a model; real signed transactions in that model do not establish public-chain inclusion or funded acceptance. Public Signet funds acceptance remains deferred and mainnet disabled.
