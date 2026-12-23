use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{record_peer_public_trade_receipt, Action, Journal};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const NOW: u64 = 1_800_000_001;
fn events() -> Value {
    serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap()
}
fn limits(events: &Value) -> ApprovedAssetLimits<'_> {
    let c = &events[0]["event"]["payload"]["context"];
    ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}
fn seed(events: &Value, scalar: u8) -> (Journal, String) {
    let ready = &events[5 + scalar as usize]["event"];
    let trade = ready["payload"]["trade_id"].as_str().unwrap().to_owned();
    let terms = &events[2]["event"]["payload"]["settlement"];
    let plan = json!({"agreement_id":ready["payload"]["agreement_id"],
        "first":{"chain_profile":terms["first"]["chain_profile"],"script_pubkey":format!("0020{}","11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
        "second":{"chain_profile":terms["second"]["chain_profile"],"script_pubkey":format!("0020{}","33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)}});
    let mut journal = Journal::memory().unwrap();
    journal.commit(&trade,0,&json!({"ready_sent":true,"watch_installed":true,"watch_plan":plan,"ready_event":ready,"ready_event_id":ready["event_id"],
        "signed_agreement_transcript":{"version":"1","verified_at_utc":NOW.to_string(),"future_tolerance_seconds":"0","order":events[0]["event"],"take":events[1]["event"],"accept":events[2]["event"]}}),
        &[Action{id:ready["event_id"].as_str().unwrap().into(),payload:json!({"type":"READY","event":ready})}]).unwrap();
    (journal, trade)
}
fn sign_public_claim(
    values: &Value,
    scalar: u8,
    nonce: u8,
    change: impl FnOnce(&mut Value),
) -> VerifiedEvent {
    let mut body = values[12]["event"].clone();
    body.as_object_mut().unwrap().remove("signature");
    body.as_object_mut().unwrap().remove("event_id");
    body["author_pubkey"] = values[5 + scalar as usize]["event"]["author_pubkey"].clone();
    body["nonce"] = hex::encode([nonce; 32]).into();
    change(&mut body);
    body["payload"]["receipt_id"] =
        purity_wire::digest("Purity/Receipt/v1", &body["payload"]["receipt_body"])
            .unwrap()
            .into();
    let mut key = [0; 32];
    key[31] = scalar;
    let issued = purity_wire::uint(&body["created_at"]).unwrap();
    purity_wire::sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now: issued,
            future_tolerance: 0,
        },
    )
    .unwrap()
}

#[test]
fn peer_claim_is_bounded_append_only_and_never_authorizes_funds_or_receipt_actions() {
    let values = events();
    for scalar in [1, 2] {
        let (mut journal, trade) = seed(&values, scalar);
        let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
            &journal,
            &trade,
            &limits(&values),
        )
        .unwrap();
        let before = journal.load(&trade).unwrap().unwrap();
        let pending = serde_json::to_value(journal.pending(&trade).unwrap()).unwrap();
        // The vector's chain positions are invented; receiving them deliberately
        // establishes no proof of settlement.
        let first = sign_public_claim(&values, 3 - scalar, 1, |_| {});
        assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &first, NOW).unwrap());
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        assert_eq!(revision, before.0 + 1);
        let records = state
            .as_object_mut()
            .unwrap()
            .remove("peer_public_receipts")
            .unwrap();
        assert_eq!(state, before.1);
        assert_eq!(
            records,
            json!([{"event":first.value(),"received_at_utc":NOW.to_string()}])
        );
        assert_eq!(
            serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
            pending
        );
        assert!(!record_peer_public_trade_receipt(&mut journal, &agreement, &first, NOW).unwrap());
        assert_eq!(journal.load(&trade).unwrap().unwrap().0, revision);
        let second = sign_public_claim(&values, 3 - scalar, 2, |body| {
            body["payload"]["receipt_body"]["second"]["redeem_txid"] = "ab".repeat(32).into();
        });
        assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &second, NOW).unwrap());
        let saved = journal.load(&trade).unwrap().unwrap();
        assert_eq!(saved.1["peer_public_receipts"][0]["event"], *first.value());
        for attack in 0..4 {
            let mut wrong = saved.1.clone();
            match attack {
                0 => {
                    wrong
                        .as_object_mut()
                        .unwrap()
                        .remove("peer_public_receipts");
                }
                1 => {
                    wrong["peer_public_receipts"]
                        .as_array_mut()
                        .unwrap()
                        .remove(0);
                }
                2 => {
                    wrong["peer_public_receipts"]
                        .as_array_mut()
                        .unwrap()
                        .reverse();
                }
                _ => {
                    wrong["peer_public_receipts"][0]["received_at_utc"] =
                        (NOW + 1).to_string().into();
                }
            }
            assert!(journal.commit(&trade, saved.0, &wrong, &[]).is_err());
            assert_eq!(journal.load(&trade).unwrap().unwrap(), saved);
        }
        for nonce in 3..=32 {
            let proposal = sign_public_claim(&values, 3 - scalar, nonce, |_| {});
            assert!(
                record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW).unwrap()
            );
        }
        let saved = journal.load(&trade).unwrap().unwrap();
        let excess = sign_public_claim(&values, 3 - scalar, 33, |_| {});
        assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &excess, NOW).is_err());
        assert!(!record_peer_public_trade_receipt(&mut journal, &agreement, &first, NOW).unwrap());
        assert_eq!(journal.load(&trade).unwrap().unwrap(), saved);
        assert_eq!(
            serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
            pending
        );
    }
}

