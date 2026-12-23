# Experimental Signet retained watch evidence

REQ-006 / REQ-009 / TASK-010. This instruction continues to complete the capture interface, defining local encryption for duration and
Isolation is back. It's not external antirolling, full historical source authentication or double-chain terminal rule. It doesn't change the freezewire.

The new WapwatchRecord MUST contains information_version=1 and is in the same strict
Keep the watch, the two-legged evidence head and the complete proof available in the IndexedDB service. Actual Reader and Native Validators
MUST capture complete proof when available, cannot only save summary to claim that evidence is retained. Old/Summary Reader MUST Reservations
Clarify gaps, cannot prevent the existence of a read-only abstract interface, but cannot therefore obtain final clearance. Statement version 1
Missing MUST rejected. The first call from the old undeclared version of the record MUST retains the installation certificate missing and cannot be traced to complete.

Following database version 2, funding store and AES-GCM encryption, AAD continues to bind its original wallet, two-chain anchor points and complete
slot. The evidence body contains complete public Witness, possibly the published preimage. The blogger says that the government is not allowed to leave the country.
No automatic upload of relay or official services. Add two new slots:

```
watch-evidence/<wallet_id>/<evidence_id>
watch-evidence-head/<wallet_id>/<SHA256(JCS([trade_id]))>/<first|second>
```

The precise fields of evidence at the blob are:

```
{format:"purity-signet-watch-evidence-blob-v1",evidence_id,evidence_json}
```

evidence_json MUST is the full ScriptEvidence standard string. Read, write and cool/restore review MUST
Replay with Native Offline and bind the original watch chain, script, start_head and head-on Hash. First Hash must be with
The anchor is equal, not replacing the full evidence of another branch. Declare that UTC should not be observed later than the current local UTC.
Re-playing old evidence does not require that the current tip remain the same, nor is it renewed.

