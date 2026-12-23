# Local regtest recovery process

## Electrum Ongoing Observation and General Funds Operations

`purity_swap_regtest_agent --config PATH [--once]` is `bitcoin` and `purity` are configured `electrum_url` and `profile_path` respectively. Both chains must be supported by an Electrum service address supporting a ring-enunciated or validated TLS. Old `rpc_url` and `cookie_path` rejected before taking over log. Agent runs a permanent chain observation and self-financing and expenditure reconciliation. Checking and encrypting the public secret from relevant transactions at the time of discovery of conversion. Output per round `source="electrum"`,  `watches`,  `resolutions`,  `funding_checks`,  `peer_funding_checks`,  `secret_checks` and `funds_authorized=false`.

Current proxy support `order_negotiation`, `relay_inbox`, `relay_outbox`, `public_receipt_inbox`, `maker_inventory`, `maker_cancel_inventory` and `maker_unreleased_inventory`, as well as the following general funding preparation and independent broadcasting authorizations. For old `funding_dispatch_policy` and `second_redeem_dispatch_policy` read approved on candidate transactions `funding_dispatch` and `second_redeem_dispatch`. The configuration of old CPFP, conflict candidate bids and `watch_review` is not admissible. The following sections and links keep the records of the behaviour of the old version and the receipt and inspection of the original version.

Optional `order_negotiation` Follow original order and relay configuration. Take two current Electrum chains and review each other's chain identities while preparing READY. Consultation summary in `order_negotiations`. Release TAKE, ACCEPT and send READY each of the original authorizations.

Optional `funding_preparation` and `funding_queue` continue to use the independent authorization below. Funding freezes cost estimates, double-chained currency base and named ancestral transactions for eectrum, checking confirmation of candidate entry and availability. Incoming recheck original signature, current chain tip and persistent watch. The missing rates trigger the existing back-end risk pause. The other party only waits for confirmation when it's not.

Get queuing candidates from `funding_candidates` `trade_id`, `txid`, `wtxid`. When broadcasting is approved, fill in `funding_queue` authority other than the same transaction `funding_dispatch`. Three marks each, up to four. Proxy to Electrum after local review of original signature, fee, input and double-chain conditions, save `unknown`. Read results with `funding_dispatches`. Reconcile the transaction after restarting. Attempts already made do not automatically reissue.

The ordinary contribution is withdrawn from the independence. `cancel_preparation` Delegation of signature. After receiving ABORT authenticated or reaching the deadline for funding, the agent suspends the cooperation and then checks the freeze on funds, all original inputs and rates with his chain, Electrum. Next round from `cancel_candidates` Read candidate transactions and witness ID.

On `cancel_dispatch` Individual radio approval for original candidate. Each completed `trade_id`, `txid`, `wtxid` and `max_fee_sat`, up to four. Check again before submission that the original contribution has not been observed and all original inputs have been confirmed and are available. Stop when existing conflicts are discovered. View `cancel_dispatches` check broadcast results. Keep the original dispatch record when the notification is unknown, followed by observation only.

```json
{"funding_dispatch":[{"trade_id":"<trade ID>","txid":"<transaction ID>","wtxid":"<witness transaction ID>"}]}
```

General refunds may be signed with `refund_preparation` below. Agent checks confirmed original contributions, contract output, chain MTP and rates. Sign and save an original candidate when mature. `refund_candidates` For operator to check marking and fees. Independent `refund_dispatch` Authorization must match the original transaction, witness ID and fee cap.

```json
{"refund_dispatch":[{"trade_id":"<trade ID>","txid":"<refund transaction ID>","wtxid":"<refund witness transaction ID>","max_fee_sat":700}]}
```

`refund_dispatches` Report pending approval, submitted, not known in reply, confirmed or required review. Reopening and withdrawing approvals will allow for the verification of original signatures and submission of records to prevent further distribution. The transaction is reserved for its exclusive use by the party that contains multiple candidates or emergency refunds.

Participant in protocol can use `first_redeem_preparation` Signing of a chain exchange. Agent reads the observed public secrets in encrypted logs, locates through Electrum on the signed funding notification contract and confirms input availability and captures the same source rate. Signer only receives undisclosed templates, proxy assembles the original witness locally and saves the candidate. Four signatures limited. Approval of markings and fees read from `first_redeem_candidates`.

```json
{"first_redeem_dispatch":[{"trade_id":"<trade ID>","txid":"<redeem transaction ID>","wtxid":"<redeem witness transaction ID>","max_fee_sat":700}]}
```

`first_redeem_dispatch` Up to four independent authorizations, as shown in `first_redeem_dispatches`. Save Sending Attempt Before Submit. Reconcile the original transaction with witness after not knowing back. The headline confirms the retreat will suspend the leg. The original transaction in the second chain, even if it exits the trading pool, can still be used to protect funded Participant.

Initiator can be accessed through `second_redeem_preparation` Use the same private signature configuration to prepare for second-chain conversion. Configure to follow `preparation_policy` and `trades` below. Select the bound secret in the encrypted log by `use_bound_local_secret` or configure a separate private `secret_path`. Agent checks the current funding available, the signed threshold, the watch has been able to track the double-chain and decryption time budgets and then sign to keep the original candidate locally.

`second_redeem_candidates` Output transactions ID, witness ID and fees. Independent `second_redeem_dispatch` configurations containing `reveal_policy` and `trades`, where `reveal_policy` follows `second_redeem_dispatch_policy` fields. `trades` Up to four copies each containing `trade_id`, `txid`, `wtxid` and `max_fee_sat`. Re-check the double chain after the agent has been approved and keep records of the double-chain risk review and original candidate for dispatch before submission. After withdrawing approval, you can continue with the account through `second_redeem_dispatches`. Electrum provides observation in a contractual script index, and if the contract requires full trading pool or full-RBF capacity, the second chain exchange will stop before disclosure.

The list of candidates with both legs shows the currently approved signature candidate. If SDK has saved the fee candidate, the list shows the transaction ID, witness ID, fee and radio reply. Broadcasts continue to use corresponding `first_redeem_dispatch` or `second_redeem_dispatch` individual authorizations. Second-chain charges are now publicly available.

2026-10-07: Continue ant receiver SIGTERM/SIGINT and complete the current boundary wheel before normal exit, free input will be awakened. The authorized funding exercise in the current cycle is still possible. Stopping will not take away the permit, nor will it mean that we can safely stop surveillance or reach finality. Monitor enforces SIGKILL, fail-in and real collapse still uses existing recovery/discretion rules. Can not empty sending to force startup. `--once` No change.

New visible local for continuous agent/ unattended recovery cycle second chain conversion `use_bound_local_secret` (failure false). True read and check original signed/role/hash while encrypting the current transaction `initiator_secret`, without calling file program, configuration does not contain secret_path. False maintain original private file source and must provide a path, not to retreat. Read still after original exchange authorization, funds/opposition notification, non-recovered isolation, non-termination and risk suspension. Storage failed to stop the wheel, missing binding only refuses preparation. Full candidate/ exposed recovery without readout source. No secrets signer, original risk assessment and independent broadcasting license unchanged.


