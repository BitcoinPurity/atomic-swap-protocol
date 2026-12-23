# Local regtest restore CLI

Isolation protection converter add `emergency_first_redeem_refund_replacement_dispatch`: local `trade_id`, existing single nodes `chain`, JSON u64 `max_fee_sat` and `min_fee_increment_sat`. Not accept key, secret, address or original transaction. New nonce/domain approvals do not grant ordinary restoration/stocking/resigning authority. Default Dispatch to keep only observing conflicts. For the list of norms and ratifications, see [The rules of separation protection and exchange](../specs/swap/v1/emergency-first-redeem.md). Acceptance and acceptance of the actual node of this item is pending.

Refunds to replace the three orders were verified on a Quadripartite basis for actual CLI and independent verification, with an incremental inspection and remaining door closures [Task index](tasks/README.md).

Participant Single-chain emergency exchange of independent orders that are entered below, as shown below.[Normative](../specs/swap/v1/emergency-first-redeem.md). Reverse real. CLI The denial of scenes and the corresponding checks have been passed.[Task index](tasks/README.md).

`cargo build -p purity-swap-runtime --locked --bin purity_swap_regtest_recovery`

Run `target/debug/purity_swap_regtest_recovery --config /absolute/config.json`. This is BTC1/BTC local one-time tool for regtest. This increment has completed the actual CLI both parties to basic processes and reject scenery acceptances. Non-broadcasting of five basic orders, non-release of inventory and no restoration of new order rights. Single-chain emergency refunds are ordered independently below, not to replace external signer or complete emergency restoration.

Every operation will get a new guarded journal. Stop using the old agent of the same journal first. Journal and checkpoint must be placed in their respective private directory (catalogue access not open to group/other). Checkpoint independent medium/rollback protection provided by users, two different filenames not proving it is in an independent malfunction field.

Configure strictly reject unknown/repeated fields. Paths shall be absolute, directed to normal files. Symbolic link, same path or the same inode of existing files are rejected. Journal key, Backup key and signature key are separate 32 bytes original files with permissions such as `0600`. Do not write to JSON, command line, web page or replay. Backup package contains only version/trade_id/ciphertext containing the necessary secrets, original candidates and history but allows only encrypted drops. CLI stdout only exports no secret summary or review, and not broadcastable original signed transaction, specified state or key.

Common configuration:

```json
{
  "config_version": "1",
  "journal_path": "/private/swap/journal.sqlite",
  "checkpoint_path": "/independent/private/swap/checkpoint.sqlite",
  "journal_key_path": "/private/keys/journal.key",
  "command": {"operation": "inspect", "trade_id": "<trade_id>"}
}
```

`export` Used already journal/checkpoint. The text of the article should read:

```json
{
  "operation": "export",
  "trade_id": "<trade_id>",
  "backup_key_path": "/private/keys/backup.key",
  "package_path": "/private/backups/new-package.json"
}
```

Target packages must not exist. Finish the target catalogue first. `0600` Private temporary secret and sync, then release final file name without overlay, sync parent directory. Writing breaks may leave temporary files, but not half-written packages as final. Could retry with the same configuration after verifying that the final path does not exist. The synchronisation of directories after release may have left the complete final package, but must be verified first and not automatically overwrite or clean. When the old package is not covered by the source journal.

`import` Requires that the configurationjournal/checkpoint is completely new and does not exist `-wal`/ `-shm`/ `-journal` legacy files. Command:

```json
{
  "operation": "import",
  "backup_key_path": "/private/keys/backup.key",
  "package_path": "/private/backups/new-package.json"
}
```

