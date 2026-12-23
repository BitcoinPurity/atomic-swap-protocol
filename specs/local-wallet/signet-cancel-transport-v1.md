# Signet funding cancellation transport v1

This contract covers transport for an original, locally authorized Signet funding cancellation. Candidate eligibility and journal transitions follow the [wallet cancellation rules](signet-wallet-funding-cancel-v1.md) and [dispatch contract](signet-wallet-cancel-dispatch-v1.md).

## Current Electrum transport

`BrowserSignetReader.broadcastFundingCancel` uses the reader's current snapshot and the preset Electrum endpoint for its chain. It takes the signed funding request, a durable before-broadcast hook, and a live approval guard. It checks the original raw transaction, txid, wtxid, size and fee, and refreshes the chain observation before transmission. The wallet must approve the exact candidate and persist the attempt before the reader sends the signed bytes. A rejected hook, cancellation, or changed authorization stops submission before upload.

The same-origin gateway accepts `POST /electrum/signet/broadcast` with `chain`, `txid`, `raw`, `height`, and `tip_hash`. A matching txid is a submission receipt. The wallet reconciles ambiguous results against the original cancellation before any further action. See the [gateway contract](../../docs/api-contract.md#public-signet-browser-gateway).

`BrowserSignetReader.getFundingCancelMempoolHint` reads the original transaction and checks its position using the preset source. It returns `signet_public_funding_cancel_mempool_hint` with the observed witness ID when the service sees the transaction in its mempool. It returns `mempool_sequence: null` and false funds and broadcast permissions. Confirmation, the original HTLC's state, and inventory changes have separate evidence requirements.

The Electrum path uses local review before upload. The reader's legacy preflight method and its node-wide package policy method report the capability as unavailable. Any replacement requiring that evidence stays gated.

## Historical Core records

Historical journals can contain `signet_core_funding_cancel_policy_hint`, `signet_core_funding_cancel_submission`, and `signet_core_funding_cancel_mempool_hint` records. These describe the legacy service's admission check, original-byte submission, and mempool observation under the original tip and approval. They remain input to history verification and reconciliation. Current Electrum submission uses the identity and durable-attempt checks above. The [legacy wallet record contracts](signet-wallet-cancel-dispatch-v1.md) govern interpretation of retained records.