Continuing agent prepares his first financial candidacy through independent option `funding_preparation`. Each specified track ID, 1... 16 bound input localtor/key path, personal change key/ private key and risk/quote policy. Maximum 4 Unique transaction. Path must be absolute, non-symlink, private 32 bytes, all ECDSA key valid and change public key must match key. Journal, identity and mailbox key not to share funds. Input, return and CPFP use of funds can be controlled along the same actual UTXO key.

New `prepare_native_regtest_funding` Verify that the fixed Initiator's secret is encrypted and can be restored by accurate contracting before searching/quota/signature at any backend. Missing returns SecretNotBound, no signer called. Participant still validates the currently identified first leg, notification, forwarding to ancestors/UTXO, READY and capability from the original preparation library. Signer only receives undisclosed intent and complete templates, rechecks the double-chain, input, fee and actual after return UTC. Electrum, observation failure lasting double-chain suspension. Prepare to be later than the old dispatch/queuing in this round, successfully frozen and no funds generated outbox. New candidates cannot be on the same team or broadcast. Freezing candidate only report AlreadyFrozen, no request for re-sign. Retention of the original candidature and observation. Reconstruct quarantine does not generate or enable.

Additional configuration structure (position value to be replaced, not recommended production risk):

```json
{"funding_preparation":{"trades":[{
  "trade_id":"<64 lowercase hex>",
  "inputs":[{"key_path":"/absolute/input.key","locator":{
    "outpoint":"<txid>:0","root_txid":"<txid>","root_height":1,"root_vout":0,
    "intended_root_block":"<hash>","opposite_root_block":"<hash>","steps":[]
  }}],
  "change_pubkey":"<compressed public key>","change_key_path":"/absolute/change.key",
  "policy":{"risk":{"max_own_amount":100000000,"min_root_depth":100,
    "min_first_confirmations":1,"min_first_chainwork_delta":1,"max_fee_sat":700,
    "max_tip_age_seconds":30,"min_refund_headroom_seconds":1},
    "quote":{"target_blocks":2,"max_fee_sat":700,"max_quote_age_seconds":30}}
}]}}
```

This configuration opens without any hidden openings `funding_queue`, `funding_dispatch`, decryption or financial notification. Each one must remain clearly authorized. Withdrawal of the preparation permit will not cancel an independently authorized broadcast and suspension of unsentenced funds will require a combination of revocation of the broadcasting licence.


Local secrets may be permitted independently by `take.generate_secret: true` (ORDER Fixed Taker Initiator) or `accepts[].generate_secret: true` (fixed Make Initiator), default. Unsigned proposal/template We have to omit it. `secret_hash`, or start before Writer takes over. Unable to overwrite promised Hash. Taker 's reference is fixed, Maker is exact TAKE ID. When Tucker Initiator is in, Maker texture can omit Hash and be entered by TAKE to perform full article check.

Only generate once and encrypted saving. Restart Return to former status ID/hash. Successfully signed and secured trade encryption status, diagnostics `prepare_secret` only open handle. Inspect Show hash/storage ID, do not output. Create, bind, READY or replay ACK not granting funding or disclosure permission. Encrypt after binding, trade recovery contains secrets and prior to binding must export another encryption recovery package for vasult namespace. Reconstruct quarantine not to generate/belt/use. Funding readiness has been independently configured to access agents as above, complete collapse and restoration of the reauthorization matrix pending completion.

Freezing queues to use optional `funding_queue`, default/null closed, and independent of `funding_dispatch`. It does not create, request or sign funds. The independent configuration of the primary preparation is described above. Example: The configuration structure is only described, and the placeholder value must be replaced with the original freeze transaction and local approval value, which is not a production proposal:

```json
{
  "funding_queue": {
    "trades": [{
      "trade_id": "<64-character lowercase hex trade ID>",
      "policy": {
        "inputs": [{"outpoint": "<original input txid>:0", "pubkey": "<compressed public key for the original input>"}],
        "change_pubkey": "<your compressed change public key>",
        "risk": {
          "max_own_amount": 100000000, "min_root_depth": 100,
          "min_first_confirmations": 1, "min_first_chainwork_delta": 1,
          "max_fee_sat": 700, "max_tip_age_seconds": 30,
          "min_refund_headroom_seconds": 1
        }
      }
    }]
  }
}
```

List is 1... 4 single transaction, each 1... 16 unique input, sequence, unpoint/public key matching the original frozen transaction with the amount of the amount of the amount of the amount of the amount of the transaction you have to find. All static permissions verified before Writer takes over. Old funds action observation/dispatch before queue, new actions only save. The next round of broadcasts will still require independent funding strategies and current certification. Withdrawal of queuing permits does not revoke independent broadcasting licences nor remove original candidate, pending or observation obligations. If you have to stop unsenting, you must simultaneously revoke your broadcasting license. `funding_queues` Output transactions only ID with Queued/AlreadyQueued/waiting/stopping the state of crude particles, not output original raw, key or secret. Core re-checks the two-chain positive certificate, current capability/UTXO/READY (Participant on first leg). Watch untraceable just wait, Electrum observation failure is permanently suspended and not automatically unencapsulated. AlreadyQueued Not trigger replay or new funding approvals.

Continuous orders coordinated use of stand-alone `order_negotiation`, alongside the transaction-by-trade fund/control configuration below. Ignore/null/[] Default close. Do not automatically select an order or accept a candidate. The path in the example must be replaced by the absolute path of the machine, all key is a user-owned regular file(32 bytes, with group/other permissions and symlink) prohibited, and the role of journal, identity, mailbox or money signer is forbidden to be reused.

```json
{
  "order_negotiation": [{
    "order_path": "/absolute/selected-order.json",
    "role": "taker",
    "intent_id": "1111111111111111111111111111111111111111111111111111111111111111",
    "relay_urls": ["ws://127.0.0.1:8081/ws", "wss://user-relay.example/ws"],
    "mailbox_key_path": "/absolute/taker-mailbox.key",
    "identity_key_path": "/absolute/taker-identity.key",
    "max_events": 64,
    "take": {"proposal_path": "/absolute/unsigned-take.json", "lifetime_seconds": 300},
    "publish_negotiation": false,
    "ready_lifetime_seconds": 300,
    "send_ready": false
  }]
}
```

This is an additional field to complete the existing proxy configuration. Maker uses `role=maker`, omitted `intent_id`/ `take`. Passive reception does not require activity key. `accepts=[{take_id,settlement_template_path,reservation_deadline,lifetime_seconds}]`, accurate TAKE ID at the time of approval can be consulted from local candidate records in integers in UTC seconds. The inspect query using a one-time negotiator must stop with the journal agent because CLI will also take over Writer. Create/transmit/READY Individual licences. All TTL 1... 3600 seconds. Unsigned proposal/template omitted fields and non-variable rules [negotiator](regtest-negotiator.md). Keep the original indent/approval restarting the original signature, without generating a new nonce or extending it for an extended period. Undo TAKE Creates collectable ACCEPT. Undo Maker `accepts` Stop sending/READY preparation, not representing release of stockpiles. Identity file can be reused with static outbox, mailbox can be reused with static inbox and cross-role key content must be different.