Local package with a stand-alone three field typed JSON parsing, rejecting unknown/repeated fields. Secret upper limit 8 MiB, for which file upper limit added 4096 bytes, without and without easing the upper limit of network events 32 KiB. Cyclical checkout package first. Bad package or error: no new target file. Create later guarded journal and checkpoint and import. Unix New Files Use `0600` (mask can further tighten) when created, without relying on the chmod after initialization. Existing files do not overwrite or automatically change permissions. Disk failure may leave an unfinished target, tools will not be covered or automatically cleaned. Successfully enter only recovery_only, active outbox is empty. `inspect` Returning revisions, isolation, possible exposure, authorized and pending numbers cannot prove final.

Keep original backup and failed target after import has been interrupted. Same Import configuration will reject the target. Use another pair of new paths when re-import is required. Normal inspect before import submission may report transaction non-existent. Checkpoint prepare and normal inspect refuses to disagree and maintains the same. Normal effect after checkpoint has been completed recovery_only / Empty activity outbox. Do not extrapolate import completed or restored broadcast permissions by exit code. The actual four windows are available for acceptance and inspection.

Test Features Only `regtest-fault-injection` Accept Top Level `public_regtest_import_fault`:  `phase` Yes `before_prepare`  /  `after_prepare`  /  `after_state_commit`  /  `after_finish` One of them, `trade_id` To exact lowercase 64 hex,  `package_sha256` Bytes for original package file SHA256 (including end of document) LF). Only public fixure journal key 41 / 42 with backkey 57 / 59 available. Allow Import only, do not create targets when binding failed. Default build reject this field. No access for approval, broadcast or stockpile release.

The same test feature accepts the top layer `public_regtest_initialization_fault` with the same `trade_id`/ `package_sha256` binding and public fixure key limitations. Allow Import only, not to configure with `public_regtest_import_fault`. Default build reject this field. `phase` seven values in order `before_checkpoint_open`  /  `after_checkpoint_file_create`  /  `after_checkpoint_open`  /  `after_journal_file_create`  /  `before_initial_cas`  /  `after_initial_cas`  /  `after_guard_create`, the actual process exit code is 101 – 107. These test portals don't add funding privileges.

After initialization interruption, retry Import after removing test fields if neither journal/checkpoint nor its sidecar exists. When any target is created, the failed target must be preserved and a whole new pair of paths must be used. Uninitialized files or missing initial checkpoints can not be reopened by normal. Initial CAS completed empty shell, although it can be taken over by inspect Writer, only reported that transactions did not exist, no inventory or outbox. Seven points cover only the listed documents/guard boundaries and do not represent all SQLite internal operations, power outages or co-takings that have been accepted.

Test feature accepts top layer `public_regtest_writer_fault` only for inspect that accurately matches `trade_id` and cannot be configured at the same time as other recovery malfunction fields. Fields are `phase`, lowercase 64 hex `trade_id` and `checkpoint_digest`. The latter is a logic with external checkpoint: sialed journal/outbox digest, not SQLite file bytes Hashi. Only release journal key is allowed 41  /  42. Read-only prechecks must find and successfully decrypt the transaction, with checkpoint in place, consistent with summary and no corrections. Default build reject this field. Four phasies with exit codes `before_prepare`/ 81, `after_prepare`/ 83, `after_state_commit`/ 82, `after_finish`/ 84. Injection is armed only when started with the receiver, not for post-Inspect status operations, without additional approval, signature or out-of-pocket permission.

Only the prepared status of the writer epoch changes follows existing rules: normal re-checking of accurate summary allows abort to obtain new writ without submitting the takeover or completing checkpoint that has been submitted for takeover and then get new writer. The transaction/outbox updated prepared-but-not-committed does not enjoy this exception, and still refuses conservatively. The old summary of the test configuration is invalid after taking over and cannot be reused. The summary binds only to test the field, not to authorize funding. See the current acceptance range.