#[test]
fn signed_receipts_must_bind_all_static_agreement_commitments_and_current_expiry() {
    let values = events();
    let (mut journal, trade) = seed(&values, 2);
    let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
        &journal,
        &trade,
        &limits(&values),
    )
    .unwrap();
    for field in [
        "trade_id",
        "agreement_id",
        "order_id",
        "base_amount",
        "quote_amount",
        "price",
    ] {
        let proposal = sign_public_claim(&values, 1, 8, |body| {
            let receipt = &mut body["payload"]["receipt_body"];
            receipt[field] = match field {
                "base_amount" | "quote_amount" => "1".into(),
                "price" => json!({"N":"1","D":"1"}),
                _ => "ab".repeat(32).into(),
            };
        });
        let before = journal.load(&trade).unwrap();
        assert!(
            record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW).is_err(),
            "{field}"
        );
        assert_eq!(journal.load(&trade).unwrap(), before);
    }
    let proposal = sign_public_claim(&values, 1, 10, |body| {
        body["payload"]["receipt_body"]["taker_pubkey"] =
            values[6]["event"]["author_pubkey"].clone();
    });
    assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW).is_err());
    let proposal = sign_public_claim(&values, 1, 11, |body| {
        body["payload"]["receipt_body"]["context"]["base_chain_profile"] = "ab".repeat(32).into();
        body["network_context"] = purity_wire::digest(
            "Purity/NetworkContext/v1",
            &body["payload"]["receipt_body"]["context"],
        )
        .unwrap()
        .into();
    });
    assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW).is_err());
    let own = sign_public_claim(&values, 2, 12, |_| {});
    assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &own, NOW).is_err());
    let proposal = sign_public_claim(&values, 1, 13, |_| {});
    let before = journal.load(&trade).unwrap();
    assert!(
        record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW + 300).is_err()
    );
    assert_eq!(journal.load(&trade).unwrap(), before);
}

#[test]
fn recovery_retains_claims_without_permitting_new_public_receipts() {
    let values = events();
    let assets = limits(&values);
    let (mut journal, trade) = seed(&values, 2);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&journal, &trade, &assets)
            .unwrap();
    let proposal = sign_public_claim(&values, 1, 1, |_| {});
    record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW).unwrap();
    let saved = journal.load(&trade).unwrap().unwrap().1;
    let backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&backup, &[7; 32]).unwrap();
    assert_eq!(
        restored.load(&trade).unwrap().unwrap().1["peer_public_receipts"],
        saved["peer_public_receipts"]
    );
    assert!(restored.pending(&trade).unwrap().is_empty());
    let before = restored.load(&trade).unwrap();
    assert!(record_peer_public_trade_receipt(&mut restored, &agreement, &proposal, NOW).is_err());
    assert_eq!(restored.load(&trade).unwrap(), before);
    let mut forged = saved;
    forged["peer_public_receipts"][0]["event"]["signature"] = "00".repeat(64).into();
    let mut fresh = Journal::memory().unwrap();
    assert!(fresh.commit(&trade, 0, &forged, &[]).is_err());
}

