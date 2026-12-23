# Authentication Layer

## Current Runable

`npm run check`: Document/ JSON/TOML / Needed Task Link. Official BIP340 Positive reverse. JCS Numbers and UTF-16 Sorting. Signed events canonical/hash/signature. HPKE Decrypt and error context. HTLC / Offline summary of transactions and signature. Test to read fixed vectors, not automatically regenerate expectations.

`npm run vectors:generate`: Visible re-establishment of public test samples, resulting in changes that have to be reviewed. It does not achieve wallets, chain observation or status machines, and does not call RPC. All transactions are made using non-existent synthetic prevout, not used as a web test result.

## Follow-up must be achieved

- Chase 1: Rust/Independent TS Interoperating, strict repetition keys/values/Unicode/unknown critical parser, co-opt and price spills.
- Phase 3/4: Bitcoin Core/Bitcoin Purity regtest identity, standardity, BIP143, RBF Always/OptIn/Never, historical query, strict MTP, isolation path.
- Case 5/6: READY Lost, outward border crash, clandestine exposure reorg, cancelled/olding win in two directions, CPFP Future generations ' fees, pinning, feel Spike, refund competition, more taker/tail.
- Phase 7: confirmed-only and mempool, browser shut/sleep/store expulsion/over tab, two unofficial entrances, normal TLS, obstruction of official domain names.
- Fuzz: parser/JCS/PRIVATE/frame/script/tx/state. Property: Unconfirmed, unconfirmed, unopened, unverified, unlocked.

`state-scenarios.json` Current case is a norm, which does not amount to an execution of the status machine. The mainnet never extrapolates safety parameters from the test network values.

## When running the MacOS local tri browser

From the repository root, install the browser builds for the Playwright version pinned in the lockfile. Run the capture and verification commands with the same Node.js installation.

```sh
export PLAYWRIGHT_BROWSERS_PATH="$PWD/target/phase8-pinned-browser-runtime"
npx playwright install chromium firefox webkit
node tools/browser_runtime.mjs capture --root "$PLAYWRIGHT_BROWSERS_PATH" --output target/browser-runtime.json
export PURITY_CHROMIUM_EXECUTABLE="$(node --input-type=module -e 'import {chromium} from "@playwright/test"; process.stdout.write(chromium.executablePath());')"
node tools/browser_runtime.mjs verify target/browser-runtime.json
node node_modules/@playwright/test/cli.js test --config=playwright.matrix.config.mjs --workers=1 --retries=0
node tools/browser_runtime.mjs verify target/browser-runtime.json
```

Capture output must be a new file that does not yet exist. Existing baseline retention. Additional fixed project source/product/Node/Core applications are still required for each batch and only one heavy door block is operated in a serial operation. Tools cover the files, privileges and links of selected three engines, exclude Finder and install tags and do not replace OS/dynamic dependence/real funding certificates. Other hosts should record actual installers, program versions and SHA without using the current probe conclusion.

## Overwrite Guide Fuzz

`python3 tools/seed-fuzz.py` Open vectors for seven targets. Existing `wire`, `transactions` and `inventory` overrides the serialization, trade decodement and inventory operations, respectively. Add `htlc` check scripts against refund boundaries, `trade_state` check the classified exposure mark and restoration status of the reorganization, `private_message` change encapsulation input under a fixed public key and verify authentication failed. `relay_frame` feeds Nostr events to the unwrap parser, seeded with wrapped public and PRIVATE events. Native fuzz only calls library logic.

CI Use fixed nightly and cargo-fuzz 0.13.2, each target executes 30 seconds ASan overwhelm the lead check. Independent recording of actual exits, use of routine budgets, seeding and coverage statistics.
