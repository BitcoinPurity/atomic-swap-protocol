# Chain access

Regtest uses the Rust `purity-chain-access` binary. Public Signet uses the same-origin Electrum gateway in `tools/browser_static_server.py`.

## Regtest Electrum gateway

Start one gateway per chain. Supply an Electrum address and a [runtime profile](../../specs/chain-profiles/regtest-runtime.md) for the same regtest chain. Use different loopback ports for Bitcoin Core and Bitcoin Purity.

~~~sh
PURITY_ELECTRUM_URL=tcp://127.0.0.1:50001 \
PURITY_RUNTIME_PROFILE_PATH=/absolute/path/to/runtime-profile.json \
PURITY_ACCESS_BIND=127.0.0.1:8788 \
PURITY_ACCESS_ORIGINS=http://127.0.0.1:8080 \
cargo run --locked -p purity-chain-backends --bin purity-chain-access
~~~

The default listener is `127.0.0.1:8788`. The default allowed browser origins are `http://127.0.0.1:8080` and `http://localhost:8080`. Enter each service's `/v1/query` URL in the regtest workbench. See the [development guide](../../docs/development.md#regtest-chain-access).

### POST /v1/query

The JSON body uses `op` to select a request. The table lists the additional required fields. Heights, output indices, block targets, and amounts use canonical decimal strings where the request type expects a string. The Rust [request enum](../backends/src/native.rs) defines the exact request shape.

| Operation | Required fields besides `op` |
| --- | --- |
| `tip` | None |
| `electrum_positions` | `heights`, `expected_tip_hash` |
| `electrum_coinbase` | `height`, `expected_tip_hash` |
| `electrum_transaction` | `txid`, `height`, `expected_tip_hash` |
| `electrum_script_history` | `script_pubkey`, `from_height`, `expected_tip_hash` |
| `electrum_script_mempool` | `script_pubkey`, `expected_tip_hash` |
| `electrum_script_transaction` | `script_pubkey`, `txid`, `expected_tip_hash` |
| `electrum_outpoint` | `script_pubkey`, `txid`, `vout`, `expected_tip_hash` |
| `electrum_fee` | `blocks`, `expected_tip_hash` |
| `electrum_funding_broadcast` | `raw`, `txid`, `wtxid`, `expected_tip_hash` |
| `electrum_cancel_broadcast`, `electrum_refund_broadcast`, `electrum_redeem_broadcast` | `raw`, `txid`, `wtxid`, `fee_sat`, `expected_tip_hash` |
| `electrum_cpfp_broadcast` | `raw`, `txid`, `wtxid`, `parent_wtxid`, `fee_sat`, `expected_tip_hash` |

The gateway binds observations and submission to the configured profile and applicable tip. The browser and native wallet retain transaction validation, approval, and reconciliation. Electrum fee estimates and script observations leave node-wide admission and descendant package policy unavailable.

## Open Signet Electrum gateway

Run `npm run web:serve`. The Python gateway uses a preset Electrum service for each Signet and serves the `/electrum/signet/` routes. Use the [Signet HTTP contract](../../docs/api-contract.md#public-signet-browser-gateway) for paths, parameters, and origin requirements.

The historical native Signet mode and Core RPC request shapes remain relevant only when interpreting old records. Setting `PURITY_ACCESS_SIGNET_CHAIN` causes the current Rust gateway to exit during startup.
