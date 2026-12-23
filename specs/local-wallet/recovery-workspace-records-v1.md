# Offline recovery sidecar review v1

Status: selected-session sidecar authentication and SDK consistency review, regtest only. This does not validate the complete workspace, install data, restore a runtime, prove chain finality/latestness or authorize funds.

## Encrypted source and private reader

`BrowserWalletRecoveryWorkspace.reviewSessionRecords(session_id,verifier,{signal?}?)` MUST capture functions/signal, authenticate the exact stored workspace and original archive/root/owned session/binding, and independently perform the existing SDK-continuity and original-registration checks. It MUST compare original/current reference checkpoints to that result and the complete stored workspace before/after work. Closed/aborted calls MUST fail before a lock; close MUST cancel queued/active work.

The implementation MUST NOT recursively acquire the same workspace lock. A preceding SDK-only review may use its own completed lock, followed by the sidecar lock, provided both phases recheck the identical cached encrypted workspace and exact checkpoints. No authority may depend on a merely remembered earlier report.

The seven recognized selected-session key families are `ownership`, `commit`, `retry`, `refund-sign`, `refund-send`, `redeem-sign`, `redeem-send`. Keys MUST be exactly `<family>/<original_archive_id>/<session_id>/<32-byte-lowercase-hex-nonce>`. Unknown, other-session and orphan rows MUST remain intact and be explicitly unreviewed; they MUST NOT be silently discarded or claimed validated. Malformed selected known keys MUST fail. The number of fully verified selected records MUST equal the number of recognized selected keys.

An internal archive-only reader MUST reuse the original schemas, AADs, Native ownership/template/signature validators, commit-proof linkage and retry-chain validation. Its original archive identity MUST remain unchanged. Reader raw lookups and prefix scans MUST use only the authenticated in-memory package rows, with existing 128-record family limits; no live or old quarantine database may supply missing data. The private reader MUST NOT escape to callers or offer mutation, signing or funds authority. Its close MUST release only its own resources, not the workspace database. Temporary decrypted buffers MUST be wiped.

## SDK public references

`BrowserSwapJournal.inspectSealedRecoveryReferences(namespace,key,current,initial,verifier,{original_swap,check?})` MUST clone/capture inputs, copy/wipe the key and authenticate both snapshots through all existing applicable SDK validators. It MUST NOT open a database, acquire a lease/writer, increment counters, sign, broadcast or call arbitrary plaintext consumers.

The result contains only authentic original/current checkpoints and public metadata for:

- recovery authorization context, SHA256 canonical-record digest, authorization revision;
- refund/public-redeem candidate context, txid/wtxid, SHA256 of signature hex text and raw hex text, canonical spend-request digest, staged revision and canonical candidate-record digest;
- dispatch context/candidate/txid, maximum fee, canonical fee-policy digest, recorded time bounds and canonical attempt digest;
- delivery attempt context, observed time, canonical result digest and canonical delivery digest.

All digests here are SHA256 of UTF-8 canonical JSON except signature/raw digests, which use exact UTF-8 hex text, matching existing SDK history readers. No signature hex, raw transaction, preimage, signing request, snapshot or proof body may be returned. Refund spend-request identity uses the unsigned plan request; signature hex comes from the validated signed refund request. Public-redeem identity uses the validated plan request and signature.

Each original covered authorization/candidate/attempt/delivery MUST remain an identical prefix within its own family in current history. Appending one family MUST NOT spuriously invalidate another family's prefix. Original record-digest or reference removal/change MUST fail even if the current snapshot otherwise validates. This covers the listed reference families, not every private runtime field.

## Cross-record consistency

`linkRecoverySidecars` is an internal data-linking step over already authenticated Native sidecars and SDK references; by itself it does not authenticate arbitrary caller-provided records.

A committed recovery row MUST match the exact SDK authorization context, canonical record digest and revision. An intent with a matching SDK authorization MUST remain an intent with `reconcile_required:true`; it MUST NOT be silently completed. Retry supersession and pending leaf identities MUST follow the original complete retry graph. Ownership intents remain pending.

A signature record MUST match a present candidate's exact context/request, signature hash and txid when a signed result exists. A staged record MUST have a matching candidate and exact staged revision. Signed-but-not-staged and unknown signing intents remain pending, including an intent whose SDK already proves a candidate exists. Review MUST NOT re-sign or infer that a signature did not occur.

The secret-free signer result does not contain a witness txid: the matcher MUST NOT require or invent one. Native SDK validation authenticates the complete witness transaction; wallet disclosure records MUST separately match its wtxid, txid and raw digest. This preserves strict witness binding without sending a secret to a signer.

Every disclosure/send MUST reference an existing matching SDK candidate, even before any raw attempt. A recorded broadcast raw attempt MUST have compatible SDK durable dispatch evidence (candidate/txid, cap, fee policy and recorded time window). A completed accepted/rejected result MUST have a compatible SDK delivery with the identical result and a recorded observation no later than wallet completion. More than one compatible attempt MUST be explicitly ambiguous; the protocol MUST NOT invent an exact one-to-one mapping that old metadata cannot prove.

Preflight-only disclosure may legitimately precede SDK broadcast-attempt persistence and MUST NOT be falsely rejected. It still exposes a signed transaction to a service, so any recorded raw attempt, including preflight, requires future chain reconciliation. Approved records with no raw attempts are not counted as network disclosures. SDK attempts lacking a wallet send row also retain reconciliation obligations. `accepted` is not confirmation or settlement. Unknown/incomplete outcomes remain pending and all original funding/watch/refund/inventory obligations remain.

## Public workspace result

The report uses `purity-wallet-recovery-workspace-records-review-v1`, public workspace/archive/wallet/session/binding IDs, original/current checkpoints, selected reviewed keys, unreviewed keys and redacted record/link facts. It distinguishes pending intents, superseded retry parents, staged/writeback-pending signatures, send status/result state, number of compatible SDK attempts/deliveries, ambiguous mappings and reconciliation counts. It also lists unmatched SDK reference identities and baseline identities so callers do not assume every generic/pre-existing SDK action has a new wallet sidecar.

Pending counts count records, not trades; they are not a whole-package completeness proof. `sidecar_records_validated:true` only authenticates the selected known families and their stated SDK relationships. The report MUST retain `records_validated:false`, `runtime_restored:false`, `source_latestness_verified:false`, `recovery_only:true` and false funds/signing/broadcast/exposure/inventory/receipt/reactivation permissions. It MUST expose no arbitrary digest signer, raw JSON history or plaintext key material. Cold review/reexport MUST preserve the exact packet, SDK epochs/revisions, isolation and histories.

## Mandatory continuation

Whole-workspace semantic review still must account for original wallet records, order reconstruction/projected pairs, all other sessions and unknown/orphan/pending rows. Explicit next-generation isolated import must preserve these records and original registration provenance, atomically pair SDK/order where needed and reconcile cross-database uncertain writes. Complete recovery UI/Core/TLS/browser matrices and Phase 8–9 audit gates remain required. Passing this report alone MUST NOT activate a runtime or grant any trade action.
