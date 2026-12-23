# Browser first private redeem dispatch (experimental regtest)

This local runtime extension consumes the exact [first redeem queue](browser-first-reveal.md). It does not change wire v1, complete Phase 7, grant mainnet authority, or define Participant continuation and emergency recovery.

## Authorization before first upload

`BrowserSwapWatcher.dispatchFirstRedeem(risk_json, policy, approve)` MUST run inside the active exclusive writer's watcher callback. The actor MUST be the Initiator, with the exact frozen first funding released, agreed READY pair and current dual watch installed. Paused, recovery-only, settled, lost funding confirmation and competing refund-queue states MUST fail. All queued private bytes and the unacknowledged `redeem:<txid>` action MUST first pass the native historical exposure/transaction validators.

Policy MUST have exactly `first_fee`, `second_fee`, `first_node_version`, `second_node_version`, `require_full_rbf`, with the existing [raw-free fee](browser-reveal-fees.md) rules and positive u32 node versions. Current complete owned scans MUST re-evaluate the native dual-chain reveal policy, agreed outpoints and amounts, timelocks, UTC bounds, declared budgets and conservative sizes. The existing signature MUST be verified against the fresh native plan; its unsigned template, fee, payout and signature MUST remain identical. This operation MUST NOT request another signature or reassemble another private transaction. Historical taint alone MUST NOT bypass the initial dual-chain gate.

Both chain/mempool-inclusive UTXO hints MUST bind their owned current tips, exact signed output, amount, script, positive confirmations and expected node versions, with no spender. A required full-RBF hint MUST be `always`. These node observations MUST NOT substitute for complete block proofs or be treated as globally authoritative. Both fee budgets MUST pass current raw-free policy reads.

Approval has `operation=BROADCAST_REDEEM`, `action_id`, trade/agreement IDs, writer epoch/revision, checked secret-free `preparation`, local `policy` and dual `outpoints`. The request MUST be recursively immutable; it MUST NOT contain the preimage or actual private redeem witness. Only literal `true` in this live invocation permits progress. Approval MUST be cancellable and bounded by the read scope; a late answer MUST NOT revive it. Dual tip/UTC/outpoint and writer checks MUST run again after approval and before committing the attempt. Outpoint observations MUST remain identical across approval.

Before ANY remote request containing the real redeem raw, including `funding_preflight`, the runtime MUST atomically encrypt and persist an attempt and reread its exact committed revision. Remote preflight already exposes the preimage even if rejected, timed out, or never broadcast. The existing durable monotonic `secret_exposure_possible` flag MUST remain set. Approval and a historical queue are not durable-send evidence by themselves.

## Target-only protection after possible upload

`BrowserChainBackend.dispatchPrivateRedeem` is the runtime's target-reader transport helper, not an independent grant of wallet authority. Its caller MUST have independently validated the exact queue and enforce the authorization/persistence callback. It MUST own the second-chain snapshot, reconstruct a complete target outpoint scan, and bind amount, script, creation height, confirmations and lack of confirmed spend to the native risk assessment.

Before private preflight, the helper MUST invoke and await the runtime's full initial authorization/commit callback. After that callback's dual-chain scope has successfully closed, it MUST recheck target tip/time and reread the durable writer before uploading. No private request may precede this boundary.

After private preflight may have received the witness, the protective second-leg broadcast MUST use only current target-chain proof, UTXO, fee, time and local writer checks. First-chain tip advancement alone MUST NOT veto this protected action. This exception MUST NOT remove target-chain or local-authority gates and MUST NOT grant arbitrary recovery permission. A target tip change, unavailable UTXO, expired/rewound UTC, cancelled scope, insufficient fee, replaced writer or conflicting record MUST stop broadcast and retain the unresolved attempt.

The preflight response MUST have exactly `source`, `txid`, `wtxid`, `vsize`, `fee_sat`, `tip_hash`, `tip_height`, `tip_chainwork`, `requested_blocks`, `estimate`, `mempool_acceptance`, `funds_authorized`, `broadcast_authorized`. Source MUST be `core_policy_hint`, admission `allowed`, and authorization flags false. It MUST exactly match the queued transaction and owned tip. An estimate, when present, MUST be canonical positive integers within target and ceiling. Actual fee MUST cover ceiling-divided integer size/rate. Current mempool/relay/estimate floors MUST be reread after private preflight and before broadcast; a spike outside the approved budget MUST fail.

After those target checks the runtime MUST reread the exact committed attempt/revision once more. The helper MUST check cancellation, monotonic UTC, current snapshot freshness and writer synchronously immediately before the raw broadcast request. Reads and broadcast are not an atomic network operation; neither a local server hint nor this ordering guarantees confirmation.

## Journal records and delivery

Private material uses `first_redeem_attempt_<index>`, with contiguous canonical decimal indices 1 through at most 64. Each record has exactly:

- `format = purity-browser-first-redeem-attempt-v1`, `index`, `action_id`;
- `writer_epoch`, `base_revision`, `attempted_at_utc`;
- `preparation`, `policy`, `outpoints`, `first_fee_hint`.

The checked preparation follows the existing native signature/preparation schema. History MUST preserve the exact queued template/signature, signed agreement, funding/profile/amount bindings, false authority flags, current tip-bound hints, canonical UTC ordering, node/RBF requirements and recomputed fee summaries. Unknown fields, holes, changed bindings or indices MUST fail closed. The runtime MUST use the existing native historical exposure validator on a temporary reconstruction containing the stored fresh signature record to recheck its exact fields, template, sizing, ECDSA and preparation context/time. This temporary object MUST NOT be persisted as a new exposure marker, change the original exposure ID, or grant current risk authority. Risk records and dual outpoint collections MUST reject unknown fields and changed authority/identity flags. History is read-only audit evidence, not proof of current chain risk and not a fresh grant on recovery.

`runtime.first_redeem_deliveries` is a bounded contiguous prefix of attempts. Each element has exactly `index`, `observed_at_utc`, `result`, with observation UTC at least attempt UTC. Result is exactly `{state, txid}` for `accepted`/`unknown`, or `{state, txid, code}` for `rejected`; code MUST be a safe integer and txid MUST match the queue. Invalid/absent/uncertain broadcast responses MUST be reported as `unknown`, never as accepted. An unresolved attempt without its delivery record MUST require independently authorized recovery rather than a new ordinary dispatch.

Attempt persistence failure MUST prevent every raw upload. Any failure after attempting persistence MUST fence the current watcher. Delivery persistence failure MUST preserve the attempt and exposure flag and MUST NOT fabricate a response. Cold restore MUST validate lineage before chain I/O and stay recovery-only, with no automatic signer, preflight, broadcast or resend.

Neither delivery, admission, public secret knowledge, taint nor one observed confirmation MUST acknowledge the outbox, mark settlement, release inventory or create a completed-trade receipt. Those require their independent terminal evidence. JavaScript copies and browser shutdown/background behavior do not provide a secret-erasure or continuous-watch guarantee. Recovery reauthorization and Participant protective continuation remain separate work.
