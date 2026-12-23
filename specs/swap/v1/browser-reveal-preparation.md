# Browser first-reveal preparation (experimental regtest)

This local API extends the browser implementation; it does not change frozen wire messages or authorize secret exposure. The native swap protocol remains authoritative for settlement semantics.

## Owned proof and signer boundary

`BrowserRevealPlan(context_json, local_author_pubkey, risk_request_json, spend_request_json, first_scan, second_scan)` MUST consume completed native `BrowserOutpointScan` instances, not caller-supplied risk summaries. It MUST execute the existing dual-chain reveal risk checks against the exact signed FUNDING_NOTICE/READY pair, both confirmed HTLC outpoints, chainwork, confirmation counts, MTP margins, UTC uncertainty, signed risk floors, local value limits and declared fee reserves. Mempool and global UTXO status remain unknown. Requiring unavailable mempool or replacement evidence MUST fail.

The author MUST equal the signed Initiator. The spend MUST be a second-leg redeem of the exact scanned outpoint. The request MUST use canonical unsigned decimal strings and MUST reject unknown fields, including any secret field. Its fee MUST satisfy the signed/local fee cap, minimum payout and second-chain declared risk budget. `build_swap_spend` supplies the sole exact transaction/signature template; it is not independently reconstructed by this API.

`finish(now_utc)` returns `purity-browser-reveal-plan-v1` with:

- `signed_context_json`: original signed agreement context and independent local asset limits, for the signer to validate the complete intent;
- `local_author_pubkey`, original `risk_request_json` and `spend_request_json`;
- `risk`: the fixed-path assessment with exact dual tip/outpoint bindings and false authorization flags;
- `template`: exact unsigned transaction, txid, sighash, chain/asset/agreement IDs, redeem signing public key and secret hash;
- `max_vsize` and `first_max_vsize`: respectively second- and first-leg local witness sizing with a conservative 73-byte ECDSA signature, a 32-byte placeholder and the exact HTLC script;
- `prepared_at_utc` and false `funds_authorized`, `broadcast_authorized`, `secret_exposure_authorized` flags.

The placeholder witness MUST remain internal. No placeholder redeem transaction, private key or secret is sent to a chain service. The signer MUST independently validate the complete intent and unsigned template; it MUST NOT receive a preimage.

`verify_signature(signature_hex, now_utc)` verifies the canonical DER/SIGHASH_ALL signature against the exact template and agreed second-leg redeem public key. It returns `purity-browser-reveal-signature-v1`, retaining the complete plan and adding `signature_hex`, `fee_sat`, exact `vsize` and `signature_checked_at_utc`. Vsize is calculated locally with the verified signature and fixed-length placeholder. Neither result contains a signed raw redeem, wtxid or secret.

Both methods MUST reject times before preparation or outside the assessment's inclusive UTC interval or proof freshness limit. Native plans are immutable fixed-path evidence; they are not monotonic clocks or persistent authorization tokens.

## Browser preparation scope

`BrowserChainBackend.prepareSwapReveal` uses snapshots owned by the two distinct readers and one common WASM verifier. It keeps both completed scans and the native plan alive through a single supplied signer callback. The callback receives a recursively frozen plan. Before signing, after signing and before returning, the reader MUST requery both tips, check reader/proof freshness, cancellation/deadline, each reader's monotonic UTC within the declared interval, and verify the exact signature natively. Failure MUST discard the result and release native resources. The returned preparation MUST also be recursively frozen.

The callback also receives a scoped asynchronous `checkCurrent` that rechecks dual tips, clocks and native plan expiry. Nested raw-free fee reads MUST invoke it again before calling the actual signer. A retained checker MUST fail after the preparation scope closes; it grants no exposure or persistent authority. The separate [fee preparation](browser-reveal-fees.md) enforces explicit current local rate constraints without uploading a transaction.

This scope makes only tip/header/block requests. It does not call redeem preflight or broadcast, persist an outbox, mark exposure, establish ongoing watch, or prove global unspent status. A failed preparation can still leave a valid secret-free signature in the user-controlled signer; it cannot roll back that external effect. A tip can change immediately after the final read.

## Required subsequent gates

Applications MUST NOT treat either preparation result as a reveal or broadcast grant. First reveal still requires a live negotiated journal/writer and installed watch, exact local funding/READY binding, current dual-chain outpoint and backend capability policy, current fee/time budget and an independent local approval. The monotonic `secret_exposure_possible` record and evidence MUST be durably committed before any real-preimage witness assembly, redeem preflight, raw callback or broadcast. Recovery MUST preserve this record even if a later action fails. Receipt and confirmation logic MUST NOT confuse mempool exposure with settlement.

Those money-moving runtime, persistent recovery and final Phase 7 gates are not implemented by this preparation API.

The separate [durable first-reveal runtime](browser-first-reveal.md) holds this owned plan through local approval, marker persistence and exact witness/outbox construction. Preparation-only methods remain without those effects.
