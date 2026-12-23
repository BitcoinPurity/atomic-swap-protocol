# Public specification fixtures

All keys and preimages here are deliberately public. NEVER fund these scripts. No transaction is broadcast; fake prevouts are used. Vectors are draft and may change before freeze.

- events.json: 14 isolated encoding/signature examples covering 12 message types. REJECT/ABORT/receipt examples are alternative scenarios, not one coherent executed trade.
- derivations.json/context.json: profile, context, trade, agreement, receipt IDs.
- private.json: HPKE info/AAD, deterministic test-only sender material, padded TAKE and outer signature.
- htlc.json: exact script, funding/redeem/refund/cancel serialization, BIP143 preimages/signatures. These are separate synthetic transaction fixtures; receipt/notice txids do not assert their inclusion.
- jcs.json: RFC8785 number serialization and UTF-16 property sorting plus escaping. Protocol numeric quantities remain strings even though JCS baseline includes numeric values.
- state-scenarios.json: eight MUST failure scenarios, NOT executed runtime tests.
- upstream/bip340.csv: fixed upstream positive/negative baseline; provenance/hash in sources.json.
- frozen-funding.json: 16 synthetic public funding/finalizer baselines covering BUY/SELL, either initiator, both legs and one/two inputs, plus the historical UTC-width 32 KiB context boundary. Expected bytes were captured before typed-plan reuse; these are not chain inclusion or funds-authority proofs and contain no private keys or preimages.
- settlement-source-catalogue.json: fixed canonical whole-result hashes for 16 synthetic public source mappings, captured before same-operation restore reuse. Independent canonicalize/Node SHA256 expectations cover both sides, parties, funding legs and retained public spends; no signing keys or chain-finality claims are included.
- first-reveal-restore-catalogue.json: 20 fixed canonical catalogue hashes from synthetic creator exposure, queued redemption and accepted/rejected/unknown/pending sends in all four configurations. Captured before same-restore exposure validation reuse; hashes include the entire result and contain no signing keys or preimages. They do not prove chain settlement.

The generated context and signed examples use the current BTC1/BTC market (Bitcoin Purity as the base asset and Bitcoin Core as the quote asset). Frozen compatibility fixtures and recorded historical evidence retain their original signed market, asset and context IDs, and signatures.

`npm test` reads fixed expectations. `npm run vectors:generate` explicitly regenerates local samples, not upstream data; review all diffs. Deterministic nonce/private scalars/HPKE ekm are ONLY for fixtures; production requires CSPRNG. Tooling uses mature third-party crypto, not a new crypto implementation.


[Personal inventory proof compatible vector](local-wallet/inventory-proof-compat-v1.json): shared four sets of public input saved before the three-signature restoration/inventory logical reshuffle with original proof bytes. Not chain facts or restoration certificates, not private keys/seed/priimage.

`local-wallet/recovery-flat-bundle-v3.json` is the independent Node crypto/canonicalize test vector for local backup containers: open test keys, fixed IV, precise frame and file SHA256. For interoperable testing only, not for authentic encryption. Not a Native Ownership/SDK History or Funding Authorization. See Codex. [v3 Local Container](../specs/local-wallet/recovery-flat-bundle-v3.md).

- `spend-signatures.json`: 32 Group open HTLC signature validation old bytes, four BuY/SELL and Initiator mapping, two chains, reesem/refund and two UTC groups. Do not contain signature private key or preimage. Independent compatibility check for Rust/Node/Three engines used to re-engineer the call template.

- `historical-exposures.json`: 8 Group Open Marker History and Old Native Results, 4 Configurations and Same/Night 1 Second Exposure Time. Remove local secrets and exchange records with preimage, save only a summary of the results of the queue. Rust's internal structure is known to be tested and Node/3 engines generate queues by original binder, validate single-sync exposure certificates and revalidate independent access points.

`history-snapshot-parsing.json` records the original four Native history summaries and five receipt history summaries for each of the eight public marker snapshots in `historical-exposures.json`, using the unchanged pre-refactor WASM. Receipt histories in these marker snapshots have no receipt records; existing populated-history tests cover their semantics. It adds no wallet keys, preimages or duplicate snapshot material.

`history-dependencies.json` contains eight populated deterministic helper snapshots and 72 original history outputs for same-call dependency verification. It is not actual Core wallet data. The known public demo HPKE key is omitted and reconstructed from its fixture number only in tests; snapshots include a publicly revealed demo preimage and its signed spend proofs, but no wallet seed or signing private key. These are interoperability/history inputs, not chain settlement or funds-authority attestations.


`standalone-receipt-histories.json` records 8 additional known demo snapshots with one owned local receipt proposal, public signature, publication authorization, peer private proposal and peer public receipt each, and 40 original output strings. They were generated from the unchanged 3a80f38e production WASM before standalone scope changes; the Rust measurement test does not modify that WASM. Demo HPKE keys are omitted and reinserted from public fixture numbers. Already-public demo preimages and signed spends are included, actual Core wallet seeds/private keys are not. Generated nonces are fixed in the saved vectors; regeneration is not claimed byte-identical.