#[test]
fn guarded_restart_preserves_claims_and_stale_writer_cannot_append() {
    let values = events();
    let assets = limits(&values);
    let (memory, trade) = seed(&values, 2);
    let state = memory.load(&trade).unwrap().unwrap().1;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("journal");
    let checkpoint = directory.path().join("checkpoint");
    let mut old = Journal::create_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    old.commit(
        &trade,
        0,
        &state,
        &[Action {
            id: state["ready_event_id"].as_str().unwrap().into(),
            payload: json!({"type":"READY","event":state["ready_event"]}),
        }],
    )
    .unwrap();
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&old, &trade, &assets).unwrap();
    let first = sign_public_claim(&values, 1, 1, |_| {});
    record_peer_public_trade_receipt(&mut old, &agreement, &first, NOW).unwrap();
    let before = old.load(&trade).unwrap();
    let mut current = Journal::open_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(current.load(&trade).unwrap(), before);
    let second = sign_public_claim(&values, 1, 2, |_| {});
    assert!(record_peer_public_trade_receipt(&mut old, &agreement, &second, NOW).is_err());
    assert_eq!(current.load(&trade).unwrap(), before);
    assert!(!record_peer_public_trade_receipt(&mut current, &agreement, &first, NOW).unwrap());
    assert!(record_peer_public_trade_receipt(&mut current, &agreement, &second, NOW).unwrap());
    let saved = current.load(&trade).unwrap();
    drop(current);
    let mut reopened = Journal::open_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(reopened.load(&trade).unwrap(), saved);
    assert!(!record_peer_public_trade_receipt(&mut reopened, &agreement, &second, NOW).unwrap());
    assert_eq!(reopened.load(&trade).unwrap(), saved);
}

#[test]
fn ordinary_commit_cannot_inject_peer_receipt_evidence() {
    let values = events();
    let (mut journal, trade) = seed(&values, 2);
    let before = journal.load(&trade).unwrap().unwrap();
    let pending = journal.pending(&trade).unwrap();
    let mut state = before.1.clone();
    state["peer_public_receipts"] =
        json!([{"event":values[11]["event"],"received_at_utc":NOW.to_string()}]);
    assert!(journal.commit(&trade, before.0, &state, &[]).is_err());
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
    assert_eq!(
        serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
        serde_json::to_value(pending).unwrap()
    );
}

#[test]
fn public_receiver_rejects_private_swap_control_without_mutating_history() {
    let values = events();
    let (mut journal, trade) = seed(&values, 2);
    let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
        &journal,
        &trade,
        &limits(&values),
    )
    .unwrap();
    let proposal = purity_wire::verify(
        &purity_wire::canonical(&values[11]["event"]).unwrap(),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let before = journal.load(&trade).unwrap();
    let pending = serde_json::to_value(journal.pending(&trade).unwrap()).unwrap();
    assert!(record_peer_public_trade_receipt(&mut journal, &agreement, &proposal, NOW).is_err());
    assert_eq!(journal.load(&trade).unwrap(), before);
    assert_eq!(
        serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
        pending
    );
}

/// A Nostr relay that answers one REQ with `events`, each wrapped under its own key.
fn public_relay(
    peer: String,
    events: Vec<Value>,
    expected_since: Option<u64>,
) -> (String, std::thread::JoinHandle<()>) {
    nostr_relay(peer, events, expected_since, 1, 500, vec![])
}

