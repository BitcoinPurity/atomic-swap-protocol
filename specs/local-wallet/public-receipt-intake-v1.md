# Protected wallet public receipt intake and current pair v1

Status: local regtest wallet intake/pair API subtask verified; complete Phase8–9 and mainnet remain unapproved.

The original active wallet watch exposes `receivePublicReceipts(relay_urls)` and `reviewPublicReceiptPair(parameters)`. Calling intake explicitly opts into the requested public subscriptions; signatures/publication MUST NOT start intake automatically. Relay URLs MUST be 1..4 distinct canonical WSS endpoints (loopback WS for tests). Keys, arbitrary events or caller-created chain proofs MUST NOT be supplied.

## Protected advisory intake

Current wallet/negotiation/created-origin, original completed signing records and wallet grants MUST be authenticated and captured before external operations. A captured asynchronous sourceGuard MUST be checked before connection, before advisory acceptance, after encryption before protected CAS and after commit. The SDK MUST retain Native signature/identity/context/source-filter checks, schema/size/count limits and snapshot/live cursor boundary rules. Only the original held writer's dedicated peer-public API may append claims and per-relay progress. Duplicate signatures MUST not duplicate claims; independent relay sources MUST remain distinguishable.

Invalid or unrelated claims MAY be counted as rejected; transport/storage failures MUST retain the last committed state and MUST NOT fabricate complete snapshots, verified settlement or new funds authority. Late wallet-source changes MUST reject the caller while preserving any committed records. Cold/recovery-only or paused sessions MUST reject new intake before connections. Public claims remain advisory and are not a trade record.

## Readonly current pair

Pair review MUST require the original wallet's completed public signature and current active source binding. It MUST delegate to the original SDK Native settlement review with supplied fixed-path two-chain confirmation/reorg policy. Both exact signed receipt bodies, market/amount/identity/network context and settlement paths MUST match the independently verified current receipt body. Missing peer, altered body, inadequate confirmation/reorg/expired evidence or source change MUST reject.

The pair proof MUST bind current journal revision/writer epoch/state/source and both chain tips/outpoints. The SDK MUST recheck immutable snapshot/revision and captured wallet sources through the review. Review MUST NOT mutate wallet/SDK/order state or grant funds, broadcast, secret exposure, inventory release, recovery reactivation or receipt publication authority. A successful proof establishes only its declared current fixed-path assumptions, not future finality or a central price oracle.

## Historical view

`getPublicReceiptHistory` includes Native-authenticated advisory peer receipts and separate subscription/filter/source progress with false permissions. Cold MAY read these histories but MUST NOT activate intake, pair review, signing or publishing. Cached history alone MUST NOT be counted as a currently verified price-index entry. Existing signed events, grants, attempts, outcomes and funds/refund/reorg obligations MUST remain intact.