Each round of financial observation/protection is completed, followed by the execution of up to one order associated FETCH/PUBLISH and network waiting cap 3 seconds. Multiple orders/relay/message type round before I/O. New messages are only saved in this cycle and can be sent after the next round. Dynamic READY only bound initially stored contracts. First play ACK Stop sending automatic retrys, not as incoming and outgoing. Reset message prominently if necessary. Command `--once` shares the same process as the continuous front-office process. Modify permissions to stop old processes, update configuration and restart without supporting hidden heat updates. Removable not delete signed READY chain observation obligation, resume import without creation/output. `order_negotiations` For each round of diagnosis. Do not output key, secret, secret or message content. Full ongoing funding life cycle, all processes exit point/fail matrix, live subscription and independent security doorbar still not completed.

`relay_outbox[]` Optional `abort: { phase, reason_code, lifetime_seconds }` and `abort_ack_lifetime_seconds`, TTL 1.. 3600. Phase/reason Only 1..64 characters of existing schema are allowed ASCII letters/numbers/underlines/hyphens. Default Close. Identity documents must remain independent and private. New ABORT Drops before the current round of harmonization, fails to stop the wheel. New control wheel only sends. Restart is not renewed. ACK Report when no person ABORT is present `no_peer_abort`, otherwise only original ID. `control_preparations` Returns transaction-by-transaction type and prepared/already_prepared/isolated state. Create non-release of inventory, no authorization to cancel/refund funds. These still require the original independent funding policy.

