# Signet original cancellation signature recovery v1

Status: local evidence API; fixed Bitcoin Core/Bitcoin Purity Signet only. REQ-006 / REQ-009 / TASK-010. No wire-protocol extension. Mainnet and public funded acceptance remain disabled/deferred.

## Purpose and API

`BrowserSignetWallet.recoverSwapFundingCancelSignature(tradeId, requestDigest, signedTxHex, approve, signal?)` returns the authenticated root/latest `SignetFundingCancelCandidate`, or `null` on explicit decline. This API MUST only retain an externally recovered signed artifact for a durable unknown `prepared` cancellation intent. It MUST NOT sign, contact chain readers or relays, broadcast, release inventory, erase a pause, or activate a recovery copy.

The caller MUST supply lowercase, even hexadecimal original transaction bytes, at most 800000 characters. The runtime MUST authenticate the owned durable watch, exact original local funding, terminal pause, original cancellation request and prepared preview, approval and canonical review. The Native verifier MUST reconstruct the original immutable transaction template and verify all input signatures, amounts, fees and unique local return output against the original request and local chain key. This verifies the artifact, not when it was signed or whether another copy propagated.

Only the root with no replacement journal, or the last replacement entry, MAY be recovered. Earlier candidates and ordinarily completed signed records MUST NOT be rewritten. An identical retry of an already recovered latest artifact MUST return the same metadata without new approval, nonce, timestamp or write; a different artifact MUST fail. Ordinary v1 completed records MUST retain the original completion-before-original-deadline validation.

## Independent consent and clocks

The callback receives `operation = RECOVER_SIGNET_CANCEL_SIGNATURE`, wallet/trade/request IDs, the complete canonical original prepared record, verified canonical candidate, fresh 32-byte random operation nonce, source digest, recovery-only mode, fresh UTC approval deadline, `signature_time = not_proved`, `prior_propagation_possible = true`, and six false permission flags. Approval MUST authorize local encrypted evidence retention only. Decline, exception, wallet close, cancellation, UTC rollback or expiry MUST preserve the original unknown record.

The new operation has a maximum 30-second wall-clock UTC and monotonic budget, including lock waiting. New creation, approval and completion timestamps describe adoption only. They MUST NOT be presented as original signing time. The old intent MAY have expired. No original approval window is extended or changed.

## Storage and concurrency

The new encrypted value has exact format `purity-signet-wallet-cancel-signature-recovery-v1` and fields:

- wallet_id, trade_id;
- original_record_json: complete canonical original v1 prepared record, including original request, preview, review, approval, deadline and reserved capacity;
- candidate_json: canonical Native verification result including supplied raw transaction;
- operation_nonce, source_digest;
- created_at_utc, approved_at_utc, completed_at_utc, approval_deadline_utc;
- recovery_only_at_adoption: boolean;
- signature_time: `not_proved`; prior_propagation_possible: `true`;
- source_authenticated, history_completeness_proved, funds_authorized, broadcast_authorized, secret_exposure_authorized, recovery_reactivated, inventory_release_authorized, receipt_authorized: all `false`.

`source_digest` is lowercase SHA256 of UTF-8 JCS of the array `["Purity/SignetCancelSignatureRecoverySource/v1", wallet_id, JCS(vault), JCS(journal)]`, where journal is the ordered complete wallet journal represented as `[slot, true | [iv_hex, ciphertext_hex]]` entries. It commits local sealed sources; it is not chain-source authentication or external anti-rollback evidence.

The runtime MUST hold the same per-trade funding-cancellation operation lock used by signing/replacement/dispatch. It MUST release the short seed lock before waiting for human consent. After consent it MUST independently reauthenticate the original sources and Native candidate, then atomically replace only the selected root or last replacement record under an IndexedDB `strict` transaction. Vault, sealed source rows and the complete wallet journal (including input reservations and absent/new rows) MUST compare equal to the pre-consent snapshot. Recovery row/32 MiB capacity limits MUST still apply. Failed commit MUST leave the original prepared intent intact. Plaintext seed MUST be zeroed by the existing short seed lifecycle; the signed artifact MUST be retained in AEAD storage and encrypted portable backups.

## Read model and historical observations

Recovered public metadata uses new format `purity-signet-wallet-funding-cancel-recovered-v1`, status `signed`, verified witness ID and the adoption completion timestamp. The original approval/deadline fields stay unchanged. `signature_recovery` has format `purity-signet-cancel-signature-recovery-summary-v1`, all adoption/uncertainty/permission fields above excluding wallet/trade/raw-record/candidate fields, plus `original_prepared_metadata_json`: exact canonical original public prepared metadata. The ordinary v1 public view MUST remain byte-for-byte unchanged.

Only after full authentication MAY the exact original prepared metadata be accepted as a historical catalogue prefix alias. For a replacement this includes its unchanged sequence and predecessor IDs with original `vsize = null`. No other status, witness, amount, fee or field differences are aliases. Old family observations MUST remain readable unchanged; a new observation MAY record the now known witness. Original `first_unverified` observations, mismatch history, displaced confirmation anchors and pauses MUST remain retained. A retained unverified observation under recovered metadata MUST predate or equal adoption completion and continue to block ordinary replacement/dispatch. Adoption alone MUST NOT reconcile or downgrade it.

## Recovery and limits

Active and read-only recovery wallets MAY explicitly retain this local evidence. Complete encrypted export/reimport and cold reads MUST preserve the wrapper and original record. Read-only recovery MUST remain read-only for ordinary signing, cooperation, preflight and broadcast. Six permissions, source authentication and completeness MUST remain false. This API is not a complete prepared-intent recovery framework, a UI, proof of real-chain funding, public Signet settlement, or permission to skip any independent fresh current-chain gate.

Tests MUST cover real Native signature verification, both order sides, original-deadline expiry, independent decline/abort/clock/queue/closed-wallet handling, full-journal and failed-write preservation, exact cold/portable read-only roundtrips, latest-only lineage selection, and preserved pre-adoption unverified observations. Chain facts in these local tests are explicit models.

## Static local recovery interface

The [original cancellation signature recovery UI](signet-cancel-recovery-ui-v1.md) integrates the separately approved local evidence API. It MUST preserve all existing writable, current-risk and prepared-uncertainty rules. A read-only recovery copy MAY retain this evidence but MUST NOT gain ordinary signing or transport authority.