/// Serves `connections` clients from stored events like a NIP-01 relay that
/// returns the newest matches first and caps each request at `cap` events.
fn nostr_relay(
    peer: String,
    events: Vec<Value>,
    expected_since: Option<u64>,
    connections: usize,
    cap: usize,
    preface: Vec<String>,
) -> (String, std::thread::JoinHandle<()>) {
    use tokio_tungstenite::tungstenite::{accept, Message};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    let handle = std::thread::spawn(move || {
        for connection in 0..connections {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut ws = accept(stream).unwrap();
            for raw in &preface {
                ws.send(Message::Text(raw.clone().into())).unwrap();
            }
            let mut first = true;
            while let Ok(Message::Text(text)) = ws.read() {
                let mut request: Value = serde_json::from_str(&text).unwrap();
                if request[0] == "CLOSE" {
                    continue;
                }
                let filter = request[2].as_object_mut().unwrap();
                let since = filter.remove("since").map(|v| v.as_u64().unwrap());
                let until = filter.remove("until").map(|v| v.as_u64().unwrap());
                let limit = filter.remove("limit").unwrap().as_u64().unwrap() as usize;
                if first && connection == 0 {
                    assert_eq!(since, expected_since);
                }
                first = false;
                assert_eq!(
                    request,
                    json!(["REQ", "inbox", {"kinds":[8787],"#y":["TRADE_RECEIPT"],"#u":[peer]}])
                );
                let mut matching: Vec<&Value> = events
                    .iter()
                    .filter(|e| {
                        let at = e["created_at"].as_u64().unwrap_or(0);
                        since.is_none_or(|s| at >= s) && until.is_none_or(|u| at <= u)
                    })
                    .collect();
                matching.sort_by_key(|e| std::cmp::Reverse(e["created_at"].as_u64().unwrap_or(0)));
                for event in matching.into_iter().take(limit.min(cap)) {
                    ws.send(Message::Text(
                        json!(["EVENT", "inbox", event]).to_string().into(),
                    ))
                    .unwrap();
                }
                ws.send(Message::Text(json!(["EOSE", "inbox"]).to_string().into()))
                    .unwrap();
            }
        }
    });
    (url, handle)
}

fn wrapped(event: &VerifiedEvent, key: u8) -> Value {
    purity_wire::nostr::wrap(event, &[key; 32], &[0; 32]).unwrap()
}

#[test]
fn public_inbox_filters_events_locally_and_private_cursors_never_skip_receipts() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let claim = |scalar, nonce| {
        sign_public_claim(&values, scalar, nonce, |v| {
            v["created_at"] = now.to_string().into();
            v["expires_at"] = (now + 60).to_string().into();
        })
    };
    let valid = claim(2, 1);
    let own = claim(1, 2);
    let wrong = sign_public_claim(&values, 2, 3, |v| {
        v["created_at"] = now.to_string().into();
        v["expires_at"] = (now + 60).to_string().into();
        v["payload"]["receipt_body"]["trade_id"] = "ab".repeat(32).into();
    });
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    state["relay_inbox_cursors"] = json!({"private-fixture":"must-not-use"});
    journal.commit(&trade, revision, &state, &[]).unwrap();
    let pending = serde_json::to_value(journal.pending(&trade).unwrap()).unwrap();
    let (url, server) = public_relay(
        valid.author().into(),
        vec![
            wrapped(&own, 1),
            wrapped(&wrong, 2),
            wrapped(&valid, 3),
            wrapped(&valid, 4),
            json!({"kind":8787,"content":"not an event"}),
            {
                let mut forged = wrapped(&valid, 5);
                forged["tags"][2][1] = "00".repeat(32).into();
                forged
            },
        ],
        None,
    );
    let report = purity_swap_runtime::poll_public_receipt_relay_inbox(
        &mut journal,
        &limits(&values),
        &trade,
        &url,
        8,
    )
    .unwrap();
    server.join().unwrap();
    assert_eq!(
        (
            report.received,
            report.changed,
            report.duplicates,
            report.rejected
        ),
        (2, 1, 0, 1)
    );
    let (_, mut after) = journal.load(&trade).unwrap().unwrap();
    assert_eq!(
        after["peer_public_receipts"],
        json!([{"event":valid.value(),"received_at_utc":after["peer_public_receipts"][0]["received_at_utc"]}])
    );
    assert_eq!(
        after["relay_inbox_cursors"]["private-fixture"],
        "must-not-use"
    );
    assert_eq!(after["relay_inbox_cursors"].as_object().unwrap().len(), 2);
    after
        .as_object_mut()
        .unwrap()
        .remove("peer_public_receipts");
    after.as_object_mut().unwrap().remove("relay_inbox_cursors");
    state.as_object_mut().unwrap().remove("relay_inbox_cursors");
    assert_eq!(after, state);
    assert_eq!(
        serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
        pending
    );
}

