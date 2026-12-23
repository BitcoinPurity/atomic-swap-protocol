# Signet Consultation to Complete Volume v1

Status: REQ-006 / REQ-009 / TASK-010, local storage increment. No changes to line protocol, existing v1 declaration/account books JSON, Native signature or authentication interface. Mainnet is disabled.

## Border

`stageMakerOrder`, `stageTakerTake`, `stageMakerAccept`, `stageMakerControl` (ORDER_UPDATE/ CANCEL) for active static wallets, `stageMakerReject` MUST has permanently reserved portable recovery space required to complete the record before calling actual signers. Just prove that prepared is not sufficient. Original independent approval, nonce, full source CAS, UTC/single 30 seconds and original deadline door-ban maintained.

This reservation is not an inventory appointment, nor does it authorize signature, dispatch, financing, secret exposure or release of the inventory. Full wallet log maximum 4096 rows, torrent and restoration maximum specified 32 MiB. MUST NOT cut old records or relax budgets. Browser ' s disk quota/real equipment failure, external anti-rolling and full financial recovery are not assured.

## Local resource records

slot MUST is `intent-capacity/{wallet_id}/{session_nonce}` using existing funding store HKDF/ AES -GCM and AAD with full slot and double-chain anchors. No new database version or package version restored.

Fields are precisely:

| Fields | Constraints |
| --- | --- |
| format | `purity-signet-intent-capacity-v1` |
| wallet_id / nonce | Non-zero lowercase 32 byteshex, equal to slot owner/session_nonce |
| claim_slot | `maker-order`, `signet-take`, `signet-accept`, `signet-control` or `signet-reject` slot of the same: |
| prepared_digest | SHA256 Summary, non-zero lowercase 32 byteshex, as described below |
| status | `reserved` or `completed`, resource status only |
| reserved_bytes | Decimal string, value 8388608 |
| reserve | I'm a former president of the United States, reserved for exactly the same reason that you're not a member of the ASCII. `0`. Completed as an empty string |
| funds_authorized / signing_authorized / broadcast_authorized | All fixed |

Unknown/Additional Field MUST Rejected. The summary reads:

`SHA256(UTF8(JCS(["Purity/SignetIntentCapacity/v1", wallet_id, claim_slot, original_prepared_json_string])))`

Conservative resource size is `8 * UTF8(JSON.stringify(original_v1_prepared_intent)).length + 16384`. Multiplier overwrite new signing events, transact copy and maker before/after. Fixed residual overwrite signature, ID and time fields. Calculate MUST first validates the integer and 8MiB cap, then allocates. This is the local top level, not the line protocol code. Quote the achievement of still bytes verification with actual bytes, not just estimates.

## Atomic

Before signing, the original prepared statement, resourcereserved line and necessary original baseline account MUST was submitted to the same stict service for the MUST readout of the original full agreement and vault implement CAS and then write the budget based on all own journal lines. Failure to sign MUST and not leave this partial intention/resource/baseline book.

Upon completion, the original v1 signed statement, updated account book and same resource line MUST submitted in the same strict service. Every completed writing slot MUST is in pre-signature state and finished writing slot cannot be repeated. All line changes `new.ciphertext.byteLength - old.ciphertext.byteLength` of MUST≤ 0. AEAD tag and original slot costs offset by same key/format, with no increase in the number of lines, thus not consuming space for other writers. Still MUTS implements the full budget and original readout of CAS. MUST NOT delete resource line. Finish empty only reserve and keep committed metadata.

MUT keeps prepared and originalreved texts submitted when the signer is wrong, cancelled, expiry of the period, change of source or failure to complete. MUST NOT automatically re-signs, clears unknown intent, releases inventory or falsifies completion time. Unexpected completion format growth beyond reservation is also unknown and cannot be submitted across borders. This increment does not resume already prepared.

## Noce, cold and restored.

Resource Line is a CAS reading assembly. The nance continues to occupy. Missing original declared isolated resource MUST NOT allows reuse. When binding/watch validates that a signed statement has been made, only the re-checking of nonce can be made by matching claim_slot when the original statement is allowed for reuse, still exists and is signed, resource packaged, summary is consistent with the original prepared string. All other Native ownership and binding checks are maintained. The resource state itself does not prove successful.

The strict v1 read/re-play rule of the original declaration remains unchanged and old resourceless records can be continued. This realization adds the intention to use this rule for MUST. MUST Not dependent on old client and wrote to bypass protection. Backup MUST Retention Resource Line. Recover the MUST reservation and sending reservation for cold and complete encryption only. Restore copy of MUST NOT to resign/ activate, unknown reservation not automatically recovered by TTL. Additional resources line included in the full recovery/cross-version ban, former reinstated and A10–A12 obligations.
