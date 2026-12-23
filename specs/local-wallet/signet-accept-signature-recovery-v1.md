# Independent admission of wallets for the original ACCEPT signature v1

REQ-006 / REQ-009 / TASK-010. Fixed DoubleSignet, local recovery of API. Wire protocol/old v1 records verification/original approval window maintained. Mainnet is disabled, and the public funds acceptance is delayed.

## API and Mandate

`BrowserSignetWallet.recoverMakerAcceptSignature(session_nonce, event_json, approve, signal?)` MUST only takes the original of its long-standing prepared ACCEPT as a precise sign and returns to the new restored view. Explicit refusal to return Null. MUST NOT calls signers, read chains, sends messages, automatically bind TAKE/installs awatch, releases inventory or activates the recovery wallet. Event_json MUST is an accurate Canonical signed string, length 524288. MUST by [Native history adoption](native-signet-accept-recovery-v1.md) Verify, not to remove repetition keys/spaces before checking originals.

MUTS uses the same wallet program to operate locks. The parent, ORDER, was fully prepared, must be certified in line with the nonce/sequence, the original before account and the current pending status. Other decisions, completion of regular V1 records, non-conformity with original branch or preview of MUST rejected. Retry the adopted exact same original to return to the original view without reapproval, generation of nance or writing. Another original MUST refused. No automatic release of unknown intent on TTL.

Approval of the precise commitment of request= `RECOVER_SIGNET_ACCEPT_SIGNATURE`,  wallet_id  /  order_nonce  /  session_nonce I'm not a fan of the whole thing. original_record_json, Native preview candidate_json, operation_nonce,  source_digest,  capacity_mode,  recovery_only,  signature_time = `not_proved`,  prior_propagation_possible =true,  adoption_clock = `approved_at_utc`, new approval_deadline_utc and six false privileges. Approval to only approve/receiving local originals, not funds or transfers.

Operation from call start (with a single lock) MUST bound by 30 seconds UTC and unmodified budget. MUST does not keep decryptseed while awaiting approval. Could not resume operation without ignoring cancelled late callback. Rejection, anomaly, cancellation, wallet closure, UTC retreat or change of original MUTS retention of unknown intent.

## Storage & Time

The new encryption value for original `signet-accept/{wallet_id}/{session_nonce}` slot is `purity-signet-wallet-accept-signature-recovery-v1` with the exact field:

- wallet_id, order_nonce, session_nonce；
- original_record_json: Full caanical original v1 prepared records, original preview, before, original approval/duration and completed field.
- candidate_json: caanonycal Native final results.
- operation_nonce, source_digest, capacity_mode (reserved or legacy_unreserved).
- created_at_utc, approved_at_utc, completed_at_utc, approval_deadline_utc: only this time of adoption.
- recovery_only_at_adoption（boolean）；signature_time=`not_proved`, prior_propagation_possible=true；
- source_authenticated, history_completes_proved and funds_authorized, broadcast_authorized, secret_exposure_authorized, recovery_reactivated, inventory_release_authorized, receipt_authorized, all false.

Native preview uses this creation of UTC, and eventually the MUST is only actually approved for reconstruction as UTC. Its original event, preview/before and the original agreement cannot be changed. History in cdidatecontext.now_utc remains the moment of validation of the original event. MUST satisfied this stage of the pre-existing ≤completed <newline ≤contracted+30 and did not consider any value as the original signature time.

When you're in the middle of a new era, source_digitt is `SHA256(UTF8(JCS(["Purity/SignetAcceptSignatureRecoverySource/v1",wallet_id,JCS(vault),JCS(journal)])))`. Journal is all below in the same atom snapshot, sorted by slot `[slot,true|[iv_hex,ciphertext_hex]]`. It's a local secret commitment, not an external antiroll or complete chain.

## Atomic Completion and Capacity

MUST re-certification original/Native candidate and full source after approval. Recovery value, original afterbook and available capacity consumption. MUST completed the same strict service. Service MUST checkvault, full protocol reading collection and all Wallet journal (including input tags, non-agreement lines and new/deleted rows) and execute 4096 line/16 MiB budget. Failure to MUST without part of the finish.

When `intent-capacity` exists, MUST strictly checks the Wallet/nonce, claim_slot, prepared string summaries, reserved status and intended bytes. Change business to packaged and clear the resterve. All changes to line actual secret text sections and MUST do not grow, and cannot consume any other written space. Read MUST to continue authenticating the same packaged resource and summary after recovery.

The MAY display was adopted when the old v1 original was resourceless, but MUST confirmed that the slot still did not exist and refused to exceed the limit in the full budget. Can not trim history or forge reservation. The integrity of historical sources cannot be introduced by the "no resource line" and source/completness still falls. If the mode recovers, then MUTST rejects the hybrid source if it appears with the nonce resource.

## View, Record and Restore Copy

Open viewformat=`purity-signet-maker-accept-recovered-v1`, status=signed. Retain the original field and the original approval period to complete the signature information with the Native Original/after/historical subject, complete with the current adoption. Add new signature_recovery submary format=`purity-signet-accept-signature-recovery-summary-v1`, retain the adoption operation/source/ capacity/time/uncertainty and false privileges and include original_prepared_recode_json. Old v1 Normal View and its Completion - Before - Original Duration Validation MUST Maintain word for word.

MUST MbBL: Replay this view as the original before/after chain: original appointment was rebuilt, remaining is not reduced by adoption, completed_accepts are only known numbers of ACCEPTs, not transactional chains. Old appointments, accepted transactions, observation and suspension cannot be deleted. When still valid, new watch, private dispatch or another part of the transaction is separated from the current deadline/risk door. Expiry cannot be revived. Other prepared not obtained remains unknown.

Active wallet and read-only recovery copy May visible retention of this local evidence. Read-only copies only recreate the original agreed appointment booking, MUST NOT new signing ACCEPT, create a new transaction appointment, send, bind TAKE or install a watch. All right, now, let's go. Cold, fully encrypted export, empty environment re-import MUST originals, capacity status and complete summary acceptance, not automatically activated.

This increase does not include restoration of interfaces, other prepared recovery, fully funded restoration or open receipt and inspection of funds. Additional recovery records must be included in the full-record/interversion and A10–A12 acceptance, Phase8 – 9 and independent audit doors kept closed.

## Static File Interface

[Original ACCEPT signature retrieve interface](signet-accept-recovery-ui-v1.md) Access independent local save approval, precision UTF-8 file and File identity/cancellation. General SDK, current funding door restrictions and read-only limits maintained. Do not close other prepared or complete funds recovery.
