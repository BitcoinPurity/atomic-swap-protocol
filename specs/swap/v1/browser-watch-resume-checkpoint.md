# Experimental protected browser watch resumption

This regtest-only local controller consumes [fresh watch approval](browser-watch-resume-approval.md) and [Native historical validation](browser-watch-authorization-native.md). Mainnet MUST remain disabled. It restores observation of the existing trade, not permission to initiate trades, sign, reveal, broadcast, ACK, settle or release inventory. It is not a wire message.

## Protected writer operation

`BrowserWriter.authorizeWatchResume(options)` MUST run under the actual exclusive writer with the original journal revision, epoch, full snapshot and first recovery_origin. It MUST require the dedicated Native watch validator and `BrowserSwapState.recover_watch_authorized`; ordinary recovery validation/restore MUST reject watch authorization records. The operation MUST NOT accept caller-supplied snapshots, records, digests or current proofs.

One nonrenewing thirty-second UTC/monotonic session MUST cover the initial full assessment, fresh three-key proof, independent approval, repeated assessments, encryption and final CAS. The approval session MUST capture backends, clock, policy and callbacks. Cancellation, expiry, lost writer ownership or changed source MUST fail. Refusal returns null without a write. Approval evidence alone MUST NOT mutate the journal.

Before persistence the controller MUST append the exact new record to recovery_authorizations, validate the complete mixed ordinary/watch history and preserve the original recovery_origin. Histories MUST remain bounded at 128 records, strictly ordered by review revision and nondecreasing epoch, with unique contexts/nonces and monotonic state flags. Unknown kinds MUST fail. Existing unfunded-origin lineage MUST accept an authentic Native-validated unfunded watch record as well as an ordinary unfunded recovery record; this does not bypass subsequent funding checks.

## Current projection and immutable history

The exact pre-resumption watch and pause causes MUST remain in the new signed record. Existing pause causes, funding confirmation histories, exposure/termination/ABORT evidence, transaction bytes, outbox actions and ACKs MUST be preserved. Terminal/unknown causes prohibited by the approval protocol MUST still reject continuation.

The current watch projection MUST increment its u64 round, set paused=false and use the risk assessment's current checked UTC, authenticated birthday references, complete discovery, outputs and spends. Current error/reorg flags MUST be cleared only by this protected operation. Older orphan observations MUST remain in the authorization history rather than be merged into the new current view. For funded scope the current funding observation MUST bind the exact frozen txid/wtxid, contract outpoint and current authenticated creation block/height. A newly observed confirmation block MUST append its immutable bounded confirmation record. The sticky funding_confirmation_lost flag MUST NOT be cleared.

runtime.watch_resume_context MUST reference the latest Native-validated watch authorization. Current watch round MUST be strictly later than its preserved source round, and original pause causes MUST remain a prefix. A new funding creation-block change or loss MUST set funding_confirmation_risk_round to the observing round. A resumed approval MAY cover earlier historical confirmation loss only when current exact funding still matches its approved proof and no newer risk round exists. A later loss MUST invalidate that approval even if the identical funding block subsequently returns. A failed read or reorg MUST pause independently; successful reads MUST NOT automatically clear any pause.

Ordinary commit MUST NOT add/delete/change watch_resume_context, clear a true funding_confirmation_lost, erase/reduce an existing funding risk round, decrease watch round, rewrite authorization history or clear a paused watch. Risk rounds MUST be canonical u64 and not exceed the saved watch round. A current risk reference is not funds authority: every later action retains its own current chain, fees, timing, proof and explicit approval gates.

## Atomicity and recovery

The dedicated Native restore MUST authenticate the new watch record and existing control checkpoint, preserve agreed monotonic flags and clear only control recovery isolation. Historical validation cannot authenticate current chains or writer provenance on its own. Funded restoration MAY project already validated signed ordinary/emergency refunds through the existing managed-refund rules; it MUST NOT re-sign or dispatch them.

The candidate snapshot MUST be encrypted and decrypted/validated before the fourth complete current watch/risk assessment. That assessment MUST reread both chains, complete pools, contracts/candidates, confirmations/work and fees and recheck exact source revision/snapshot. The subsequent strict IndexedDB compare-and-set MUST synchronously check writer/cancellation/expiry and the original sealed record. Only a completed CAS MAY replace the in-memory current snapshot, which MUST use the same canonical object ordering as persisted data. Encryption/decryption/revalidation/write failure MUST leave the original checkpoint intact. Session timers/listeners MUST be closed on all terminal paths.

Success returns immutable `{format:"purity-browser-watch-resume-result-v1",context,revision,watch_reactivated:true,new_trades_allowed:false,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false}`. A new owner, cold open or imported backup MUST still enter recovery isolation and observation only; the historical signed record MUST NOT automatically reactivate it. No funding, raw upload, secret exposure, inventory or receipt permission follows from this result.

Actual full browser settlement after watch resumption, complete control transport/ACK, terminal inventory/receipts, normal TLS and disappearance of official services remain separate Phase 7 acceptance requirements. Passing this protected checkpoint's tests MUST NOT close the entire phase.