#[test]
fn public_inbox_recovery_and_invalid_configuration_are_rejected_without_network() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let before = journal.load(&trade).unwrap().unwrap();
    for (url, limit) in [
        ("ws://example.org/ws", 8),
        ("ws://127.0.0.1:1/ws", 0),
        ("ws://127.0.0.1:1/ws", 65),
    ] {
        assert!(matches!(
            purity_swap_runtime::poll_public_receipt_relay_inbox(
                &mut journal,
                &limits(&values),
                &trade,
                url,
                limit
            ),
            Err(purity_swap_runtime::RelayInboxError::Binding)
        ));
        assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
    }
    let package = journal.export_recovery(&trade, &[59; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[59; 32]).unwrap();
    assert!(matches!(
        purity_swap_runtime::poll_public_receipt_relay_inbox(
            &mut restored,
            &limits(&values),
            &trade,
            "ws://127.0.0.1:1/ws",
            8
        ),
        Err(purity_swap_runtime::RelayInboxError::Binding)
    ));
}

#[test]
fn former_relay_cursor_resets_to_snapshot_and_deduplication_preserves_history() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let valid = sign_public_claim(&values, 2, 1, |v| {
        v["created_at"] = now.to_string().into();
        v["expires_at"] = (now + 60).to_string().into();
    });
    let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
        &journal,
        &trade,
        &limits(&values),
    )
    .unwrap();
    record_peer_public_trade_receipt(&mut journal, &agreement, &valid, now).unwrap();
    let (url, server) = public_relay(valid.author().into(), vec![wrapped(&valid, 3)], None);
    let source=purity_wire::digest("Purity/LocalPublicReceiptInbox/v1",&json!({"relay_url":url,"trade_id":trade,
        "network_context":values[2]["event"]["network_context"],"filter":{"message_types":["TRADE_RECEIPT"],"authors":[valid.author()]}})).unwrap();
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    state["relay_inbox_cursors"] = json!({source.clone():"first:7"});
    journal.commit(&trade, revision, &state, &[]).unwrap();
    let report = purity_swap_runtime::poll_public_receipt_relay_inbox(
        &mut journal,
        &limits(&values),
        &trade,
        &url,
        8,
    )
    .unwrap();
    server.join().unwrap();
    assert!(report.cursor_reset);
    assert_eq!(
        (
            report.received,
            report.changed,
            report.duplicates,
            report.rejected
        ),
        (1, 0, 1, 0)
    );
    let after = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(after["peer_public_receipts"], state["peer_public_receipts"]);
    assert_eq!(
        after["relay_inbox_cursors"][source],
        format!("{now}:{}", valid.id())
    );
}

#[test]
fn public_inbox_reads_from_before_the_cursor_in_signed_time_order() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let claim = |nonce, created: u64| {
        sign_public_claim(&values, 2, nonce, |v| {
            v["created_at"] = created.to_string().into();
            v["expires_at"] = (now + 60).to_string().into();
        })
    };
    let old = claim(1, now - 121);
    let earlier = claim(2, now - 10);
    let later = claim(3, now);
    let (url, server) = public_relay(
        later.author().into(),
        vec![wrapped(&later, 1), wrapped(&old, 2), wrapped(&earlier, 3)],
        Some(now - 120),
    );
    let source=purity_wire::digest("Purity/LocalPublicReceiptInbox/v1",&json!({"relay_url":url,"trade_id":trade,
        "network_context":values[2]["event"]["network_context"],"filter":{"message_types":["TRADE_RECEIPT"],"authors":[later.author()]}})).unwrap();
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    let cursor = format!("{now}:{}", later.id());
    state["relay_inbox_cursors"] = json!({source.clone():cursor});
    journal.commit(&trade, revision, &state, &[]).unwrap();
    let report = purity_swap_runtime::poll_public_receipt_relay_inbox(
        &mut journal,
        &limits(&values),
        &trade,
        &url,
        1,
    )
    .unwrap();
    server.join().unwrap();
    assert!(!report.cursor_reset);
    assert_eq!((report.received, report.changed), (2, 2));
    let after = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(after["peer_public_receipts"][0]["event"], *earlier.value());
    assert_eq!(after["relay_inbox_cursors"][source], cursor);
}

