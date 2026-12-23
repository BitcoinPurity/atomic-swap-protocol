# Signet refund package observations

Experimental Signet read-only prerequisite for refund replacement. Mainnet remains disabled. This does not enable replacement signing, transaction admission, broadcast or recovery activation.

## Query and response

`POST /v1/query` accepts exactly `{op:"signet_refund_package",txid,expected_tip_hash}` in the existing Signet transport. `txid` and `expected_tip_hash` MUST be canonical lowercase 32-byte hashes. Unknown fields, including raw transactions, MUST fail. The operation requires neither the preflight nor broadcast enable flag. Normal origin, chain identity, resource and timeout rules apply.

The `signet-proof-1` result contains exactly:

- `source = "signet_core_refund_package_hint"`, `txid`, `wtxid`, `tip_hash`, `tip_height`;
- `node_version`, `rbf` (`always` or `unknown`), positive `mempool_sequence`;
- positive `base_fee_sat`, `base_vsize`, `package_fee_sat`, `package_vsize`, `package_count`;
- `modified_package_fee_sat`, `replacement_fee_floor_sat`;
- `funds_authorized = false`, `broadcast_authorized = false`, `secret_exposure_authorized = false`.

Numeric values MUST be canonical decimal strings. Unsigned values MUST fit u64, node version MUST fit positive u32, and package count MUST be 1..256 including the parent. Each member vsize MUST be 1..1000000. Fees and the signed modified aggregate MUST be within the absolute monetary bound 2100000000000000. Signed zero is `0`, never `-0`; leading zeros and plus signs MUST fail.

`package_fee_sat` is the sum of actual `fees.base` for the parent and every descendant, irrespective of priority deltas. `modified_package_fee_sat` is the signed sum of their node-local `fees.modified`, independently consistent with the parent's `fees.descendant`. `replacement_fee_floor_sat` MUST equal `max(package_fee_sat, modified_package_fee_sat)`. Negative node priority MUST NOT lower the actual economic fee floor. This is a package fee floor before an explicitly chosen replacement increment, not a complete replacement quote.

## Backend checks

The backend MUST bind the expected tip to the selected Signet chain, fork anchor and challenge. The parent MUST be present in the mempool and have a canonical HTLC refund transaction structure. Its txid and vsize MUST match the parsed transaction. wtxid is derived from that transaction. These checks do not replace independent signature and funding validation by the wallet.

Parent plus descendant membership MUST agree with the complete bounded mempool snapshot. The existing complete-pool limit is 10000 transaction IDs; an oversized pool MUST fail rather than be truncated. Actual base fees, modified fees and vsize for every member MUST be re-read and remain identical, even if aggregate totals or mempool sequence did not change. The raw parent, complete pool, sequence, node version, full-RBF policy and chain tip MUST remain identical across the observation. Missing or malformed required data MUST fail. A node reporting fullrbf false yields `rbf = "unknown"`; consumers MUST NOT infer reliable replacement from it.

## Browser API and trust boundary

`BrowserSignetReader.getRefundPackageHint(snapshot, endpoint, txid, signal?)` MUST use an endpoint in the snapshot's verified sources, preserve the current snapshot across the read and strictly validate the result schema, binding, ranges and fee floor. It returns a frozen `SignetRefundPackageHint` with `endpoint` added and no raw transaction. Existing cancellation and bounded request lifetimes apply.

All values describing pool membership, fees, version and policy remain node-local hints. A future replacement consumer MUST independently bind the original signed candidate's txid/wtxid/vsize/fee and exact funding, enforce supported chain capabilities, risk policy, local amount/fee limits, increment and improved fee rate, obtain separate explicit approvals, and persist each external disclosure attempt before sending. This query itself MUST NOT upload a transaction, call admission, sign, broadcast, release inventory or authorize any such action. Existing same-candidate retry behavior remains separate.
