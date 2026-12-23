# Protected control restored for original funded transactions v1

Status: TASK-012 Local acceptance pass (2026-10-27). Records, running time, filing 4 state, UI, current actual Core and complete father R11/final independent review has been passed. REQ-006 / REQ-009 / TASK-012. Local only regtest, mainnet disabled. This interface is reused as already SDK `BrowserWriter.authorizeRecovery`. Do not change the rules of fire, cold-open quarantine or general finance movement.

## Scope and access

`BrowserLocalWallet.authorizeSwapRecovery(session_id, configs, options)` MUST Only for previously funded sessions of the original machine 's ordinary wallet. It MUST certifies the current wallet, session, binding, original swap-origin, two-chain profile, original private person FUNDING_NOTICE and the same separated journal. Caller MUST NOT provides replacement snapshot, pager note, key, proof, history record or current evidence. Archive/install Wallet continues to use the original dedicated entrance.

MUST Holds the original journal Writer before normal `runSwapWatch` starts, confirms the current `recovery_only=true`, original funded tag and unsuspensed original watch. MUST NOT Clear suspended watch, ABORT, reorganized, unacknowledged expense or unknown source. The suspension caused by the start of quarantine observation cannot be revoked through this entrance. If conditions of continuation cannot be met, the original isolation protection refund/exchange route must remain in place.

Options include independent `approve_signature`, `approve_recovery`, `approve_commit`, optional signature/ UTC clock. Configure, echo, verifier, signaturel and clock MUST captured before first await. The whole operation MUST bound by the same non-renewal UTC non-retrogressive/uniorized 30 second window, covering current sources for reading, SDK four joint observations, approval, Native certification, encryption and strictness CAS.

SDK Normal restoration approval is unclear, watch pause, no. [watch-risk resumption](../swap/v1/browser-watch-resume-checkpoint.md). This shall not be used to circumvent the moratorium that requires separate current risk approval.]. Refunds are not required to relax normal time limits for submission.

## I'm proving myself and three approvals.

MUST First pass the established, Native. `prepare_wallet_recovery_ownership` Reconstruct the original wallet derivatives and the two-legged branch public key, check it out. SDK Full Generated `browser-recovery-authorization-v1` ♪ And body and tagged const. No blind signature of summaries. Native calls should not carry secret images, public call requests may not contain seed/ private key/ unlock key/raw transactions.

`SIGN_SWAP_RECOVERY_OWNERSHIP` MUST Individual approval of precision wallet/session/binding, full public body, original identity and dual-legged public key, context and duration. Next MUST start saving indents, then call the original Native three-signature certificate, and then save signed. SDK The complete three signatures still have to be certified.

SDK `APPROVE_RECOVERY` MUST Independent approval of the current two-chain complete review. `COMMIT_SWAP_RECOVERY` MUST Independent approval accurate and anticipated. After approval MUST Yes. SDK CAS Former stract saving commit-intent. SDK Maintenance of all original requirements for four joint reviews, original outbox/discussion/financing/refund/confirmation/origin retention, Native historical verification and strict CAS.

SDK Successfully MUST check accuracy record added, review is body.review. journal_revision + 1, old journal own unchanged. Then start saving listed. Keep the same journal handle for subsequent visible startup observation. Restore result MUST Keep the funds/signing/groupcast/security/inventory release/receipt/new paths as false. Every actual move is still off the independent door.

## Wallet Enduring Record

New record format `purity-local-wallet-control-recovery-v1`, route `control-recovery/<wallet>/<session>/<nonce>`. Use original wallet session seal and stract CAS. AAD route MUST contains original track ID and this nce. Do not disguise the machine wallet as archive record.

Fields correspond to: format, wallet_id,  session_id,  binding_id, nonce, context, status,  body_json,  created_at_utc,  signed_at_utc,  proof_json,  record_json,  sdk_revision,  completed_at_utc. Mark with noce/content set to lowercase 32 bytes hex. Count with UTC to regulate u64 Decimal Strings. JSON String is canonical JSON.

| status | It has to be there. | It must be nul. |
| --- | --- | --- |
| intent | Old body/content with created_at | signed_at, proof, record, SDK revision, completed_at |
| signed | above fields, signed_at and three signatures proof | record, SDK revision, completed_at |
| commit-intent | above fields, precision `{body,context,key_proof}` | SDK revision, completed_at |
| committed | The above fields, verified SDK review and completed_at | None |