Only test characteristics may provide `public_regtest_writer_fault` with an optional `pause`: `fault_id` for lowercase 64 hex. `marker_path` / `continue_path` is an absolute path under the same private directory as journal, with no alias and not yet available. Reach specified checkpoint border first 0600 Create full tag and output `fixture_writer_pause` At most. 20 sec. Continuing file must be a private ordinary file with exact content equal to `{operation:"writer_takeover",phase,trade_id,checkpoint_digest,fault_id}` in the tag. Error, malformation or non-private content rejected, not output exit successful tag. Continue correctly and exit as usual. Control File Save, Unable to Reuse Path. Waiting is not a financial clearance or production operation.

Another independent Inspect process can be configured `public_regtest_writer_probe`, containing matching `trade_id`, current `checkpoint_digest` and accurate `pending_checkpoint` (null or `[previous,next]`, lowercase 64 hex. It must be equal to the current, next. Only release key 41/ 42 is allowed, not shared with any recovery field. Read binding only and check, call guarded before opening output `fixture_writer_open_ready`. Marks only prove arrival at the call border, not successful takeover. Default build reject this field. Watch the second process while the first process is not complete. Process 1 is complete checkpoint, but process 2 is allowed to take over when it is not returned. Actual cross-receiving and acceptance of four windows. Other writer/CAS and ongoing angent funding scenarios still need to be separately verified.

`review` / `authorize` command needs trade_id, rol (`Initiator` / `Participant` and chains:

```json
{
  "operation": "authorize",
  "trade_id": "<trade_id>",
  "role": "Initiator",
  "identity_key_path": "/private/keys/identity.key",
  "first_key_path": "/private/keys/first-branch.key",
  "second_key_path": "/private/keys/second-branch.key",
  "chains": {
    "base_asset_profile_path": "/profiles/BTC1.json",
    "quote_asset_profile_path": "/profiles/BTC.json",
    "max_blocks": 128,
    "purity": {
      "electrum_url": "tcp://127.0.0.1:50001",
      "profile_path": "/profiles/purity-regtest.json"
    },
    "bitcoin": {
      "electrum_url": "tcp://127.0.0.1:51001",
      "profile_path": "/profiles/bitcoin-regtest.json"
    }
  }
}
```

Eectrum addresses and independent approvals for each of the two chains. Express `tcp://` accept only ringback addresses, with remote connection used `ssl://`. `max_blocks` Filling 1 – 128. Electrum, look at the current chain tip by script history and read it out. Watch Start, Last chain tip and Related Transaction Location. We can't approve until we have the evidence in both chains. `base=BTC1`,  `quote=BTC` It's a contract. `first`,  `second` Order from signed agreement.

First key for Initiator is the first leg, second key is the second leg. Participant first key is the first leg, second key is the second leg. I'm a signed personal order. Three software signatures key must be different and not repeated journal key, signature only for review summary, not for preimage.

`review` These three key fields are not required, only the diagnostic summary is returned. Process exit/reopen review cannot be reused. `authorize` Output one line awaiting_approval, current review/context and flush. User check chain identity, amount, candidate, time and risk, and submit a line at stdin:

```json
{"approve":true,"context":"<64-character digest printed by this process>"}
```

Approved input caps 1024 bytes, reject unknown/repeated fields. Refusal, EOF, 30 seconds of time overrun or error context not to sign control certificate and not release. After explicit approval, make three locally controlled signatures and then...[Restoration of the norms of authority](../specs/swap/v1/recovery-authorization.md) The specified library retrieves double-chain evidence, checks the Writer/ Revision/ 30 seconds window and CAS. Competition rejected, no automatic retest approval.

Only certified original funding candidates will be reinstated for successful authorization. Saved ABORT, risk, exposure and all history uncleaned. Base order not to call funds. Reconfigure [Unified Agent](regtest-agent.md) At this time, the funds still require independent current permission to move. Could not copy old order_negotiation to resume new transactions or old inventory. Complete malfunction matrix, in quarantine replacement/cancellation, external signer and independent security gate still to be completed.

## Single-chain emergency refund order

Keep `recovery_only` of these three entry points, without opening new transactions and releasing inventory. Two chains and two assets are still subject to user approval. Normal `emergency_refund_review`, `emergency_refund_prepare`, `emergency_refund_dispatch` using `electrum_url` of the chain in which the contract is located to check the original contract, the expiry time and the candidate ' s standing locally and submit it independently. Reconciles the original transaction when responding to unknown transactions, and independent approval is required for subsequent operations. The configuration of replacement and other emergency orders is provided in the respective sections.

```json
{
  "base_asset_profile_path": "/profiles/BTC1.json",
  "quote_asset_profile_path": "/profiles/BTC.json",
  "purity_profile_path": "/profiles/purity-regtest.json",
  "bitcoin_profile_path": "/profiles/bitcoin-regtest.json",
  "electrum_url": "tcp://127.0.0.1:50001"
}
```

This chain is exported by the signed clause, READY role and freezing of funds, which users may not rewrite by giving another role, leg, address or outpoint. Electrum addresses must provide the chain. Path/document independence, private key and mainnet rejection rules follow base commands.

- `emergency_refund_review`: Compand contains trade_id, chain, fee_sat, max_fee_sat. Only observe and output the current time review/context, do not sign or broadcast.
- `emergency_refund_prepare`: same field plus refund_key_path (Private ownership of my refund branch) 32 Bytes ECDSA key). Fee_sat/max_fee_sat Use local JSON positive integers, fee_sat ≤ max_fee_sat. Still subject to the cap, minimum net and strict MTP door-barrel. Show the review/context of unsigned texture, 30 explicitly authorized in seconds to execute signature, sign and encrypt saving along the library. Returns staged or not_approved. Ready to stop broadcasting?
- `emergency_refund_dispatch`: only trade_id, chain, max_fee_sat, unkey and fee_sat. Read the candidate again, observe the current chain and display new reviews and request approval when it is not expensive and mature. Review includes the operation, 32 bytes random approval_nonce, max_fee_sat and candidate observations from libraries, context=`TaggedHash("Purity/LocalEmergencyDispatch/v1", JCS(review))`. Regenerated per process. Old reviews cannot be reused across processes. Only the order can be called for emergency refund. If the original is spent, return to watch and do not ask for broadcast permission.

Both prepare and distribute with the same line `{approve,context}` confirmation. Refusal, EOF timeout and error quotient does not produce corresponding actions. Change Writer/ Chain Tip or Expiry Review Again Denied by Library, Do Not Auto Retry. Openly exported unsigned txid and chain watch without private keys, explicit journal, secret or broadcastable original signed transaction. `inspect` of emergency_refund_count is only the number of candidates and does not mean final or stockpile release.

The failure of the dispatch, unknown outcome or process exit to re-open the original candidate cannot be considered as a failure of the order. Encryption Restore Packages Keep Full Candidates. Once the two chains are reusable, complete restoration authorization can be executed using review/authorize above. Review of the current chain status and summary of original transactions with all emergency refund candidates. Successfully retain original emergency_refunds and add normal refund_attempts projection to the atomic and outbox. Import again/ Authorise accurate weighting. The authorization itself does not broadcast, re-sign, remove suspensions or release inventory. The general refunder is then re-apply the candidate under independent current permission, and the original transaction that has been entered/confirmed is observed only. The mempool replacement/cancellation, automatic movement and complete malfunction matrix in isolation still require follow-up.

## Participant Single Chain Emergency Exchange

Participant for restoration of isolation. Second-chain open secrets were observed and kept in encryption by real exchange, first-chain HTLC confirmed and currently unexpenseed. The first chain selected by the connect operator. Roles, output locations and collection scripts are taken from original contracts and READY.

Follow the `chain` structure of emergency refunds and top-level local configuration, calling in turn:

```json
{
  "operation": "emergency_first_redeem_prepare",
  "trade_id": "<stored trade id>",
  "chain": {
    "base_asset_profile_path": "/private/swap/btc1-asset.json",
    "quote_asset_profile_path": "/private/swap/btc-asset.json",
    "purity_profile_path": "/private/swap/purity-chain.json",
    "bitcoin_profile_path": "/private/swap/btc-chain.json",
    "electrum_url": "tcp://127.0.0.1:50001"
  },
  "redeem_key_path": "/private/swap/participant-first-redeem.key",
  "fee_sat": 300,
  "max_fee_sat": 1000
}
```

`emergency_first_redeem_review` Use the same fees and chain, but remove redeem_key_path. Show only that the current review is subject to approval of preparation without going through process. `emergency_first_redeem_prepare` Obtain accurate contact confirmation in the current 30 second approval window, only sign and encrypt the candidate. `emergency_first_redeem_dispatch` Remove redeem_key_path with fee_sat. Retain max_fee_sat and broadcast the original candidate only after a new random nonce/context review has been confirmed.

A pool/confirmation of expenses is available for observation only, no further radio approvals are being requested. `emergency_first_redeem_staged` of stdout only indicates that urgent review is in place, not the closing of the settlement. Preparation or dispatch of a refusal to re-sign or release inventory. Encrypt import again to continue recovery_only and use the same candidate. Full reauthorization after recovery of the second chain is still a separate process. Refunds in isolation are replaced below. Exchange replacement, cancellation and complete malfunction matrix not completed.


## Refunds in isolation replacement

Three separate commands are `emergency_refund_replacement_review`, `emergency_refund_replacement_prepare` and `emergency_refund_replacement_dispatch`. Use Eectrum configuration of your own chain. Roles, chains and refunds are derived from contracting and own READY.

review/prepare Must provide `fee_sat`, `max_fee_sat`, `min_fee_increment_sat`, all positive JSON u64 at no more than cap. Only prepare is available `refund_key_path`. Dispatch only cap/minimum, not acceptee or signkey. Configuration Example:

```json
{
  "operation": "emergency_refund_replacement_prepare",
  "trade_id": "<signed trade id>",
  "chain": "<same EmergencyChainConfig object as above>",
  "fee_sat": 800,
  "max_fee_sat": 1000,
  "min_fee_increment_sat": 100,
  "refund_key_path": "/private/keys/refund.key"
}
```

`chain` Bitlines must be replaced with the above-mentioned configuration object. Now, review, get rid of it. refund_key_path. Dispatch, and then remove it. fee_sat. Review not to sign, prepare to encrypt only candidate after approval and not broadcast. Replace dispatch with a separate domain and bind the current public distribution of libraries at random, cap/minimum. Both preparation and dispatch require clear approval to match the context in 30 seconds. Wrong contact, old approval, rejection, EOF, timeout and review of changes not signed/not issued. Accurate domain/schema See [Normative](../specs/swap/v1/emergency-recovery.md).

Eectrum confirms that HTLC may still take time before independently approving the price increases and continues to demand forward movement and minimum increments.]. Conflict refunds of the pool are suspended, and full future generations ' charter fees and full-RBF status cannot be reconciled with Electrum. Encrypt import to keep all candidates and isolations. Only results are reported when this candidate is observed or confirmed.


