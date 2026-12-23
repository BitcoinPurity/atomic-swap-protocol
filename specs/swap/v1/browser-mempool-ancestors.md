# Browser mempool ancestor fee/size hint v1

This experimental regtest operation supplies package data for CPFP fee review. It MUST NOT sign, approve, broadcast, renew a funding cutoff, clear recovery isolation or release inventory. The node is a replaceable untrusted source of local policy hints. Mainnet MUST remain disabled. The [descendant operation](browser-mempool-package.md) remains unchanged; its package fee MUST NOT be substituted for ancestor cost.

## Fixed operation and observation window

`POST /v1/query` MUST accept exactly `{op:"mempool_ancestors",txid}`. Arbitrary RPC, raw transactions, wallet keys and extra fields MUST fail. The existing Origin, configured regtest anchor, semaphore and input/response limits apply.

The service MUST cross-check tip hash/height/MTP/chainwork against the tip header, read a positive u32 node version and boolean fullrbf, and capture a bounded full mempool member set with positive sequence. The requested parent MUST be present. It MUST read `getmempoolentry(txid)` and verbose `getmempoolancestors(txid,true)` twice. The parent fee/size and total fee/size/count, ancestor IDs, and each ancestor's base fee and vsize MUST match at both reads. Equal aggregates with changed individual rows MUST fail. Ancestor IDs MUST be canonical lowercase txids, exclude the parent, and all occur in the captured full member set.

Finally, the service MUST repeat the full members/sequence, version, fullrbf and identity/tip. Any change, missing parent, malformed/oversized data or unavailable RPC MUST fail the whole operation. It MUST NOT fabricate an empty package or a zero-cost estimate. An unchanged local sequence is not a promise about other peers or subsequent changes.

## Exact amounts and sizes

The total MUST include the parent and every returned ancestor, exactly once. Fees MUST use checked exact integer conversion of each `fees.base`. `fees.ancestor`, `fees.modified` and mining priority deltas MUST NOT provide this total. The parent base fee MUST be positive; an ancestor base fee MAY be zero. The total fee MUST be >= parent fee and <= 2100000000000000 atoms. Fractional atoms, negative values, numeric strings and overflow MUST fail.

Each transaction vsize MUST be an integer in 1..1000000. Size accumulation MUST be checked. Parent `ancestorcount` MUST equal returned ancestors + 1 and be in 1..256. Parent `ancestorsize` MUST equal the sum of all individual vsizes. This bound is a resource ceiling, not a change to transaction consensus/standardness. One-member packages MUST have exactly equal parent/total fee and size; larger packages MUST have strictly greater total size.

## Response and browser

The existing experimental-1/profile/regtest envelope MUST contain exactly:

`{source,txid,tip_hash,tip_height,tip_mtp,tip_chainwork,node_version,mempool_sequence,rbf,base_fee_sat,base_vsize,ancestor_fee_sat,ancestor_vsize,ancestor_count,funds_authorized,broadcast_authorized}`.

`source` MUST be `core_mempool_ancestors_hint`. Every integer MUST be a canonical decimal string. `rbf` is `always` only for locally observed fullrbf=true, otherwise `unknown`; neither value guarantees network replacement. Both authority fields MUST be boolean false.

`BrowserChainBackend.getMempoolAncestorHint(snapshot,txid,signal?)` MUST require its own genuine snapshot, exact response schema/profile/network/tip bindings and lowercase txid. It MUST enforce positive bounded version/sequence/count/size, checked fee bounds using the approved profile max_money, and total size <= count * 1000000. It MUST check independent monotonic UTC, snapshot freshness, current tip before/after, cancellation and the existing bounded read deadline. The result MUST be immutable and carry no signer/sender capability.

Before constructing or dispatching a CPFP candidate, the subsequent coordinator MUST bind parent fee/size to the authenticated exact frozen transaction, compute a conservative child vsize, cover the complete ancestor package plus child at the current effective rate, and enforce child floor, local cap, minimum change, funding cutoff, current change UTXO, candidate lineage, local approval and encrypted persistence. Replacement must additionally cover the current conflict's descendants and full-RBF/increment rules. These funding lifecycle gates remain separate from this data API.