body's nonce matches the context with MUST log. New_trades_allowed MUST is false. Create and sign the original body within a non-empty window of 30 seconds, with the signature not earlier than inent. Submit record MUST with the exact reference to the same body/content/proof, SDK review MUST as original review review + 1. The completion should not be earlier than the signature. Subsequent independent historical checks may record submissions that have occurred after the original approval deadline, but may not be resigned/re alt. SDK.

The records structure certifier only checks the local structures and connections described above. It's not a password authentication, current double-chain certification or restoration of authorization. MUST Use original Native and SDK authentication of body/proof/record with his source.

## Failed, History and UI

Inent or commit-intent Unknown result MUST retains and prevents automatic re-signing/re-alignment of the same session. SDK Wallet is not a cross-cub atomic matter. History only has to distinguish between inent, signed, commit-intent, defined and SDK exact records found, not supported by unfinished proof never submitted. The outstanding items require independent follow-up checks and cannot be replaced. The original security refund entrance is always available.

UI MUST Separation of "separate open" "independent restoration of original trading controls". All three ratifications must be renewed with specific publicity. Edit settings, locking, closing, session change and timeout MUST Unapprove in transit and retain final protracted status. History reading, re-opening cold or unlocking cannot automatically restore control.

TASK-012 Records, running time, UI failed actual Core and complete father acceptance are not allowed to declare this path completed before passing.


## Lock, remove enforcement constraints for checking with read-only

Restore Commit MUST First fetching original SDK Writer, then enter wallet id lock. No wallet lock to hold for another owner SDK Writer. History read-and-complete check MUST Release wallet locks during SDK lock reading, recheck wallet/session/origin before wallet CAS and all control records, read and then check SDK checkpoint. Two DB not cross-courical atoms. The final records are kept until the failure and no submission is reported as not occurring.

`BrowserSwapJournal.getRecoveryCheckpoint({signal?})` Keep old arguments-free calls compatible, queue with cancellation after summary MUST Rejected, no increment epoch. `withWriter(run, sourceGuard?)`sourceGuard MAY contains signature. This must be done in queues, walk-up source refreshing, help Writer verification and CAS sync check. Canceled queue owner cannot enter or add epoch after the event.

`getSwapRecoveryHistory(session_id,{signal?})` MUST returns only the 4-state summary, accuracy SDK certificate certified by Native original body/ third key certificate if you find and read only checkpoint. Do not export original proof, feed, private key or raw. Wallet closes and calls signal must cancel pending reading. `reconcileSwapRecovery(session_id,nonce,{approve,signal?,clock?})` Only when the exact SDK record exists, independent RECONCILE_SWAP_RECOVERY completes the record with approval without incremental SDK epoch, does not reprove/sign/submit or restore owner. Reconcile completed duplicate check not approved or written.

Three API MUST reject unknown options fields before fetching wallets or SDK locks, cannot accept caller snapshot/proof to replace current review. New incent's route nonce MUST create-only. No old state, including unencrypted SDK signed records should be overridden by the same nonce. In case of anomalies, the original SDK that may have been submitted is maintained with the final state of the wallet but the operation journal own MUST is closed. History check does not automatically reopen or activate it.

## Control recovery record in complete backup

Full backup MUST Keep `control-recovery` original text. Full-record read-only review MUST Identification of four long-routings, re-use declassification of the original wallet, 4-state structure, Native body/context and three key certification to verify that no ordinary wallet or SDK database is opened, access to running locks, call networks or signatures.

SDK Archive records, when available, commit-intent / listed MUST Contrast SDK authenticated attachment context, complete canonical summary and precise follow-up review. Declared missing or contradictory SDK quote MUST rejected. SDK When a prominent missing record is recorded, only the unknown and unresolved obligation may be cited in the report and no claim of non-submission based on this information may be made. Commit-intent Accurate SDK references exist, only indicating the need for independent supplements and not to write back or restore permissions during review.

Summary MUST does not contain original body, program, private key or secret. Unknown/orphan record kept. The original summary structure of the old archive MUST is compatible when no record of this type exists.