## Quarantine Funding Cancel

`emergency_funding_cancel_review`, `emergency_funding_cancel_prepare`, `emergency_funding_cancel_dispatch` Use the eectrum configuration of their chain. My legs are fixed by signed terms with local READY. It's a certified ABORT or it's time for the current leg. The transaction may be cancelled if the original contribution is not observed by the service and all original entries are confirmed, the amount matched with the script is still available. Full door-bar and review bytes [Normative](../specs/swap/v1/emergency-funding-cancel.md).

Ready for example:

```json
{
  "operation": "emergency_funding_cancel_prepare",
  "trade_id": "<trade_id>",
  "chain": {
    "base_asset_profile_path": "/profiles/BTC1.json",
    "quote_asset_profile_path": "/profiles/BTC.json",
    "purity_profile_path": "/profiles/purity-regtest.json",
    "bitcoin_profile_path": "/profiles/bitcoin-regtest.json",
    "electrum_url": "tcp://127.0.0.1:50001"
  },
  "fee_sat": 6000,
  "max_fee_sat": 10000,
  "min_fee_increment_sat": 1000,
  "return_script_pubkey": "<44 lowercase hex characters for an original owned P2WPKH input script>",
  "input_key_paths": ["/private/keys/original-input.key"]
}
```

Replace path, personal chain Eectrum address with script to actual configuration. `review` Remove `input_key_paths` and change the operator name, only output for current review. Prepares to use 1 - 16 different private key files, select keys by typed script and sign multiple inputs with the same key. Returning scripts must be the original input, with fees and minimum increments checked against the original candidate and local ceiling. Only encrypted candidate after approval is prepared.