#[test]
fn public_inbox_preserves_signed_transcript_recovery_errors() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let before = journal.load(&trade).unwrap().unwrap();
    let mut incompatible = limits(&values);
    incompatible.base_dust = u64::MAX;
    assert!(matches!(
        purity_swap_runtime::poll_public_receipt_relay_inbox(
            &mut journal,
            &incompatible,
            &trade,
            "ws://127.0.0.1:1/ws",
            8
        ),
        Err(purity_swap_runtime::RelayInboxError::Journal(
            purity_swap_runtime::Error::Conflict
        ))
    ));
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn wrong_trade_claim(values: &Value, nonce: u8, created: u64, now: u64) -> VerifiedEvent {
    sign_public_claim(values, 2, nonce, |v| {
        v["created_at"] = created.to_string().into();
        v["expires_at"] = (now + 600).to_string().into();
        v["payload"]["receipt_body"]["trade_id"] = "ab".repeat(32).into();
    })
}

fn poll_once(
    journal: &mut Journal,
    values: &Value,
    trade: &str,
    url: &str,
    max: usize,
) -> purity_swap_runtime::RelayInboxPoll {
    purity_swap_runtime::poll_public_receipt_relay_inbox(journal, &limits(values), trade, url, max)
        .unwrap()
}

#[test]
fn single_event_pages_advance_past_events_sharing_one_second() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = unix_now();
    let valid = sign_public_claim(&values, 2, 9, |v| {
        v["created_at"] = (now - 5).to_string().into();
        v["expires_at"] = (now + 600).to_string().into();
    });
    let mut stored = vec![wrapped(&valid, 1)];
    for nonce in 1..=3 {
        stored.push(wrapped(
            &wrong_trade_claim(&values, nonce, now - 5, now),
            nonce + 1,
        ));
    }
    let (url, server) = nostr_relay(valid.author().into(), stored, None, 4, 500, vec![]);
    let reports: Vec<_> = (0..4)
        .map(|_| poll_once(&mut journal, &values, &trade, &url, 1))
        .collect();
    server.join().unwrap();
    assert_eq!(reports.iter().map(|r| r.changed).sum::<usize>(), 1);
    let after = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(after["peer_public_receipts"][0]["event"], *valid.value());
}

#[test]
fn a_later_event_is_delivered_after_the_cursor_event() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = unix_now();
    let junk = wrong_trade_claim(&values, 1, now - 400, now);
    let valid = sign_public_claim(&values, 2, 9, |v| {
        v["created_at"] = (now - 100).to_string().into();
        v["expires_at"] = (now + 600).to_string().into();
    });
    let (url, server) = nostr_relay(
        valid.author().into(),
        vec![wrapped(&junk, 1), wrapped(&valid, 2)],
        None,
        2,
        500,
        vec![],
    );
    let first = poll_once(&mut journal, &values, &trade, &url, 1);
    let second = poll_once(&mut journal, &values, &trade, &url, 1);
    server.join().unwrap();
    assert_eq!((first.received, first.rejected), (1, 1));
    assert_eq!(second.changed, 1);
}

#[test]
fn a_relay_capping_results_still_yields_the_oldest_events_first() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = unix_now();
    let valid = sign_public_claim(&values, 2, 255, |v| {
        v["created_at"] = (now - 500).to_string().into();
        v["expires_at"] = (now + 600).to_string().into();
    });
    let mut stored = vec![wrapped(&valid, 1)];
    for nonce in 0..150u8 {
        stored.push(wrapped(
            &wrong_trade_claim(&values, nonce, now - 400 + u64::from(nonce), now),
            2,
        ));
    }
    let (url, server) = nostr_relay(valid.author().into(), stored, None, 1, 100, vec![]);
    let report = poll_once(&mut journal, &values, &trade, &url, 8);
    server.join().unwrap();
    assert_eq!(
        (report.received, report.changed, report.rejected),
        (8, 1, 7)
    );
    let after = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(after["peer_public_receipts"][0]["event"], *valid.value());
}

#[test]
fn relay_auth_challenges_and_oversized_messages_do_not_break_a_page() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let now = unix_now();
    let valid = sign_public_claim(&values, 2, 9, |v| {
        v["created_at"] = now.to_string().into();
        v["expires_at"] = (now + 600).to_string().into();
    });
    let mut huge = wrapped(&valid, 2);
    huge["content"] = "x".repeat(70_000).into();
    let preface = vec![json!(["AUTH", "challenge"]).to_string()];
    let (url, server) = nostr_relay(
        valid.author().into(),
        vec![huge, wrapped(&valid, 1)],
        None,
        1,
        500,
        preface,
    );
    let report = poll_once(&mut journal, &values, &trade, &url, 8);
    server.join().unwrap();
    assert_eq!(report.changed, 1);
}
