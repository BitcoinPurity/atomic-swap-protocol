# Native Original ACCEPT Signature Accept v1

REQ-006 / REQ-009 / TASK-010. Fixed local recovery base for Bitcoin Core/Bitcoin Purity Signet without changing the wirre message, JCS / BIP340 or existing normal book path. Mainnet is disabled. Extension of the receipt and inspection of funds.

## API and the security border

`recover_signet_accept_signature(seed, order_nonce, trade_nonce, ledger_json, take_json, draft_json, original_prepared_json, event_json, adopted_at_utc)` MUST only verifies and constructs candidates, not signing, publishing, reading chains, writing wallets or releasing appointments. Seed MUST protected by the existing Native Zeroizing Life Cycle, MUST NOT returns private key or secret.

MUTS re-runs the original ACEPT signature `created_at` as historical validation time using the original feed/father status/separate branch, the former before account book, TAKE and draft `prepare_signet_accept`. And the result is that MUST was a strictly deconstructed original prepared. The original event, MUST, was signed by the exact Canonical, with original wirre analysis/signature/price amount/role/fund parameters and full review of home-grown ownership. Changenonce, original preview, identity or transaction branch, repeat key/overload field, non-canonical signed bytes MUST rejected. No external JSON should be standardized to eliminate any ambiguity.

`adopted_at_utc` MUST is the norm for u64 UTC seconds and may not be earlier than the actual record time of original signaturecreated_at or account book. Native is a pure computing interface without system clocks or user authorization. The wallet line is still MUST responsible for real UTC/single budget, prepared and independently locally approved certification.

## Two times.

Original signature created_at is used only `evaluated_at_utc`, MUST NOT is interpreted as actually signing/completed or today ' s adoption time. The original event, MAY, expired and the original approval window is not extended, MUST NOT creates a normal local "time-bound" record.

The candidate book remains rootformat and `kind = Accept`, the original `take_json`/ `accept_json` remains unchanged, `recorded_at_utc` MUST adopts UTC for this time. Add non-empty `signature_recovery` object fields to precisely:

| Fields | Value/bound |
| --- | --- |
| format | `purity-signet-accept-recovery-stamp-v1` |
| original_prepared_json | Full prepared string, strict JSON, no duplicate/additional field |
| evaluated_at_utc | The same as the original ACCEPT. code_at UTC seconds |
| signature_time | `not_proved` |
| prior_propagation_possible | true |

New object MUST rejects unknown field. Normal Standard Output MUST SkipsStamp. All normal time rules are enforced when no empty stamp is applied, except for historical verification. Could not close the old client 's address when it can't read new non-emptystamp, and cannot ignore its significance for writing.

When replaying entries, MUST satisfies `previous_recorded_at <= evaluated_at <= recorded_at`, fixed double signature market/ completeset forms, prepared. body accurately matches the signed after removal of events_id/signature, original flags and stamp syntax correct. Only run the full ACCEPT validity check for this entry in evaluated_at: order/TAKE/reservation, signature, agreement, inventory/quantity and repetition TAKE/secret. The actual time axis of MUST after replaying goes to recorded_at and is not allowed back to evaluted_at.

MUTS resumes the appointment, does not release it as TTL, does not renew the order or ACCEPT. Repeat, rewriting before history, excess or duplicate sub-divisions still refused. Follow-up general acceptance/control/private transmissions still use their respective current time and original door limitations. Expiry events cannot be retransmitted because they are accepted. Non-empty stamp should not be used as an historic check-in for other networks/markets.

## Return Candidate

returns the value of the file as `purity-signet-accept-signature-recovery-v1` fields are ledger_before_json, ledger_after_json,  event_json,  event_id,  context_json,  evaluated_at_utc,  adopted_at_utc,  signature_time, Prior_propagation_possible and the following fixed false:

`source_authenticated, history_completeness_proved, funds_authorized, broadcast_authorized, secret_exposure_authorized, recovery_reactivated, inventory_release_authorized, receipt_authorized`.

Now_utc in context only indicates the historical validation of the original agreement, MUST NOT as the clock or actual signature certificate for today ' s financial action. The original 512 KiB ledger/ 128 entry and integer limit are maintained, and the source cannot be partially modified if failure is made.

## Follow-up connection and acceptance coverage

This sub-item provides only the basis for Native candidate and re-play, which is not equal to the wallet recovery. Follow-up wallet MUST complete prepared, local same nonce/original before account book, resource reservation and full journal, independently approved for adoption, originals retained in new recovery format and independent adoption time, stict atom completed book/resource consumption and implemented full CAS and capacity budget. Cold-open, encrypted read-only recovery, adoption of tungsten, original pause/history and real interfaces must be checked separately.

MUST NOT used to call back, modify old v1 coded_at or relax old v1 validator as recovery. Former prepared continued to block the wallet until completion of the above-mentioned connection, without automatically resigning or activateing the restored copy. Full recovery/A10 – A12, external independent audit and Phase8-9 remain open. No open-chain funds receipt and inspection credit.

## Access to original wallets.

[Wallet signed by ACCEPT](signet-accept-signature-recovery-v1.md) Define independent local approval and completion of the strict atom. Read-only restoration of only visible retention of validated original signature evidence and re-entry of its original booking, without new transactions, signing/transmitting or watch privileges. Maintenance of the original V1 rule, restoration of interface and full funding restoration to continue separate receipt and inspection.