`dispatch` Keep Only `operation`,  `trade_id`,  `chain`,  `max_fee_sat`,  `min_fee_increment_sat`. Local review of the original candidate is required for current broadcast. The original funding or withdrawal of the pool or confirmation, and in case of unknown conflict, only observation. If service returns an unknown receipt, follow-up on the original candidate. Output contains only public results and transactions ID.

Two encrypted re-imports still keep the original candidate with recovery_only, active outbox as zero. Continue monitoring the original after canceling confirmation. Reorganization leads to the use of an independent HTLC refund process when the original funding is confirmed late, without creating cancellation. The initial three orders do not create new fee replacements in isolation. Replace with the following independent command. Auto-restoration of movement control and inventory terminal still not provided.


## Insulated funding Cancel fee replacement

`emergency_funding_cancel_replacement_review`, `emergency_funding_cancel_replacement_prepare`, `emergency_funding_cancel_replacement_dispatch` Use its chain-based configuration of Electrum to require a certified personal initial candidate to be removed. Replace the initial `prepare` example above with `emergency_funding_cancel_replacement_prepare`, delete `return_script_pubkey` and fill in new fees, fee caps and minimum increments. `review` Delete `input_key_paths` and change operator name. Prepare to encrypt the additional candidate and approval records after independent approval.

