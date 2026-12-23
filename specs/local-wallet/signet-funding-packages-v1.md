# Signet Funding/Close Package Observation v1

REQ-006 / REQ-009 / TASK-010. Fixed BTC Signet and Government Signet, `signet-proof-1`, not open-chain funds acceptance.

## Request and interface

POST `/v1/query` JSON happens to have three fields:

```json
{"op":"signet_funding_package","txid":"<lowercase hex32>","expected_tip_hash":"<lowercase hex32>"}
```

`op` may also be `signet_funding_cancel_package`. Unknown/Additional Field, Unstandardized Case MUST Reject.
Both operations are read-only and do not add prechecks or broadcast interfaces without permission to write on optional preflight/broadcast switches.
CORS, fixed Signet Challenge/activated anchor, not accepted as a prened/IBD and RPC cookie only maintained at the user-controlled backend.
RPC voucher MUST NOT returns browser.

`BrowserSignetReader.getFundingPackageHint(snapshot, endpoint, txid, signal?)` and
`getFundingCancelPackageHint(...)` MUST Only search for snapshot and its source endpoint on the current verification path of the reader,
Review paths before and after queries to support the original cancel/timeout syntax. Pre-cancelled MUST No request.
`validateSignetFundingPackageHint` and `validateSignetFundingCancelPackageHint` are strict binding verifications without I/O,
Independent calls do not prove snapshot or peer verified. Original refund interface/type/source maintained.

## Response

Original `{version, network, chain, result}` shell maintained. Results just:

| Fields | Values and constraints |
|---|---|
| source | `signet_core_funding_package_hint` or `signet_core_funding_cancel_package_hint`, must be of the same type as the request |
| txid / wtxid | The norm for accurate original transactions hex32 |
| tip_hash / tip_height | Verified tip for accurate binding request. Height is positive u32decimal string |
| node_version | Actual `getnetworkinfo.version`, positive u32decimal string |
| rbf | `getmempoolinfo.fullrbf=true` is `always`, false is `unknown`. Missing/ Error Type Failed to Close |
| mempool_sequence | Positive 64-decimal string for full-scale observation |
| base_fee_sat / base_vsize | Actual fee/volume of underlying transaction, positive value |
| package_fee_sat / package_vsize / package_count | Sum, volume and quantity of actual fees of the base trade and all mempool descendants |
| modified_package_fee_sat | Sum of the same complete collection of modified fees, allowed negative values, prohibited `-0` / lead zero |
| replacement_fee_floor_sat | `max(package_fee_sat, modified_package_fee_sat)` |
| funds_authorized / broadcast_authorized / secret_exposure_authorized | All must be false. |

All values MUST. The upper limit of the amount 2,100,000,000,000,000 sat, Modified range is positive and negative for the upper boundary.
Base fees are not greater than the actual package fee, 1... 256, base volume 1... 1,000,000, package size at least base + country-1 and up to countx 1,000,000.
Single package fees and volume MUST equals base value. Browser results also bring requested endpoints and freeze objects.
Unknown field and source/tip/ transaction/authorization not aligned MUST Rejected.

## Observation process

Backend MUST read and compare in 20 seconds total budget: fixed chain identity with tip, node version/fullrbf, pool txids and Sequence,
`getmempoolentry` with all `getmempooldescendants`, accurate original transaction. Read packages, original transactions, pool, strategy and tip.
Basic txid and all offspring MUST present in the same pool full-scale snapshot, future generations' numbers/fees and base trade vsize MUST self-conciliation.
Any missing, field error, pooling/fee/byte/policy/tip change MUST Reject the entire view and do not return the cropping package.
Stability does not mean stability in the future, nor does it mean that all nodes across the network use the same strategy.

Funding shape MUST maintains original v1:v2/ zerolocktime, 1... 32 Non-repeated non-outpoint, empty scriptSig, Sequence=fffffffd,
Two P2WPKH reports (decomposition of SIGHASH_ALL ECDSA signature and compressed public key), Cha-P2WSH contract + P2WPKH change two outputs.
Uncandidature changes only the shape of output to exactly one P2WPKH return output, with the rest input/version bound to the same. Original transactions use regular sequenced, maximum 800,000 hex characters.
These are shape verifications, which do not verify the validity of the signature to the original prevout, source/value/ownership or contractual synonym.

## Secure borders and back door closures

Caller MUST Tie accurate txid/wtxid to local full-signature original. The candidate must also be removed by binding all entry/order of the original funding, returning the script to the person,
Independent fee constraint and termination of original. The back end doesn't know which trade is for a cancellation, and it doesn't decide when it can be cancelled.
This fee floor is only a closed entry for the back-fee door and does not include final incremental bandwidth/higher rates, full historical candidate fees or current network complete replacement rules.
`rbf=always` This fullrbf statement, which only indicates the node being asked for, is not a reliable web-based replacement guarantee. `unknown` MUST NOT upgraded to reliable.

MUST Return error when the transaction is not found and cannot be considered unchained, impossible to confirm, undiscovered secret or release certificate.
The following wallets still require current double-chained funds/secret risks, isolation, independent approval, pre-signature intent of strict, independent distribution and full candidate monitoring.
The original funding entry still requires a refund from the former HTLC. Observation and gravestones also have to be maintained on the basis of risk depth/reorganization assumptions after confirmation.
The interface MUST NOT release the cooperation from suspension, restoration of copy isolation or granting of receipt/inventory release privileges.