Local summary D(parts) = SHA256 (UTF8 (JCS (parts)), lowercase 32 bytehex, reuse fundingSlot.
evidence_id=D(["Purity/SignetWatchEvidence/v1",JCS(normalized_evidence)])；normalized
Replace only the header.observed_at_utc with the string'0 ', all remaining fields are maintained. Same chain of double observation of facts
MUST reuses originally encrypted blob without overwrite to observe UTC/mix. New UTC is recorded in history. It can't be borrowed.
Extension of old evidence. MAY produces different blobs, does not declare optimal compression.

Evidentiary heading precision field:

```
{format:"purity-signet-watch-evidence-head-v1",wallet_id,trade_id,leg,chain,watch_id,
 initial_evidence_missing,current_state_digest,records:[Record,...]}
Record={previous_record_id,record_id,phase,evidence_id,observed_at_utc,fault}
```

watch_id =D(["Purity/SignetWatchEvidenceWatch/v1 ", JCS (watch)], binding wallets, parties ' agreed ownership,
Original script and two-chain anchors installed. / used for example, in the case of a person who is not a member of the United Nations or a member of the United Nations.
I'm not sure if you're gonna be able to get a first. First item is the exact exact exact exact exact exact exact exact exact exact number of words.
Captured/observed MUST with evidence ID, unproved records summary/source gap, non-substance records
Original Signet WatchFault. Nonfault event. Time is u64. UTC seconds are not decreasing.

Preface summary, first nul. Record_id=D(["Purity/SignetWatchEvidenceRecord/v1",
watch_id,leg,JCS(record_without_record_id)]). Full record order and front-runner MUST itemized. Maximum 256
Item, Unlimited MUST rejects new matters and does not crop history. Same case/view/fault May only retain for the first time
Events. The same evidence is in place at the time of instared/captured/observed, repeats Captured no new events. Yes.
MUST retains conversion after observation/unproved, and the old path back does not erase the middle history.

current_state_digest is empty or D(["Purity/SignetWatchEvidenceState/v1 ", JCS (watch_leg_state)]).
Every final observation/facilities submitted to MUST for inclusion in the original watch_leg_state and this summary. Captured only retains
Check history, not update the latest as a current success. If the current state has changed in other paths, it must stay.
Unproved source gap cannot be passed on to history.

Observe MUST's retain call prior to Reader's final tip check, first handing over Captured evidence with strict encryption.
The final inspection failed and MUST kept it, recording the original pause/facility and state summary of the atomic record. The scan failed to produce
It's not a complete piece of evidence that no public secrets have been revealed. Cancel, Wallet Close, Source Change or Business Failed
Current Writing. Strict matters previously completed should not be automatically deleted by subsequent failure.

In the same observation round, the wallet returns with the original release result of the same norm string. The different bytes must be independently replayed.
Written documents remain certified and incorporated as required by the original rules. Re-use only effective in this round and continue to check observation UTC.

Write MUST check the original watch, old observation, relevant local/other source of funds, all protocol lines and
vaault, use strict and CAS. Not allow the preservation of a new state in isolation and its evidence references to be lost. New evidence services
MUST calculate capacity as the total portable recovery package in the following section and keep all old records. Watch evidence is a protective record: since the 2026-12-10 audit fix (L8) it is still written beyond the portable limit, and the wallet warns when usage reaches 75 % of either limit.

### Portable storage of bulk evidence

REQ-011. Portable Signet Restore package maximum contains 4096 log records. 32 The UTF-8 specified total of bytes seeds and the regularized transaction log is the maximum 32 MiB. Strictly export and import this limit. New obligations refuse to write beyond it; protective and closing records are still written, and reads never fail because of it. `getRecoveryCapacity()` returns `rows`, `bytes`, `max_rows`, `max_bytes`, `warning` (75 % of either limit) and `exportable`. Export beyond the limit fails with an explicit error, and only the seed backup can then be exported. Keep the original envelope and encryption format, new editions can import old packages, and clients with 16 MiB caps cannot import packages above that limit. The decoded single segment and the signed individual pre-encumbered ceilings.

Appreciably capture compressed clips of references to encrypted list references. Chain certificate grouping at constant heights in fixed numbers, complete block separate groups. Same saved clips can be captured across references. Wallet submission in the same strict transaction, missing clips and history, fully counted as re-inclusion. The old inline evidence is still available.

Snippets can be saved as gzip/ Base64 of the original instruction JSON or as `b:` gzip/ Base64 of binary load. Binary block first writes 4 bytes high height, then completes the original block. Binary certificate clips start with 1 bytes, each including 80 byte block head, 4 byte large end coinbase length, 1 byte Merkle branch number, original coinbase and continuous 32 byte branch. Decoding MUST Recreates the norm according to the original budget JSON and rereads the original clip summary using the original type field.

Activity wallets are independently authorized `repackWatchEvidence`. Only new means more hours to redo the original slot and use strict services for full log comparison. Existing JSON and binary gzip clips can be replaced with less occupied Base85 text, which must be decoded in line with the original clip summary. Original list, summary chain, signature, suspension and deadline maintained. Read Base85 Snippet needs to support the version of the code.

### Recover observation before the head leg is revealed.

REQ-011. Activity Initiator can execute the originally signed leg `resumeUnfundedSwapWatch`. Requires the original double READY to remain valid for the end of the front leg, with no current scan of both legs matching the output from the original anchor point to the respective chain tip and wallet log without funds pre-checking, broadcasting, notification of each other ' s funds, cancellation or termination records. Only if currently suspended `read_failed`, evidence history is missing and no other type of failure. Independent authorization to bind candidates, current double-chain tip and suspension of facts, with maximum validity 30 seconds subject to the original deadline and observation time limit. Review the tip of the two chains after approval and submit them strictly with full log CAS.

The same leg that was disclosed for pre-screening is visible to call `resumePreflightedSwapWatch`. All original prechecks must be saved at the same validated root point `allowed` result, and no broadcast attempt. Authorize binding of the endpoint and original pre-check records. Restore the chain and observation evidence that has been validated by the current cycle, requiring full consistency between the bytes of evidence rereading from encrypted logs and the current cycle, and review the tippings before approval and submission. Prior to and after approval, the parent point was required not to report the candidate and check that all sources below the proven chain still reported unexpended entry of all original signatures. Two queries only provide the then-chain service tips. The original candidate may still be receiving signed service broadcasts. This operation follows the original double-chain scanning, time limits and submission door prohibitions, with subsequent disclosure or broadcast still subject to the original independent verification and approval.

Add a `resumed` to each leg that is released, and the evidence ID must be equal to the previous `observed` and preserve the previous `fault` and all history. Revert to the condition and evidence of both affected legs. This operation only updates the observation status and gives funds and dispatch permissions to `false`. The original contract time frame is maintained. Read earlier than this feature `resumed` will reject the evidence header.

### Reconnaissance after the airing of the front leg.

Activity Initiator can call `resumeBroadcastedSwapWatch` to require a certified Eectrum broadcast and its reply, which is still unfunded, and the original contract and both parties READY remain valid. The double leg review must be successful, and the history pause only allows for failure. Original leg to be confirmed by the same service report txid and wtxid, or check for unexpended signature bound confirmation output through current observation. Maintain suspensions when expenditure, witness inconsistency, reorganization, broadcast results are unknown or original funding is not available.

Independent approval of the original radio attempt and the tip of the two chains. Reread the availability of original funds output before and after approval, and check the original transaction witness identifier for identification path. Review the tip of the two chains before submission and maintain the original signature, broadcast, confirmation and history of malfunction with the same strict record of business `resumed`. Then you can sign and send the original funds notification by independent operation within the original period.

Export, Cold Read and Restore All Saved Snippets. Reconstruct the original code JSON when reading decompression by range limit, verify the type domain and content summary, and execute the original chain path, full witness and original evidence ID verification. Missing or error clips reject evidence read. No funding permissions for the clip and its index.
The global capacity and external rollback of the old non-item remains subject to independent review, and this item cannot be used to claim that all of the cases are covered.

Full recovery package MUST contains all decrypted objects of new slot, encrypted as a whole. Import Re-target local key
Cover, maintain all original events/evidence, complete_only isolation is not lifted. The feed backup itself does not contain these histories.
MUST NOT equivalent complete recovery package. No one download or a single cold reading should replace all backup restoration obligations.

getSwapWatchEvidence (trade_id) MUST allows offline review of the mobile wallet and the copy of the isolation restoration, to be complete
Abstract chain, full reference to blueb and Native certificates, and back-to-back check of original watch/observation/evidence line sources. Back to your legs.
View-only: head metadata, format is capability-signet-watch-evidence-view-v1, except for the current_state_digest
Captures: [{evidence_id, inspection} and current_state_meschas. MUST NOT returns the raw certificate/block/
preimage. Current_state_masches compares only current local summaries, without proof that no external roll-back or history is missing.
source_authenticated, headory_complete_proved and funds/broadcasts/secret exposure/restoration/
Release/receipts Six Permissions MUST AllFalse. The complete double-chain risk/separation, end of the strict and Phaase8–9 still to be done, and the rest of the world is not going to be able to get rid of it.
External independent audit not scheduled, mainnet disabled.