Dispatch only retains operations, trade_id, chain, max_fee_sat, min_fee_increment_sat. Each approval of a new random nonce and current replacement candidate. Eectrum must confirm that all original inputs are still available for signature or distribution. When any conflict has been detected, only observation is made.

Protection exchange replacements rely on refunds of the counterparty entering the pool will be withdrawn by `electrum_conflict_policy` before CLI write permissions are restored. This operation requires a complete future-generation package fee and full-RBF state that Electrum cannot report.

summary. emergency_funding_cancel_replacement_count Only certified approvals reported. Common service status name does not authorize initial entry replacement. Distinguishing permissions between independently configured kind. Stdout private key, secret, state or signed raw. Encrypt import again to keep the full generic candidate spectrum, initial/replace approval, recovery_only with zero action outbox. Compatibility with the ordinary history of not having an emergency initial approval. Canceling old funding late confirmation of maturity of independence HTLC refunds. No automatic reauthorization or release of inventory. Accurate fields and approval summaries only [Normative](../specs/swap/v1/emergency-funding-cancel.md) Definitions.

## Emergency CLI acceptance of current build

Five emergency CLI modes of test kit `emergency_refund.py` support for visible `--recovery-cli` and `--helper-dir`, and can retain private failure traps. These are the bind parameters, not the production of CLI configuration fields. Default allocation and funding authority unchanged. I'll see you in four groups. The remaining 14 groups and all 20 orders are now at the evidentiary boundary.. Approval, preparation, issuance and follow-up inspection. Open projection does not contain protective exchange secrets, Witss. It takes a run-back of private gear to re-establish the full trade certificate.
