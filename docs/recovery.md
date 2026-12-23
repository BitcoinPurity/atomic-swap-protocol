# Recovery guide

Start with the original wallet, trade, and chain. Record the trade ID, your role, which leg is affected, and the original funding outpoint or candidate transaction ID. Keep the encrypted backup and any original journal. Recovery depends on the operation that was recorded, the corresponding keys, and current chain evidence.

## Choose the right recovery source

| Source | What it restores | What to do next |
| --- | --- | --- |
| Original unlocked wallet or restarted agent | The original agreement, recorded approvals, candidates, and attempts still available locally | Reconcile the original operation and resume the supported action from that record. |
| Signet encrypted seed backup | Original Signet wallet identity and addresses on both chains | Verify that both restored addresses match. Use the original trade journal or a separate trade recovery bundle to review a swap. |
| Signet trade recovery bundle | An encrypted seed and trade journals in a read-only recovery copy | Review original candidates, recorded submissions, and current chain observations. |
| Browser regtest workspace or lineage backup | Original encrypted workspace, archives, and supported associated records | Import for read-only inspection. Use the applicable source verification and migration workflow for any eligible record. |
| Native regtest recovery package | The case state exported by the recovery CLI | Import into fresh journal and checkpoint paths, then inspect the original trade. |

Use the backup and key that belong to the same wallet. Keep keys and encrypted backups separately outside the browser. Active wallets and recovery copies can have different roles even when their addresses match.

## Public Signet wallet

In the source browser, open **Public Signet wallet** in the trading workbench and unlock the wallet. Enter the Signet backup key and select **I have stored these Signet keys separately**. Use **Download Signet Encrypted Backup** for wallet identity, or **Download Signet trade recovery bundle** for wallet identity and supported trade journals.

In a separate browser profile, open **Public Signet wallet** with the destination wallet locked. Enter the backup key and the unlock key you want for the restored wallet, then select **I have stored these Signet keys separately**. Select the seed file under **Encrypted Signet backup file** and choose **Restore Signet Wallet**, or select the trade file under **Signet trade recovery bundle** and choose **Restore Signet transaction log**. Import authenticates the file and checks the wallet identity and both network anchors. Choose a clean destination if the same wallet is already present.

The Signet trade recovery bundle supports up to 4,096 journal rows and 32 MiB of plaintext, including the seed. The encoded file is larger. For a bundle beyond an older client's limit, use a compatible client that can open the complete file. The restored trade copy supports read-only review of the transaction log and current chain state. Any supported submission of an original signed candidate has its own checks and approval. See the [Signet acceptance runbook](signet-manual-acceptance.md) and [Signet wallet history contract](../specs/local-wallet/signet-wallet-history-v1.md).

## Resume the original operation

Keep the original agreement, signed bytes, and deadlines in view when handling a read or dispatch failure.

1. **Read interrupted.** Restore connectivity and refresh the original chain observation. Use the supported observation-resume action if the wallet offers it. A reorg, invalid evidence, or a spent output requires its own reconciliation.
2. **Signing outcome unknown.** Open the saved signing intent. Use the original result if the supported recovery path can verify it. An Electrum lookup cannot establish whether a local signature was produced.
3. **Submission outcome unknown.** Look up the original transaction on the correct chain. Check the exact transaction identity and the spend status of the relevant inputs or contract output. If the mempool lookup returns no transaction, also check chain inclusion and current spend evidence. Only retry through the supported original-operation path after its checks and applicable approval.
4. **Inclusion changed.** Recheck the funding and spend at the current tip. If a confirmation was removed, reconcile the resulting state under the original agreement before proceeding. Review conflicting spends or replacements against their original transaction family.

Relay acknowledgments, Electrum submission responses, mempool observations, confirmations, and settlement are separate records. Use the applicable [chain access contract](api-contract.md#electrum-chain-state-migration) and [settlement rules](../specs/common/settlement.md) to interpret them.

## Refund an eligible HTLC

Identify the original funding outpoint on the correct chain. Verify the amount, script, and current spend status. The refund transaction needs `nLockTime` at or above the agreed contract locktime and a nonfinal input sequence. The chain tip's median-time-past must be strictly greater than that transaction's `nLockTime` for next-block finality. Equality still requires waiting.

In the original wallet, review the candidate, its destination, amount, and fee before authorizing signing and submission as offered by the workflow. Reconcile the attempt using the original transaction ID and observe confirmation. Both legs have their own refund conditions. See the [refund and settlement rules](../specs/common/settlement.md) and the [Signet walk-through](signet-manual-acceptance.md).

## Browser regtest workspace recovery

Open **Restore workspace and migration backup** in the trading workbench. Import the encrypted file with the required original keys. Open the stored backup using its file ID and review its history before selecting an order or taker session. Confirm the source wallet, profiles, and original records for that selection. Import stores the authenticated backup in a separate quarantine area for review. Any supported migration, transaction action, or wallet installation has its own verification and approval step.

Use **Download exact original file** when preserving the authenticated input. Use the current complete backup export to capture supported current lineage and associated recovery records. Compatible v1 and v2 workspaces remain readable, and the v3 export preserves the original record identity. See the [workspace contract](../specs/local-wallet/recovery-workspace-v1.md), [v3 format](../specs/local-wallet/recovery-flat-bundle-v3.md), and [browser integration rules](../specs/local-wallet/recovery-flat-bundle-integration-v3.md).

## Native regtest recovery

Build the one-shot CLI and invoke it with a configuration file.

~~~sh
cargo build --locked -p purity-swap-runtime --bin purity_swap_regtest_recovery
target/debug/purity_swap_regtest_recovery --config /absolute/path/to/recovery-config.json
~~~

Use `inspect` to identify the original case and `export` to create its encrypted recovery package. For `import`, use fresh journal and checkpoint paths. Keep an interrupted target for diagnosis and choose fresh paths for a retry. Stop other writers to the same original journal before taking it over. Use private directories and separate key files for the journal, backup, and authorized signing operations.

For current-chain `review` or `authorize`, configure the Electrum service and runtime profile for each chain. Review the original trade and current context. The applicable funds actions still require their own authorization. See the [regtest recovery CLI guide](regtest-recovery-cli.md) for configuration, approval input, and supported emergency actions.

### Keyed journal rows

A writer that opens a journal created before keyed rows migrates it in the same transaction as the writer takeover: it replaces each trade and outbox identifier with its row key, stores the sealed identifier and replaces the key check. Binaries that predate keyed rows then refuse the journal. The external checkpoint digest is computed over the real identifiers, so the migration does not change it. Read-only inspection requires a migrated journal.

### Releasing an interrupted guarded commit

A guarded commit records the next digest in the external checkpoint store before SQLite commits. If the process stops between the two, the database still equals the previous digest and every guarded open is refused, because a restored older copy of the database looks the same. Only an operator can tell the two cases apart.

1. Run `purity_swap_regtest_recovery` with `{"operation":"release_interrupted_commit"}`. It reports the `previous` and `pending_next` digests and changes nothing.
2. Check both chains for every transaction of the trade. Continue only if nothing appears that the journal at `previous` does not already record.
3. Run it again with `{"operation":"release_interrupted_commit","pending_next":"<digest>"}`. The release requires the journal key, a database still equal to `previous` and the exact pending digest, and then aborts only that pending checkpoint.
