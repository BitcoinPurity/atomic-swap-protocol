# Signet Wallet Canceled Pie-Pie v1

REQ-006 / REQ-009 / TASK-010. Dependency [Signed candidate](signet-wallet-funding-cancel-v1.md) and
[Transport interface](signet-cancel-transport-v1.md). Fixed BTC1/BTC DoubleSignet only. Retroactivity of the disclosure of actual funds.
Local records extension without modification of any chain, order/exchange/relaywire or trade structure, mainnet disabled.

## Interface

```text
preflightSwapFundingCancel(tradeId, readers, endpoint, blocks, approve, signal?) -> submission | null
broadcastSwapFundingCancel(tradeId, readers, endpoint, preflight_attempt_id, approve, signal?) -> submission | null
getSwapFundingCancelSubmissions(tradeId) -> submission[]
```

BrownserSignetReader, who is controlled by the original two-chain user, must be the source of confirmation for this chain, and blocks are the norm 1... 1008 integer string.
Only active wallets can be distributed and read-only restored. A complete Native visa must be signed off. Cannot sign or complete automatically.

Pre-screening/broadcasting must be independently approved by the boolean, and approval requests include:
BROADCAST_SIGNET_FUNDING_CANCEL, wallet_id, trade_id, freezes scope, blocks (brocks)
preflight_attempt_id (pre-screening null), request_digest, review_json, approval_deadline_utc and six false.
Scope-in-endpoint, chain, tip_hash, tip_height, txid, wtxid, vsize, fee_sat, not raw or secret.
False returns Null, no attempt and disclosure. Sending shall not call original signer or change signed candidate.

30 UTC seconds and unmodified budget start before the application is unlocked withtrade, including queues, approvals, current risks, disclosures and uploads.
Re-use signed full double chain/ordnance/script/original input quarantine and usability/secretity and confirmation of historical/complete package fees and RBF inspection,
It must be rewritten with current data, and the historical review at signature cannot be considered as a new mandate. After approval and disclosure of the hook again.

## Single pre-test

The broadcast must quote the latest attempt and it must be properly pre-screened, accurately bound to the same candidate, end point, transaction identity/fee/volume and current risk facts.
Risk binding only removes Tips. observed_at_utc. The two-chain tip, MTP, source, input/pool sequence, package, policy and other fields must be identical.
Observation time itself has to re-validate the time limit. Not to ignore time risk. The broadcast deadline is subject to the original pre-screening.
Any change or expiration must be preceded by a new pre-screening by the user and no old instrument can be used again.

Pre-checks consume when broadcast attempts are submitted, not until node response. The same bill is used for a broadcast attempt at most.
Not even after they're uploaded, timed out, rejected or unknown can be reused. The side operation must be sequenced by the same trade lock.
Unknown (including no result line) or accepted broadcast must stop ordinary new attempts. Non-automatic re-issuance or silent removal.
Make it clear that the pre-screening is reapproved by the individual. Unknown is only available for use [Special interface](signet-wallet-cancel-continuation-v1.md). Follow-up independent acceptance and inspection of fees and finals.

## Encryption attempts and complete log CAS

In the disclosure of hooks in the transport layer, strict must first write:

```text
cancel-attempt/<wallet>/<hash(trade)>/<attempt_id>
```

format=purity-signet-wallet-cancel-attempt-v1. Fields correspond to Wallet_id, trade_id, agreement_id, Sequence,
previous_attempt_id, attempt_id, action, request_digest, scope, blocks, preflight_attempt_id, review_json,
approved_at_utc, attempted_at_utc, approval_deadline_utc, protocol_reserve and six false.

Attempt_id is random and not zero hex32. Sequence starts with 1 continuous, and goes forward to the previous attempt ID, first nulll, up to 128 per trade.
Summary of the same signed candidature, txid/wtxid, actual vsize and fee unchanged. AEAD is using original slot AAD.
Unknown may continue with additional content. Their reference/independent ratification/read-through bindings by [Continuing norms](signet-wallet-cancel-continuation-v1.md) Definitions, normal lines must be omitted.
Approved must be ready before the candidate is finished, early than applied and strictly before deadline, and no action in the future.
The limit of the completed capacity set at 16,384 ASCII `0`, 32 MiB/ 4096 lines maintained and insufficient capacity must be refused before upload.
Submit a CAS check vasult, candidate and all specified sources, all protocol lines and complete wallet logs, including input marker and othertrade.
Once submitted, current risk and complete logbooks are returned after transport hooks. No hooks can be re-entered or called twice.

When script succeeded but the follow-up check/tip review/network failed, the record was unknown and could not be interpreted as undistributed.
Unknown here includes conservative results of "may not be uploaded but can no longer use original".
The original suspension of cooperation, the original funding/refunds, all history and appointments must be retained.

## Result

Result line: `cancel-result/<wallet>/<hash(trade)>/<attempt_id>`, format=purity-signet-wallet-cancel-result-v1.
Corresponds to trade_id, attempt_id, status, reported_at_utc, reposse_json and six false.
Pre-screened/reprojected/unktown. Broadcasted/projected/unktown.
The explicit response must strictly bind the exclusive source, endpoint, txid/wtxid, vsize/fee, tip/target, estimate, state and false permissions, rejecting redundant fields.
Malformed or lost response saves unknown only, response_json = noul, not elevated to alllowed or otherwise accypted.

The result is that the same stict service atom must be submitted as the original attempt to empty the pre-existing file of CAS after the intended log and original candidate source.
Two rows and result slot extra bytes must be presetd to overwrite. Failed to keep complete pending and capacity, not just half result.
Reported before submitted. The result is that saving is not a new financial move, allowing the fact to be preserved after the action has been closed.
Use independent maximum 30 seconds to save budget locally. Turning away wallets/store failed is the original unknown.
Node accepted is not a cancellation or closing certificate, all six privileges always false.

## Read and Restore

Getter re-validates original watch, complete original funding, original cancel template/signature and attempted identity/capitulation, serial, forward, time,
scope, pre-check references and results. Rejection of orphans, gaps, repetitions, wrong capacity or illegal response. The source and log remain unchanged during reading must be reviewed.
Return to the frozen public mission (format=purity-signet-wallet-cancel-submission-v1, sorted by sequence,
Include attempt fields without including command_reserve, and also with status, reported_at_utc (missing nulla), response_json (missing nulla).
Do not return signed_tx_hex or sign. These are always saved only in local AEAD candidates.

Reconstruct the same historical verification for cold and empty environments. Restore read-only, not automatically sending or resuming cooperation.
Full log CAS is not external antiroll/global up-to-date and historical risk tips do not constitute current chain proof.
We must keep an eye on the old funding and HTLC refunds, all cancellations. No release of stockpiles or creation of receipt shall be made for signature, preflight, ACK, accepted or mempool.
Retention of the visible unknown activity wallet to the special rule. This increment has not yet been completed to follow up on cancellation fees, complete final candidate/risk monitoring or complete funded restoration matrix, Phase8 - 9 remain open.
