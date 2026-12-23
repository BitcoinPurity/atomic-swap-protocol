# Native regtest Contracting Tool

The selection of the agent's secret generation configuration is available. [regtest-agent](regtest-agent.md), one-time CLI It's... TAKE/ACCEPT The command still does not have an automatic creation license. `inspect` Supports local security namespace, only output open Hash and binding storeID. Not print records or preimage. Stop with journal agent before searching, and avoid taking over his/ her Writer.

`purity_swap_regtest_negotiator --config /absolute/negotiator.json` Perform a local visible operation. The tool accepts the selected signature of the user ORDER. Receiving TAKE Unmatched orders, non-automatic approvals, and no construction or broadcast money transactions. We can use it when we sign. [regtest agent](regtest-agent.md) Create READY and install chain observation. The life cycle is still complete. [Task index](tasks/README.md) Whichever is.

Configures `config_version` as a string `"1"`, the following path is absolute:

- `journal_path`, `checkpoint_path`, `journal_key_path`: Encrypt journal and independent check points. Checkpoints must not be restored with journal.
- `order_path`: Full signature ORDER.
- `purity_profile_path`, `bitcoin_profile_path`: user-approved regtest chain. Mainnet, chain role error or same profile rejected.
- `base_asset_profile_path`, `quote_asset_profile_path`: assets corresponding to BTC1/BTC, 8 degrees accuracy.
- `identity_key_path`, `mailbox_key_path`: optional independent BIP340 identity and X25519 mailbox private files, the operation must provide. No path or content to be shared with journal key.

Private files must be non-symlink normal files, which happen to be 32 bytes and are not open to groups or other users. Normal input file cap 32 KiB. Configure to resolve by strict typed JSON, rejecting duplicate or unknown fields. Local numerical configuration using JSON integers. Sign Message, proposal/template still use awire-standard decimal string without changing the signing bytes.

`relay_urls` is up to four different addresses configured by the user. Network operation requires non-empty. WS Only return rings are allowed, other addresses must WSS and certification of standard certificates. Request maximum of three seconds each, frame/message cap 32 KiB, compression denied. Sending also inside message and reservation accurately remaining time to short the network. All relays receive the same secret. Any reals ACK mark only this outbox sent, not proof that the opponent has received.

`command` Supports the following operations, which are not performed:

| operation | Extra Fields | Effects |
| --- | --- | --- |
| `take` | `intent_id`, `proposal_path`, `lifetime_seconds` | Create TAKE after the visible menu, with local intent/outbox atom saving |
| `poll_takes` | `max_events` | Decrypt and save candidate, without reserveing inventory |
| `accept` | `take_id`, `settlement_template_path`, `reservation_deadline`, `lifetime_seconds` | Precise TAKE visible approval, first checking swap terms, then saving reservation/ACCEPT/outbox and contracting draft |
| `send_take` | `storage_id` | Send original of the local intent TAKE |
| `send_accepts` | None | Send to original issue in marker inventory and contracted risk file ACCEPT |
| `poll_accept` | `storage_id`, `max_events` | Accept the accuracy of the marker ACCEPT and continue to complete the contract before advancing the source cursor |
| `resume_accept` | `storage_id` | From existing ACCEPT repair missing draft, no renewal or authorization of funds |
| `requeue` | `storage_id`, `event_id` | User visible reorders sent without receiving from the opponent TAKE/ACCEPT. No renewal |
| `inspect` | `storage_id` | Output selected public signature/ inventory/state, not private key or swap secret |

`lifetime_seconds` is 1... 3600, TAKE subject to ORDER at expiry. ACCEPT Also bound by TAKE, closure. `intent_id` is 32 byte lowercase hex, local independent of fire zeroce. Same intent to restart only the event, cannot change the current or condition. Created and modified TTL without renewal. `reservation_deadline` is wall clock UTC seconds, `max_events` is 1... 64.

`proposal_path` Save TAKE payload, but must omit `order_id`, `base_amount`, `quote_amount`, extrapolated by signed ORDER and accurate integer prices. The remaining fields follow [Order code](../specs/order/v1/README.md). `settlement_template_path` Save Complete SettlementTermsV1, but must be omitted `trade_id`,  `order_id`,  `take_id`,  `context`,  `maker_pubkey`,  `taker_pubkey`. These fields and `agreement_id` are extrapolated by signed ORDER/TAKE with new ACCEPT nonce. It contains only `secret_hash`, which prohibits explicit secrets. Secret local generation, encrypted preservation and use remain swap/application independent duties.

Enduring the cursor for each source after message is submitted, using the transparent snapshot of relay. When you're done with a page, the next request may be returned to the end of the old snapshot and the follow-up request will enter the new one. Continuous call cannot be used as a signal to stop observation. Relay/ Cursor failure allows the snapshot to be retaken by an inner layer event ID and heavy. Maximum number of 64 boxes retained TAKE, maximum number of 32. Overruled refusal, and the subsequent candidate still needs to be achieved.

Restore package retention of original proposal, candidate and contract, import `recovery_only` without creation, dispatch, rearrange or reacceptance. It's not automatic renewal of the transaction. Marker ACCEPT submitted without draft re-advertised approval or `send_accepts` re-checked and added to original contract. TypACCEPT saved and draft used when not attached `resume_accept`. Suspended, terminated or entered association to restore isolation swap stopped ACCEPT delivery and re-alignment. This tool is a stand-alone one-time reference CLI. I'll see you on the optional contract line for a continuing agent. [agent](regtest-agent.md) Full and continuing funding life cycle still pending acceptance. All operations (including inspect) are opened and checked journal and take over Writer. Continue agent with journal must be stopped before use.

Run the local Electrum fixture cases from the repository root.

```sh
cargo test -p purity-swap-runtime --test negotiation --test negotiation_cli --locked
go install github.com/fiatjaf/nak@v0.22.3
cargo build --locked -p purity-swap --example regtest_agreement_fixture
cargo build --locked -p purity-swap-runtime --bin purity_swap_regtest_agent --bin purity_swap_regtest_negotiator
python3 tests/regtest/native_negotiation.py --report target/electrum-native-negotiation.json
python3 tests/regtest/native_negotiation.py --reverse --report target/electrum-native-negotiation-reverse.json
```

Node testing uses quarantine, open tests, two real loopback play and one non-attainable play. Delete pre-signed TAKE/ACCEPT/READY and generate by original. Proposal, template and preselected ORDER still from open test data. This does not prove true wallet selection, secret creation, financial broadcasting, complete trading, all crash points or the safety of the mainnet.