READY The message is due independently ready_lifetime_seconds (checked UTC plus, and can be spent beyond the first leg. First creation must still be earlier than that. READY No re-sign/renewal, expired or cancelled transmission without deleting observation plans. Each leg of funds must remain independent, current certified and personal, without deferring authorization from a longer period READY.

relay_outbox Entry optional ready_lifetime_seconds (integer 1... 3600, default/null does not create) and independent authorization to produce the person READY. Start a permanent contract-based identity/role. If inbox transactions are not yet local READY, the licence must be issued and the identity/ X25519 file matches the signed contact. First generation of chain and original observation starting point for review of two Electrums, atomic preservation READY, double chains watch_plan and pending records. Create immediate observation obligations without relying on the opponent READY or relay ACK. Must be pre-empted by the first funding UTC and unfunded/secret/termination/risk/restoration of isolation.

ready_preparations Output status only. Inbox/outbox returns not_ready with no local READY, unconnected. Other observation/restoration/dispatch in current cycle not completed READY, next round. Repeat startup return already_prepared, keep original signature and outbox ACK. Undo the creation license without deleting the observation plan, undo the outbox, no outgoing, READY already available inbox to continue working. This ID message is not authorized to hold, sign, broadcast or decrypt. ABORT/ACK Original creation and complete network contract still pending.

relay_outbox Add an optional funding_notice_lifetime_seconds entry (integer 1... 3600, default/null does not create), independently allowing the transaction to create itself with an identity key FUNDING_NOTICE. Legally frozen transactions must be with both parties READY and no ABORT/cancellation/suspension/restoration of isolation before my deadline. It does not sign money transactions, it does not grant broadcasting or disclosure permits. Send priority ACK, ABORT, already FUNDING_NOTICE, READY. New notices are saved after dispatch, and the next round tries to send them online. Funding_notice_preparations Output status only. Undo outbox Retention prepared for notification and chain observation, reauthorization of original signature.


Add relay_outbox: [{trade_id, relay_urls, identity_key_path}, up to 4 transactions, each 1... 4 unique relay. Identity file is an absolute local path, private 32 bytes, and the path/content cannot be reused in journal, mailbox or any funds signer. Check identity and signed opponent before startup. Select at least one event to try control per round of restoration/fund door closure by ACK, ABORT, FUNDING_NOTICE, READY. High priority incidents issued/expired do not block follow-up. Diagnosis relay_outbox only contains trade/message_type/status/attempts/accepted_relays, not printing URL or key. Only the corresponding TTL license may be created READY / notification by the person. ABORT/ACK Create unconnected. ACK Do not automatically re-sign or reset.

Optional `relay_inbox` Numerator. Default/nul/ empty arrays are not linked. Each `{trade_id,relay_urls,key_path,max_events}`, maximum 4 item, non-duplicate transaction, each 1 4 relay, max_events = 1. 64. Trade_id To lowercase hex32. Key_path Absolute private files (not symlink, 32 bytes) separated from journal/fund signature key and aligned with signed contact. No additional account or official address required. WS Loopback only, for other entry WSS.

Configure binding already contracted and locally READY/watch. Visible READY Create permission to initialize observation. Static-to-trade inbox does not create transaction/ ACCEPT per se. The individual approvals for the coordination of optional orders are shown above. Each round of mailbox processing only reservations, with one page, and the continuation of existing chain observation and independence policies. Output `relay_inbox` is the transaction, relay_index and the type of numbering/ error received, not output URL, key, secret or explicit. It's not available and it's not stopping other sources. Error journal/writer Stop. A visible outbox control for outgoings without real time subscription or optional mailbox reading challenge support, not approving complete Phase 5.

watch_review Add Independence peer_first_funded_participant, for Participant's first leg has been confirmed and he is not in the process. Still have to expected_review_count, pause_context, positive utc_reserve_seconds. Only return already_reviewed after old authorized consumption, without unsealing subsequent risk. The authorization does not have the authority to signer/fee/lock, has already been denied for personal funds, secrecy/cancellation/settlement, ABORT or restoration of package isolation.

Participant can be called by application before locking itself in record_peer_first_funding_notice, save first leg notifications and beer READY. Default peer_fundings observation immediately applicable, not confirmed not_found/in_mempool not misreported reorganization. Deficit after initial confirmation remains permanently suspended. No new configuration, signer, broadcast or package activation permissions were added to this change, and the actual network notification reception remains the responsibility of the application.

Proxy default saved counterparty FUNDING_NOTICE without new authorization configuration. Peer_fundings Output per not_ready/no_notice/needs_agreement/review_required or specific observation state with back end failure of backend_unavailable. Output is not clearance or confirmation of risk approval. Observation occurs after I'm getting paid, before CPFP level. It will not remove old pauses, activate recovery packages or add any signer/fee/broadcast privileges. The receipt and preservation of notifications remains the responsibility of the application.

Independent Watch Review Configuration. Current HBE, Eectrum returns to cover five areas and authorizes interruptions, reorganizations and competitions. After successful review, the next round continues to deliver queuing original funding notices using updated observations.

```json
{"watch_review":{"trades":[{"trade_id":"<64 lowercase hex>","policy":{"scope":"unfunded","expected_review_count":0,"pause_context":"<current local pause context digest>","utc_reserve_seconds":0}}]}}
```

Get the currently suspended `{trade_id,review_count,pause_context}` from each `watch_review_contexts` round of agents, write review_count to policy expected_review_count and then stop/configure/ restart agent for visible authorization. Diagnosis is based on current Writer read-only, without opening journal, not with private keys/secrets and does not represent eligibility or chain risk approval. Empty list when no context constructed. Library callers can also use `load_watch_review_context`. Five types. See.[API contract](api-contract.md). Default/nul No review, empty/duplicate/illegal configuration initiated denied. Select the two backends by signing protocol, no extension of old funds/signatures/stocklist and no new key/secret documents/quota. Review to be implemented after all current round of fund movements, only retest/ CAS clear watch signs following established proof/approved. The next round of financing moves will be a new one. The old count authorization after success is only output already_reviewed and no new failure can be solved again. History is not currently security clearance. Configure load start, evacuation rights to stop/restart. Settlement of failure, cancellation/secret/cost history and recovery-only rejection, non-reopening of closed orders, no issuance of receipts or final judgement.

Confirming that the cancelled stockpile award uses independent authorization. The agent checks the original withdrawal and witness, entry of the original funds into conflict and confirmation of location through his chain of Electrum. Review the same candidate and current chain tip after approval and write it down to the inventory. See also Job Index for the records of old nodes.

```json
{"maker_cancel_inventory":{"trades":[{"trade_id":"<64 lowercase hex>","policy":{"cancellation":{"chain":{"min_confirmations":1,"min_chainwork_delta":0,"max_recent_reorg_depth":0,"max_age":30},"max_clock_uncertainty":0},"recent_reorg_depth":0,"clock_uncertainty_seconds":0}}]}}
```

Numbers only for isolated examples. Default/nul not released, rejected when empty/duplicate/illegal list and unknown field started. Positive numbers must be positive, max_age is 1 – 30 seconds, and the catched clock zone meets policy, with the minimum contract risk still in effect. No succession `maker_inventory`, `maker_unreleased_inventory`, cancellation signer or distribution policy. No additional signer/ quote/secret reading. Reconciling with Maker READY after each round of established financial observation/rehabilitation and other stockpile disposal, calling the cancellation confirmation library to re-check for inclusion/entry conflict and write-off history. Output only track ID with state/historical sign, not print complete evidence. History returns no time, not the current final. Loading of configuration process at startup, evacuation rights to stop and restart. Former funding, all candidate cancellations and risk monitoring continued, import quarantine/permanent pause not automatically lifted. Reorganization after release remains conservatively closed to original order and does not return to the original award or amount of inventory.

Unlocked Maker appointments use of independent authorization:

```json
{"maker_unreleased_inventory":{"trades":["<64 lowercase hex>"]}}
```

Default/null Not released. Empty, duplicate, illegal transaction ID or unknown field rejected. The list does not rely on signer, secret document or chain quotations, nor does it inherit `maker_inventory` or financial dispatch authorization. Load at process start, the right to be removed must be stopped and restarted. Each round of recovery/observation and settlement of inventory disposal with available funds is completed on a full contract and the sustained ABORT inspection by Maker himself never produced evidence of sources from which he could release funding. READY release back and forth, remaining the same. I have denied the freezing/signature of funds, risk or secret history, and the restoration of isolation. RPC NotFound, TTL or ACK invalid. `maker_unreleased_inventory` JSON Reporting only track ID/state, `already_recorded=true` is history, not new ratification. The original surveillance is continuing. Recover the package and no outwards. Releases from confirmed stockpiles and independent suspension of review are still pending.

Maker ' s inventory decision using an independent `maker_inventory` list (this incremental eight nodal report adopted) does not require a new signer or secret document:

```json
{
  "maker_inventory": {
    "trades": [{
      "trade_id": "<64 lowercase hex>",
      "policy": {
        "settlement": {
          "first": {"min_confirmations": 1, "min_chainwork_delta": 0, "max_recent_reorg_depth": 0, "max_age": 30},
          "second": {"min_confirmations": 1, "min_chainwork_delta": 0, "max_recent_reorg_depth": 0, "max_age": 30},
          "max_clock_uncertainty": 0
        },
        "recent_reorg_depth": [0, 0],
        "clock_uncertainty_seconds": 0
      }
    }]
  }
}
```

These numbers are used only for the isolation of examples, not mainnet security parameters. Failure/null Non-release, empty/duplicate/illegal list denied. Positive numbers must be positive, observation age 1 – 30 seconds, complete UTC widths must meet policy. The lower risk limits for contracting are still checked by the Treasury. Current configuration loads on process startup. The right to withdraw must be stopped and activated with an updated configuration, without the disk editing being considered as a change in the operating authorization. Monitor rejected the boundaries of the configuration changes.

Each round of recovery and observation of the original funds, then the list is restored to the signed list, the Marker own READY and precise double chains outpoint. The list represents the risk approval for local applications at the time of the current double confirmation branch compliance policy. `maker_inventory` Output contains only trackID with new/historical decision-making markers, resolution or reasons for rejection, not complete review of evidence. `already_recorded=true` It's a history. It can't be approved as a fresh chain. Repositioning of the former observation level. The entrance does not suspend, does not activate import backups and does not sign receipts. Risk-conservatly closing associated local orders after release, output `protected_maker_orders`. This protection does not require an inventory authorization, the withdrawal authority remains in place, original inventory decisions and amounts are maintained, and no automatic reopening is confirmed for restart and re-opening. Accept/deliver to check source risk in the Writer set instead of waiting for next shutdown scan. The lifting of the appointments for release and the suspension of independent review are pending.

History Core Agent Second Chain Replacement Preparation Configuration to `second_redeem_replacement`. Current Electrum, please see above.

```json
{
  "second_redeem_replacement": {
    "replacement_policy": {
      "quote_policy": {
        "target_blocks": 2,
        "max_fee_sat": 1000,
        "min_net_amount_sat": 546,
        "max_quote_age_seconds": 30
      },
      "min_fee_increment_sat": 100
    },
    "trades": [
      {"trade_id": "<lowercase-64-hex-trade-id>", "key_path": "/private/local/second-redeem.key"}
    ]
  }
}
```

Only open examples of regtest clips. List must be empty, traded ID. Key file is a valid ECDSA private mark for personal second-chain converters, with absolute path, private formal symlink, 32 bytes and cannot be reused as journal key or secret file. Replaces non-reading additional secret files, signer only receives unsecretable templates. `second_redeem_preparation`, `second_redeem_dispatch_policy` and the chain replacement list do not grant a second-chain replacement licence. Old candidates are reconciled with controlled ones, new candidates are kept only for the current round and subsequent rounds are possible for release. `second_redeem_replacements` Output-by-line preparation results. Discharge, lower fee caps, higher minimum net or incremental would discourage undisclosed candidates from outbounding even if all old candidates were out of the pool. Open candidate still watching. This configuration does not release the risk from suspension, does not authorize first disclosure, does not determine finality or releases inventory.

`second_redeem_dispatch_policy` Still queuing the Initiator candidate for current external licensing. Verify`second_redeem_publication` saved after disclosure allows replay with raw no longer dependent on first-time disclosure closure or availability of the chain. Amounts/fee cap, current second chain UTXO / pre-check/signature and Writer rule still in effect, withdrawal of permission not sent. The unknown is not a valid first. exposure_possible Take this path. Read-only observation and encryption recovery-only Imports do not add permission. Full Phaase 5 Doorbar is not complete.

History Core Agent's Head Chain Replacement Preparation Configuration to `first_redeem_replacement`. Current Electrum, please see above.

```json
{
  "first_redeem_replacement": {
    "replacement_policy": {
      "quote_policy": {"target_blocks": 2, "max_fee_sat": 1000, "min_net_amount_sat": 546, "max_quote_age_seconds": 30},
      "min_fee_increment_sat": 100
    },
    "trades": [{"trade_id": "<64 lowercase hex>", "key_path": "/private/local/first-redeem.key"}]
  }
}
```

Replace list is independent of `first_redeem_preparation` and does not create first candidate or grant Initiator decryption permission. Key is the private value of the signing chain redeem. Non-empty, sole transaction ID and absolute path requires first preparation. Unable to reencrypt journal encrypt key or configured secret files. Replace signer independently select key, signature request unsec. Configuration changes to restart. The right to be removed does not release the surveillance obligation.

Each round is reconciled and old candidates are issued under the current independent licence, and the final candidate is ready to be replaced, and only new candidates for this round are saved. Sending undisclosed replacements check current transaction licences, contracting and local fee caps, minimum net receipts, direct forward increments and current post-conflict proxy packages within the Writer Fence. All old candidates can't cross the permit. Reconcile, not resigned, if you have entered the pool or confirmed your candidacy for withdrawal. Only prepare the first candidate configuration for replacement not authorized for out-page.

`first_redeem_replacements` Output `no_candidates`, `existing_candidate`, `no_bump_needed`, `{queued:txid}`, `{observed:status}` or local policy/template/backend error, not output Raw transport, witness, secret or key. Prepare to refresh the durable risk diagnosis. This interface is still the regtest on-line signer reference. Complete Phase 5, external signer, full life cycle and final inventory release pending acceptance.

Dynamic CPFP replacement with independent `cpfp_replacement`, format as follows. Only the example of regtest is made public, not the production proposal:

```json
{
  "cpfp_replacement": {
    "quote_policy": {"target_blocks": 2, "max_fee_sat": 20000, "min_fee_increment_sat": 500, "min_net_amount": 546, "max_quote_age_seconds": 30},
    "trades": [{"trade_id": "<64 lowercase hex>", "key_path": "/private/path/change.key"}]
  }
}
```

Dynamic CPFP replacement with access to local agent: independent `cpfp_replacement={quote_policy,trades}` authorisation and key Map, no extension from first preparation or global policy, and no first candidate created on the replacement list. Prepares to request an updated candidate pool, local full-RBF, precise unrecognized parent transaction/confirmation of original input, current target offer and old offspring ' fees covered. Equivalent, unestimated, under-budgeted or not re-signed. Sign and recheck parent bytes, input, fee packs and actual UTC. Actions are reconciled/dispatch, then the first replacement is prepared and new candidates are saved only for this round. Read Lasting Risks at the End. Controlled factions issue current trade-by-trade licences, two layers cap, minimum personal returns, front logs/current/global maximum increments and current old child descendant packages in Writer Fence. All candidates are still out of the pool and cannot bypass the authorization. Open transaction continues to be observed, and the key is ready to change without invalidating the old signature. Complete ongoing life cycle, other funding coordination and terminal/inventory release still pending, Phase 5 not adopted.

`cpfp_replacements` ReportNoCandidates, Observed, ExistingCandidate, NoBumpNeeded, Queued or policy/ template/backend error. Do not output secrets/signatures. `cpfp_dispatch_policy` Authorize old candidates to send but the agent must send a second and subsequent undisclosed candidate with current replacement list. The first list cannot be replaced, and the withdrawal of the first list cannot replace the withdrawal of the list. Re-open configuration change review. The candidate is publicly available, even if the right to withdraw is monitored. Missing/ invalid signer file will refuse to start, not release from observation obligation.

Previous first CPFP configuration record:

The first CPFP automatic preparation shall be on a separate list:

```json
{
  "cpfp_preparation": {
    "quote_policy": {"target_blocks": 2, "max_fee_sat": 20000, "min_fee_increment_sat": 500, "min_net_amount": 546, "max_quote_age_seconds": 30},
    "trades": [{"trade_id": "<64 lowercase hex>", "key_path": "/absolute/private/cpfp-change.key"}]
  }
}
```

Values used only for public release, not production advice. Key is the compact public key equivalent of zero for this transaction, private formal symlink 32 -byte. Unencrypted journal key/secret source. List is not empty and ID unique. No new signature default, existing `cpfp_dispatch_policy` only for old candidates. All old actions are processed before CPFP, new candidates fall on the wheel and the next round can only be sent independently to block the door. `cpfp_preparations` Back `existing_candidate`,  `parent_confirmed`,  `parent_unavailable`,  `no_bump_needed`,  `{queued:txid}` Or policy/template/backend error. Short estimates or insufficient fee ceilings instead of fixed rates. Current original input must be confirmed and only parent own ancestral package is allowed to run. Pre- and post-price verification of parent transactions, personal recovery, actual fees/accuracy tip/UTC. No re-signature or quotation already available. Undoing the preparation list does not cancel the independent distribution configuration and does not stop the original funding/sub-business observation. Reread risk paused after preparation, no heat load, reconfigured for re-entry. Dynamic CPFP replacement connection to top. External signer, complete continuous life cycle and final acceptance not completed.

Previous round to unconfigure:

Unreplacement must be replaced with `cancel_replacement`, the object format being the same as the bottom `cancel_preparation` (each `quote_policy` and `trades`). Only configure first unapproved replacement. Configure replacement without first cancellation. Replacement requires accurate and up-to-date candidate pool/full-RBF / complete future generations ' package and current integer quotation. No equal value, new candidate only saved and current configuration cap, refunds and forward increments checked for subsequent round release. Discharge/reduce cap/refunds not sent undisclosed replacement, even if the old transaction is cleared. Reauthorize the old signature to be reused without relying on a new signer matching the old candidate. Pooled/ confirmed still reconciled, old funding still observed. JSON Add `cancel_replacements` and `cancel_dispatches`, only open transactions ID and status. All key must still be private and absolute, and re-use journal key/secret source is prohibited. No heat load, configuration changes must be stopped and recommenced.

The first funding cancelled auto-preparation must be configured separately (`<...>` is local value to replace):

```json
{
  "cancel_preparation": {
    "quote_policy": {
      "target_blocks": 2,
      "max_fee_sat": 10000,
      "min_fee_increment_sat": 1000,
      "min_net_amount_sat": 546,
      "max_quote_age_seconds": 30
    },
    "trades": [
      {
        "trade_id": "<lowercase-64-hex-trade-id>",
        "input_key_paths": ["/private/local/funding-input.key"],
        "return_script": "<lowercase-44-hex-native-P2WPKH-scriptPubKey>"
      }
    ]
  }
}
```

Numbers are only an example of open regtest clips, not a production proposal. List is empty, trading ID only, and key is the ECDSA private mark entered by the original funding, provided in the order of the frozen input (repeated path when same key controls multiple inputs). Each file must have absolute path, private formal symlink, 32 bytes valid, not reenacted with journal encryption key. Refund script is 22 bytes native P2WPKH, template checking before signing belongs to the original input signer. This list is not inherited from refund/exchange configuration and secret sources refuse to re-use the cancelled key value.

Prepare to enter only when released, unrecognized, cooperation terminated/cut-off and no candidate. First termination of rotation saves only requests, and then retakes current certificates/integer quotations. The automatic reference policy for original transactions in mempool requires local full-RBF, opt-in node to reject new preparation and nodal capacity is not a full-web assurance. `cancel_preparations` Output library state and `local_policy_rejected` / `preparation_rejected` / `backend_unavailable`, no key or secret. The old funding, confirming and returning to the refund, will not continue. There are candidates who do not sign/inquiries again, even if the key file is changed to an error but valid cursor can be used for the original signature. New candidates will drop the wheel, the next round will be blocked through the old-purpose dispatch door, unset configuration without removing candidatures, uncut suspension or de-monitored. Unconfirming does not mean that outbox is cleared, original funding is no longer possible to confirm or fund finalization. External signer, complete continuous life cycle not accepted.

Initiator Second Chain Preparation shall be configured separately (`<...>` for local parameters that must be replaced, not run-off configuration):

```json
{
  "second_redeem_preparation": {
    "preparation_policy": {
      "reveal_policy": {
          "reveal": {
            "first": {
              "min_confirmations": 1, "min_chainwork_delta": 1,
              "mtp_advance": 1, "mtp_lag": 1,
              "confirmation_budget": 1, "observation_budget": 1,
              "reorg_margin": 1, "fee_bump_margin": 1, "max_age": 30,
              "require_mempool": true, "require_replacement": true
            },
            "second": {
              "min_confirmations": 1, "min_chainwork_delta": 1,
              "mtp_advance": 1, "mtp_lag": 1,
              "confirmation_budget": 1, "observation_budget": 1,
              "reorg_margin": 1, "fee_bump_margin": 1, "max_age": 30,
              "require_mempool": true, "require_replacement": true
            },
            "latest_reveal": 1000, "max_clock_uncertainty": 1
          },
          "max_first_amount": 10000, "max_second_amount": 10000,
          "max_redeem_fee_sat": 1000,
          "first_fee_budget_sat": 1000, "second_fee_budget_sat": 1000
        },
      "quote_policy": {
        "target_blocks": 2,
        "max_fee_sat": 1000,
        "min_net_amount_sat": 546,
        "max_quote_age_seconds": 30
      }
    },
    "trades": [
      {
        "trade_id": "<lowercase-64-hex-trade-id>",
        "key_path": "/private/local/second-redeem.key",
        "secret_path": "/private/local/swap.secret"
      }
    ]
  }
}
```

`reveal_policy` Same as the second-chain development strategy structure in this paper, but with a mandate to be independent. `latest_reveal` The value must be determined by the current contract UTC, which is only an example of format. The quote ceiling cannot be higher than the maximum limit for the preparation strategy, with parameters used only for public regtest clips. List must be non-empty and ID unique, key is the second chain redeem private label of this transaction with absolute, formal and not symlink, 32 bytes and group/other users not readable. Secret path must be absolute and separate from key/journal key. Read the same 32 bytes when needed for the first time, check signed Hash and refuse to reuse the configured signature value key or journal key. The missing/mistake secret only rejects this preparation, does not exit the observation cycle or is marked as nodal failure. No rivals, funding. Not to read secrets when you notify them.

Ready to stop broadcasting? New candidates will be sent only on a stand-alone `second_redeem_dispatch_policy` door embargo in the next round. Only when the configuration is prepared without a strategy, candidates remain in line and report `no_local_policy`. Full candidate restarts without re-signing/inquiries and does not read secret files. Exposure of submitted but unqueued restoration of journal saved secrets and original templates. Withdrawal of the preparation list may retain an independent distribution configuration, but will not withdraw a publicly disclosed secret or transaction. `second_redeem_preparations` Report`waiting_for_peer_funding`, `queued` or local policy/template/backend error, output does not contain secrets. Current is the current typer heat signer reference, does not prove external signer, automatic key backup or full life cycle acceptance.

Participant needs to be independently configured for automatic chain renewal after a verified secret:

```json
{
  "first_redeem_preparation": {
    "quote_policy": {
      "target_blocks": 2,
      "max_fee_sat": 1000,
      "min_net_amount_sat": 546,
      "max_quote_age_seconds": 30
    },
    "trades": [
      {"trade_id": "<lowercase-64-hex-trade-id>", "key_path": "/private/local/first-redeem.key"}
    ]
  }
}
```

Parameters are used only for public regtest folders, not production recommendations. Key must be the specified headline redeem mass, 32 byte private formal symlink file and absolute path, not reencrypt journal key. List is not empty and ID unique. It's not the second chain, refund key, and does not grant Initiator automatic disclosure. Before signing, recreate the template and check the public key. The request for quotations/signatures is not confidential. Candidature full witness assembly only after signing this machine. `first_redeem_preparations` returns `watching`, `queued` or local policy/ template/backend error, `first_redeem_dispatches` displays the old candidate actually sent/ reconciled. Next round of new candidates for re-subscribe/inquiries. Lowering the preparation budget without withdrawing previously signed candidatures and still checking contract fees/values and chain status. The source of known secrets does not stop the protective renewal under valid chain certificate, and risk markers are maintained. Hot key default RPC/relay/page. External signer, complete key restoration and terminal not achieved. Replace by using this file 's independent configuration.

Refund replacements must be configured separately. The first refund is prepared by configuration only, without allowing for:

```json
{
  "refund_replacement": {
    "quote_policy": {
      "target_blocks": 2,
      "max_fee_sat": 1000,
      "min_fee_increment_sat": 100,
      "min_net_amount_sat": 546,
      "max_quote_age_seconds": 30
    },
    "trades": [
      {"trade_id": "<lowercase-64-hex-trade-id>", "key_path": "/private/local/refund.key"}
    ]
  }
}
```

Values for public release only. The rights, the key format and the list rules are the same as the first refund. Minimum increment must be greater than zero. If the same transaction is on both lists, key must be the same. Replace list cannot create first candidate, prepare list cannot send undisclosed high-cost replacement. Queued to replace restart and then re-use original signature. The latest candidate can be re-examined but the offer does not meet the minimum increment and is not self-exploited with the next round. `refund_replacements` Report `queued`, `refund` Reconciliation/replacement release or `local_policy_rejected` / `replacement_rejected` / `backend_unavailable`. List is not a deal or a final deal. Unconfigure reservation observation and candidate, not withdraw broadcast transactions. Node full-RBF Stops new replacement when not available. Nodes capacity is claimed to be equivalent to a full-system replacement guarantee.

The first option is to automatically open the transaction list:

```json
{
  "refund_preparation": {
    "quote_policy": {
      "target_blocks": 2,
      "max_fee_sat": 1000,
      "min_fee_increment_sat": 1,
      "min_net_amount_sat": 546,
      "max_quote_age_seconds": 30
    },
    "trades": [
      {"trade_id": "<lowercase-64-hex-trade-id>", "key_path": "/private/local/refund.key"}
    ]
  }
}
```

This is an example of adding the original configuration to the field, which is only a public regtest kit budget and not a production recommended parameter. List must be empty, ID unique and bound journal signed transaction. Key file is a valid secp256k1 32 byte binary measure, absolute path, non-signed link and with permission to read and write only in person. No re-encrypt journal encryption key. Template reconstruction and checking with signed refunds public key executed before signature, only left in the `Zeroizing` memory, no node, relay, web page or log. This reference mode uses the in-house heat key, external IPC/PSBT, hardware and BIP32 still to be achieved. Restore package does not contain the file, users need to keep a local encrypted backup separately. Full key restoration doorbar is not yet passed.

No new signatures are defaulted. Unauthorized transaction continues to observe/presented candidate distribution. Authorized but not confirmed by myself or MTP not strictly over-turned, estimated or budget insufficient return `local_policy_rejected`, error key/ template return `preparation_rejected`. New candidate for the current round, atoms only. Next round of distribution. No re-sign/request for new process candidates. `refund_preparations` and `refund_dispatches` respectively, report readiness and old candidate release status, which cannot be considered final or stockpile release. The configuration/file invalid will refuse to start. The financial observation obligation remains, and the configuration should be reviewed and surveillance restored, and no chain restrictions should be relaxed. All ongoing fund actions coordinated and final unaccepted.

POSIX The platform can automatically take over the abnormally withdrawn agent with a local user front monitor:

```sh
python3 tools/supervise_regtest_agent.py --agent /absolute/path/purity_swap_regtest_agent --config /private/path/agent.json
```

Default to wait 1 seconds after each abnormal exit, restarting up to 10 times. `--restart-delay` and `--max-restarts` Visible adjustments. Normal exit without restart, TERM/INT/HUP stop monitors and recycle your son's process. An abnormal withdrawal of a subprocess (e.g. SIGKILL) triggers the takeover. Direct to angent TERM/INT will stop normally and not trigger abnormal rebooting. Multiple configurations point to the same norm journal path, allowing only one monitor, private `.supervisor.lock` to be retained after exit, and kernel locks not file existential means running. Each pre-start configuration change will stop and request review, without automatic replacement of the recovery object. Diagnosis and PID logs must be kept in a location that they can access, and tools do not output configuration or read keys. Over-budget re-testing will be clearly reported and discontinued. Users still have to arrange follow-up observations and stop not indicating that the funds are secure or that the transaction is completed. The system acceptance of the front monitor, start-up and launchd templates after withdrawal is still pending.

Second-chain exchange first dispatcher submitted in line `reveal_dispatch_reviews` And lock to check the latest records and double-chain real-time door. Local mempool with secrets is also after the pre-test is submitted. Send real UTC review of the original clock uncertainty width. No positive disclosure review is generated when default no strategy or local fee/confirmation request is denied. Only reconciliations are known to be entered/recognize transactions, no new approvals added. The diagnosis is private and the recovery package remains isolated. See the details.[Contracts](api-contract.md).

Optional `second_redeem_dispatch_policy` Enable queued second-chain converter for Initiator. Structure is `{reveal: {first: ChainRisk, second: ChainRisk, latest_reveal, max_clock_uncertainty}, max_first_amount, max_second_amount, max_redeem_fee_sat, first_fee_budget_sat, second_fee_budget_sat}`. ChainRisk Fields see swap/core/src/risk.rs: time is in seconds, confirmation/workload is integer, mempool/RBF required to be boolean. The amount is the smallest unit of the corresponding chain. Each ceiling must be positive and not exceed the maximum amount of v1, and the exchange fee ceiling shall not exceed the subleg budget. Initial approval of budgets up to the contracted fee_cap and net-attribution differences, risk not less than the requirement for contracts and no later than the signing of contracts latest_reveal. The clock is uncertain and the locking budget is included. Fields are strictly verified, unrecognized fields are misreported. The budget here is the HTLC deduction capacity approved by the user, which does not claim to be sufficient for the dynamic rate.

`second_redeem_dispatch_checks` For the number of case-by-case checks, `second_redeem_dispatches` returns open track ID with results. No policy is `no_local_policy`, import package is `recovery_only`, local limit/risk doorbar denied to `local_policy_rejected`. Backend failed `backend_unavailable` and permanently paused. This list does not output secrets, RawWitss or signatures. After observation, cancel, refund, Participant First Chain Relay, Initiator Second Chain Exchange, funding, CPFP. Old API and default configurations do not enable second chain out-of-chain hair.

Optional `funding_dispatch_policy` Enables the existing signed funding to resume sending. Example Local Configuration. Seven are positive integers, the amount and fees being the smallest unit of the chain (V1-Class 1 and 2-Class 10-8) and the time is seconds, root depth/confirmation is a layer with an integer lower workload limit. The cap is for single-money movements, not total cross-trading budget.

```json
{"funding_dispatch_policy":{"max_own_amount":100000000,"min_root_depth":101,"min_first_confirmations":1,"min_first_chainwork_delta":2,"max_fee_sat":1000,"max_tip_age_seconds":30,"min_refund_headroom_seconds":300}}
```

Default/nul Do Not Send Original Funding. The proxy retrieves the two-chain root, ancestral and UTXO from an existing journal location information and then reuses the dedicated fund sender. It does not create funding or new signatures. Output add `funding_dispatch_checks` and `funding_dispatches` (public transactions ID and status). Backend failure factored in `backend_errors` and permanently suspending the double chain. Local strategy is too limited to prevent the transmission. The number of checks is not equal to the number of broadcasts. Observation and protective action is performed before the original funding resumes, CPFP after.

Optional Configuration `"cpfp_dispatch_policy": {"max_fee_sat": 5000, "min_fee_increment_sat": 500}` Enables the one-on-one distribution of already signed candidates CPFP. Default/null as only observation. Both values are integers sat to meet `0 < min_fee_increment_sat <= max_fee_sat <= 2100000000000000`, extra keys or illegal values rejected before running. The ceiling is the maximum total handling fee per candidate, not the cumulative expenditure budget for the entire journal. Incremental replacement candidate. Configure does not automatically sign, estimate rates or create replacement candidates.

JSON Add `cpfp_dispatch_checks` with `cpfp_dispatches`. The latter are shown only for successful dispatch/reconciled, `no_local_policy` and `recovery_only`, with errors recorded in `backend_errors`/risk pause. The number of checks is not equal to the number of broadcasts. CPFP Processing of cancellations, refunds and first-chain renewals and retrieving of current evidence, prior observation not authorized.

CPFP Only the Observatories now candidate to save validated confirmation/confirming of failure risk before searching for next candidate and end tip. Observation process exited while awaiting follow-up RPC and the submitted history can still be used by new Writer. Ended after validation of old candidate, query for undisclosed replacement candidate, reopening with block and not automatically releasing the suspension. No new signature or broadcast permission for this path.

Unified recovery wheel now added CPFP Observatories only. `cpfp_checks` is the number of checks per case. `cpfp_observations` Only for successful observation `{trade_id,status}`, with backend errors added to `backend_errors`. The unbroadcast sub-deals will not be released outside this level. Reconcile/recognize/recommended for the first time, unrewritten, publicly available sub-transactions continue to be made.`recovery_only` import to verify that no exitbox is still visible, and reconfirming will not automatically release the risk. See only API above does not create CPFP. The new UAE list is at the top of this page.

### Current double eectrum minimum configuration

Run parameters are `--config PATH [--once]`. Repeated queries while omitting `--once`. All file paths in the configuration must be absolute. Log must have been created in `Journal::create_guarded` and checkpoints must be independently restored. Key files must be a normal file without group or other user privileges, with an exact original bytes of 32.

macOS [Launchd Example](../examples/launchd/org.purity.swap.regtest-agent.plist) Configure login user 's own daemon. Change the program, configuration and two log paths in the template to a true absolute path and create a directory of logs accessible only to individuals before loading. Do not write key bytes, RPC certificates or other secrets to the list. `RunAtLoad` Start continuous round of inquiry, not zero exit by `KeepAlive` restart, `ThrottleInterval` limit the frequency of repeated failure to start. Use `plutil -lint` Verify the edit-edited list and observe an abnormal exit, automatic restart, same guarded journal takeover and risk tags maintained before process oversight is recorded as acceptance approval. This example is not yet complete and cannot monitor Bitcoin Core/Bitcoin Purity nodes or alternative funding actions door-bar.

Configure Structure:

```json
{
  "config_version": "1",
  "journal_path": "/local/journal.sqlite",
  "checkpoint_path": "/separate-volume/checkpoint.sqlite",
  "journal_key_path": "/private/journal.key",
  "base_asset_profile_path": "/approved/btc1-asset.json",
  "quote_asset_profile_path": "/approved/btc-asset.json",
  "base_dust_sat": 546,
  "quote_dust_sat": 546,
  "max_blocks": 128,
  "interval_ms": 1000,
  "bitcoin": {
    "electrum_url": "tcp://127.0.0.1:51001",
    "profile_path": "/approved/bitcoin-regtest.json"
  },
  "purity": {
    "electrum_url": "tcp://127.0.0.1:50001",
    "profile_path": "/approved/purity-regtest.json"
  }
}
```

Chains must match [Regtest runtime norm](../specs/chain-profiles/regtest-runtime.md) and anchors shall be fixed by a credible local configuration or quarantine test kit. The authorized node self-notification cannot be considered as an independent certificate. Asset files are complete v1 `BTC1`/ `BTC` asset profile objects, chain profile ID must be consistent with the summary of the corresponding chain file. Freezing `test-vectors/` profile marked `vector-only`, which will be rejected by the agent. Signing in each journal ORDER/TAKE/ACCEPT must also be bound by the same profile ID.

`--once` Output per layer **Number of inspections**, number of transactions, `backend_errors` number of checks and `safety_paused_trades` number of heavy transactions. The latter only calculates any chain leg that lasts, watch risk, settlement observation failure or restoration of package quarantine markers. These counts are not the number of transactions broadcast, confirmed or completed. When the Electrum service is temporarily unavailable, the agent leaves back end failure behind the recovery result. Continue to observe after service recovery and the risk moratorium remains under sustained log control. Other manual review status is still running/journal. The current console summary does not constitute a complete alarm system. Verifying two successive HTLC entries, cross-process sweeps and common backend failures within the same journal. `backend_errors` returns zero after nodal point has been restored, but two `safety_paused_trades` remain 2. Full funds recovery, process monitoring, independent spot checking and multi-trading financial failure matrix not passed through Phase 5 gate.

 Add a third unfunded, old record of lack of contract by the two valid signed transactions READY: this pen was suspended separately and two others continued to be observed. This does not automatically restore the missing material history of locked funds.

JSON Output `safety_pauses`, each of which contains a list of publicly available `trade_id` and persistent causes (recovering package separation, first/second leg watch risk, first/second leg settlement observation failure), equal to `safety_paused_trades`. Node restoration will only reduce the current wheel `backend_errors` and will not remove these entries by itself. It helps users locate journal records locally that need to be reviewed. Transactions ID are associated metadata and log files are managed according to private transaction data. Covering two signed transactions and one old READY line-by-line location does not constitute a risk release or complete warning system.

`cancel_requests_needing_resolution` is another group of transactions ID: the request for cancellation has been protracted, no nomination signed and the current round does not confirm original funding. If the former funding is subsequently confirmed in his/her chain, the agent moves it to `confirmed_cancelled_fundings_for_review` if no request has been made and no candidate for refunds has been received. Can not open message. The latter list suggests that locked funds need to be reconciled HTLC Expenditure, refund lock and reorganization risk, not direct refund instructions. Both lists are local observations of the current rotation, not counting `safety_paused_trades` and no user signing, broadcasting or lifting a protracted risk pause.

 ABORT Isolated double-chain regression to validate non-empty lists to maintain over two proxy processes and check unqueued candidate for cancellation without adding mempool transactions. Only one regtest fund is disclosed each time, and multi-trading funds are not validated.

 Also for the original funding to be confirmed late: both independent representation processes were cleared and reported on the same confirmed funds review ID, not signed or broadcast cancelled/refunds. The diagnosis does not prove refundable, unexchangeable or confirmed that it will not be reorganized.

`confirmed_cancelled_fundings_for_review` When confirmation block is revoked, no longer previous confirmations are used. `cancel_requests_needing_resolution` Re-emergence, but if the same transaction is also listed in `safety_pauses`, it must be reviewed first for persistent risk reasons and no signature or broadcasting permission directly deduced from cancellation list. After re-confirmation of different blocks, confirm that the classification is restored and that the risk pause does not automatically disappear. The separation records the sequence and the outcome of the re-opening process.
