# Protected wallet receipt signing and SDK staging v1

Status: local regtest API subtask verified; complete Phase 8–9 and mainnet remain unapproved.

## Public actions

The original active wallet watch exposes `stageReceiptProposal({parameters,lifetime_seconds,approve})` and `stagePublicReceiptSignature({parameters,lifetime_seconds,approve})`. The caller MUST NOT supply keys, a digest, a signed event or its own chain proof. Receipt signing MUST require the original created swap origin, current bound wallet/negotiation sources, active READY/watch, non-recovery journal and Native verified dual redemption. Public signing MUST also require the original authenticated peer private proposal.

The Native preflight MUST run before the independent `SIGN_PRIVATE_RECEIPT_PROPOSAL` or `SIGN_PUBLIC_RECEIPT` approval. The approval binds the exact request JSON, session/binding ID and original action deadline. It MUST NOT grant publication. Refusal MUST return null without signing or creating an intent. Non-boolean approval MUST fail.

## Durability and uncertainty

The wallet MUST commit an encrypted `purity-local-wallet-receipt-signing-v1` intent with strict IDB durability and source CAS before Native signing. It MUST verify the result with the same original Native review and strictly commit the signed record before returning the event to the original SDK protected staging operation. Current wallet/negotiation/origin and signature-record sources MUST be checked through the SDK asynchronous `sourceGuard`, including before protected journal commit. The original SDK source/writer checks and 30-second UTC/monotonic budget MUST remain enforced. Caller options/callbacks MUST be captured before awaits.

An unfinished intent MUST block subsequent receipt signing; it MUST NOT be automatically signed again. A completed signature MUST remain available if SDK persistence fails. The wallet and SDK stores are not atomic: a late failure MUST reject the caller while retaining the last committed record and any committed SDK candidate. No failure may clear recovery/funding/refund/reorg duties.

## History and privacy

`getReceiptSigningHistory(session_id)` MUST authenticate encrypted original records, wallet binding and Native local/public signature history. Saved proof validation is historical evidence, not current chain safety. Its output MUST omit the SDK private snapshot. All funds, broadcast, secret exposure, recovery reactivation, inventory release and receipt publication permissions MUST remain false. Cold opening MUST NOT grant new signing or sending permission.

The SDK snapshot is stored only inside the encrypted wallet record for independent historical verification. The approval and returned history contain public receipt metadata, not private keys or the swap secret. Receipts are optional and disclose linkable settlement identifiers if later published. Transport, user-facing receipt controls, protected peer intake and separate publication consent remain subsequent integration work.


Historical wallet signature snapshots MUST match the exact original encrypted swap-origin initial signed context, including its creation-time now_utc. The binding-time context may legitimately have an earlier now_utc; implementations MUST NOT compare it as if it were the journal origin, ignore the timestamp, or skip original signed agreement checks. The origin and original wallet/two-chain binding MUST be authenticated, and the origin storage source MUST remain unchanged through the history read.
