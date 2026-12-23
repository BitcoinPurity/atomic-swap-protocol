# Two-profile Signet demo runbook

This runbook uses Bitcoin Core Signet and Bitcoin Purity Signet test coins. The demo uses the preset Electrum service for each chain through the local web gateway. It does not cover mainnet.

| Profile | Role | Pays | Receives |
| --- | --- | --- | --- |
| Window A | Maker and Initiator | 0.00005 BTC1 on Bitcoin Purity Signet | 7,500 sats on Bitcoin Core Signet |
| Window B | Taker and Participant | 7,500 sats on Bitcoin Core Signet | 0.00005 BTC1 on Bitcoin Purity Signet |

## Start and fund the wallets

Build the WASM and browser artifacts, then start the web server using the [development guide](development.md#start-the-local-app). The demo uses `wss://relay.bitcoinpurity.org` by default.

~~~sh
curl --fail --silent --show-error -H 'Sec-Fetch-Site: same-origin' http://127.0.0.1:8080/electrum/signet/tips
~~~

1. In window A, open the [maker demo](http://127.0.0.1:8080/trading.html?demo=maker). Use **Wallet** to create or unlock a Signet wallet.
2. Use a separate browser profile for window B. Set up a separate **Public Signet wallet** in the [trading workbench](http://127.0.0.1:8080/trading.html). Open the full taker invitation in this same profile once A publishes the order.
3. Prepare confirmed test outputs for the corresponding wallet and chain, including fees and any required coin selection reserve. The demo requires at least two confirmations on funding inputs, plus all other applicable input checks. Check the chain before sending test coins because both wallets display `tb1` addresses.
4. Keep both wallet unlock keys, backup keys, and encrypted files separately. Use **Query confirmed balances** to review wallet funds. The demo's chain status shows whether the gateway can read both services.

## Negotiate and prepare

1. In A's **Orders** tab, select **Publish demo order** and approve the signed 0.00005 BTC1 offer for 7,500 sats.
2. Select **Copy invite link** and open the complete link in B's profile. The link includes `?demo=taker#order=<order-id>`. B verifies the order and selects **Confirm TAKE**. Review and approve the original TAKE.
3. In A, use **Accept and confirm order** for B's TAKE. When there is more than one eligible request, select the intended TAKE before accepting.
4. In B, select **Confirm swap** for the received ACCEPT. Check the bound terms. A and B keep their wallets unlocked while **Prepare** registers the original watch and exchanges READY.
5. If a relay result is uncertain, use **Advanced settings and history** in the relevant tab to inspect the original delivery. Resume from the existing record and deadline.

## Fund both legs

| Step | Operator action | Evidence for the next step |
| --- | --- | --- |
| Bitcoin Purity first leg | A opens **Fund**, selects **Confirm funding**, reviews the chain, amount, fees, change, refund time, transaction identity and service, and approves the transaction. A signs and sends the original funding notice. | B receives the notice and verifies the agreed Bitcoin Purity HTLC with at least 4 confirmations. |
| Bitcoin Core second leg | B selects **Confirm funding** and approves the original Bitcoin Core funding. B signs and sends its original funding notice. | A receives the notice and verifies the agreed Bitcoin Core HTLC with at least 1 confirmation. |

Use **Refresh chain progress** as needed. The funding approval in the live demo covers signing and submitting the exact displayed funding transaction. Use **Verify and sign the Signet fund notification**, then **Send Signet Funding Notifications**. The other wallet uses **Receiving counterparty Signet funds notification**. Use **Read Signet funding history** under **Advanced settings and history** to inspect the original candidate and any recorded attempts.

For new demo contracts the deadlines are 120 minutes for first funding, 150 minutes for second funding, and 159 minutes for reveal, measured from the signed TAKE. Resuming a swap preserves its original terms and READY expiry. If signing or submission is uncertain, follow the [original-operation recovery steps](recovery.md#resume-the-original-operation).

## Redeem both legs

1. Once both original funding observations meet their thresholds, A opens **Redeem** for the Bitcoin Core leg. Use **Sign Signet First Exchange** and **Authorized conversion of assembly** as the panel enables them. Check the exact candidate and approve **Broadcast Signet First Exchange**.
2. In B, select **Verify the second leg and assemble the redemption**. The original matching Bitcoin Core mempool spend can provide the verified preimage before its first confirmation. Review the assembled Bitcoin Purity transaction and approve **Broadcast Signet Follow-up Exchange**.
3. Open **Progress** and use **Refresh chain progress** to check both redemptions. Select **Verify both redemptions** when available. A new demo requires **4 Bitcoin Purity confirmations and 2 Bitcoin Core confirmations** for this settlement check. Record both funding outpoints and exact spend identities.

## Exercise funded recovery and refunds

Use a new demo trade for this branch. After both funding transactions meet their confirmation thresholds, retain the original funding and refund parameters and export each wallet's **Download Signet trade recovery bundle** from the wallet panel.

1. In a fresh profile, open the workbench's **Public Signet wallet**. Provide the original backup key and a destination unlock key. Select the **Signet trade recovery bundle** file, confirm that the keys are stored separately, and select **Restore Signet transaction log**.
2. Verify both addresses against the source wallet. Review the original transaction identities and saved attempts. The copy exposes read-only history and chain review. See the [recovery guide](recovery.md#public-signet-wallet).
3. In each original wallet, open **Refund** once its own leg is eligible. Check the actual outpoint and current spend state. Chain median-time-past must be strictly greater than the refund transaction's `nLockTime`. Review the destination, net amount, and fee, then approve signing and broadcasting through their own controls.
4. Reconcile both original refunds against current chain observations. Record spend txid, wtxid, confirmation height, confirmations and parent-block MTP for each leg. The two legs can mature and confirm at different times.

## Read-only verification and acceptance record

The independent verifier uses the local Electrum gateway and the Node WASM build. It checks the original agreement and both authenticated funding notices. Prepare a local `confirmation.json` with these fields.

| Field | Value |
| --- | --- |
| `trade_id` | Original trade ID |
| `outcome` | `funded`, `redeem`, or `refund` |
| `context` | Original context object containing `order`, `take`, `accept`, `asset_limits`, and `now_utc` |
| `legs.first` and `legs.second` | Original `chain`, `creation_height`, `funding_wtxid`, and signed inner `notice` |
| `legs.first.spend` and `legs.second.spend` | `txid` and `wtxid` of the matching spend for `redeem` or `refund`. Omit both spend objects for `funded`. |

Run from the repository root with `signet_evidence_dir` set to the private directory containing the manifest.

~~~sh
node tools/signet-public-readiness.mjs --confirm "$signet_evidence_dir" \
  "$signet_evidence_dir/confirmation.json" > "$signet_evidence_dir/confirmation-report.json"
~~~

Record the source commit, browser versions, UTC times, services, public order ID, trade ID, roles, and observed outcome. Omit keys, unbroadcast transaction material and private envelopes.

| Leg | Funding outpoint and wtxid | Funding height and confirmations | Spend txid and wtxid | Spend height and confirmations | Refund locktime and parent MTP |
| --- | --- | --- | --- | --- | --- |
| Bitcoin Purity first leg | | | | | |
| Bitcoin Core second leg | | | | | |

[TASK-013](tasks/TASK-013.md) records historical public Signet acceptance. [TASK-014](tasks/TASK-014.md) tracks the fixed live demo.
