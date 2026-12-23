use purity_swap::{validate_signed_agreement, ApprovedAssetLimits, SignedAgreement};
use purity_swap_runtime::{record_peer_ready, Action, Journal, SqliteCheckpointStore};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const NOW: u64 = 1_800_000_001;

fn fixture(local_initiator: bool) -> (Journal, SignedAgreement, Value, VerifiedEvent) {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |i: usize| {
        purity_wire::verify(
            &serde_json::to_vec(&events[i]["event"]).unwrap(),
            VerifyTime {
                now: NOW,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let context = &events[0]["event"]["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&verify(0), &verify(1), &verify(2), &limits).unwrap();
    let local = verify(if local_initiator { 6 } else { 7 });
    let peer = verify(if local_initiator { 7 } else { 6 });
    let leg = |first: bool| {
        let leg = if first {
            agreement.validated().first()
        } else {
            agreement.validated().second()
        };
        let start = local.value()["payload"]["observation_start"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["chain_profile"] == leg.chain_profile)
            .unwrap();
        json!({"chain_profile":leg.chain_profile,"script_pubkey":hex::encode(leg.htlc.script_pubkey().as_bytes()),"from_height":start["height"],"from_block_hash":start["block_hash"]})
    };
    let state = json!({"ready_sent":true,"watch_installed":true,"ready_event":local.value(),"ready_event_id":local.id(),
        "watch_plan":{"agreement_id":agreement.validated().agreement_id(),"first":leg(true),"second":leg(false)},
        "signed_agreement_transcript":{"version":"1","verified_at_utc":NOW.to_string(),"future_tolerance_seconds":"0",
            "order":events[0]["event"],"take":events[1]["event"],"accept":events[2]["event"]}});
    let mut journal = Journal::memory().unwrap();
    journal
        .commit(
            agreement.validated().trade_id(),
            0,
            &state,
            &[Action {
                id: local.id().into(),
                payload: json!({"type":"READY","event":local.value()}),
            }],
        )
        .unwrap();
    (journal, agreement, state, peer)
}

fn resign(peer: &VerifiedEvent, change: impl FnOnce(&mut Value), signer: u8) -> VerifiedEvent {
    let mut body = peer.value().clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    change(&mut body);
    let mut key = [0; 32];
    key[31] = signer;
    let pair =
        bitcoin::secp256k1::Keypair::from_seckey_slice(&bitcoin::secp256k1::Secp256k1::new(), &key)
            .unwrap();
    body["author_pubkey"] = pair.x_only_public_key().0.to_string().into();
    let now = purity_wire::uint(&body["created_at"]).unwrap();
    purity_wire::sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap()
}

#[test]
fn standalone_ready_both_roles_is_idempotent_and_never_creates_money_actions() {
    for local_initiator in [true, false] {
        let (mut journal, agreement, mut expected, peer) = fixture(local_initiator);
        let trade = agreement.validated().trade_id();
        let pending = journal.pending(trade).unwrap();
        assert!(record_peer_ready(&mut journal, &agreement, &peer, NOW).unwrap());
        expected["peer_ready_event"] = peer.value().clone();
        expected["peer_ready_event_id"] = peer.id().into();
        assert_eq!(journal.load(trade).unwrap().unwrap(), (2, expected));
        assert!(!record_peer_ready(&mut journal, &agreement, &peer, NOW).unwrap());
        assert_eq!(journal.load(trade).unwrap().unwrap().0, 2);
        assert_eq!(
            serde_json::to_value(journal.pending(trade).unwrap()).unwrap(),
            serde_json::to_value(pending).unwrap()
        );
    }
}

#[test]
fn ready_intake_rejects_wrong_author_role_agreement_context_profiles_and_future() {
    let (mut journal, agreement, _, peer) = fixture(true);
    let before = journal.load(agreement.validated().trade_id()).unwrap();
    let variants = [
        resign(&peer, |_| {}, 3),
        resign(
            &peer,
            |b| b["payload"]["sender_role"] = "Initiator".into(),
            2,
        ),
        resign(
            &peer,
            |b| b["payload"]["agreement_id"] = "11".repeat(32).into(),
            2,
        ),
        resign(&peer, |b| b["network_context"] = "11".repeat(32).into(), 2),
        resign(
            &peer,
            |b| b["payload"]["capabilities"][0]["chain_profile"] = "00".repeat(32).into(),
            2,
        ),
        resign(&peer, |b| b["created_at"] = (NOW + 1).to_string().into(), 2),
    ];
    for candidate in variants {
        assert!(record_peer_ready(&mut journal, &agreement, &candidate, NOW).is_err());
        assert_eq!(
            journal.load(agreement.validated().trade_id()).unwrap(),
            before
        );
    }
}

#[test]
fn ready_intake_requires_transcript_local_ready_and_historical_pair_validity() {
    let (mut journal, agreement, original, peer) = fixture(true);
    let mut without_transcript = original;
    without_transcript
        .as_object_mut()
        .unwrap()
        .remove("signed_agreement_transcript");
    let mut missing_transcript = Journal::memory().unwrap();
    let local = &without_transcript["ready_event"];
    missing_transcript
        .commit(
            agreement.validated().trade_id(),
            0,
            &without_transcript,
            &[Action {
                id: local["event_id"].as_str().unwrap().into(),
                payload: json!({"type":"READY","event":local}),
            }],
        )
        .unwrap();
    assert!(record_peer_ready(&mut missing_transcript, &agreement, &peer, NOW).is_err());
    let expired_pair = resign(
        &peer,
        |b| {
            b["created_at"] = agreement.validated().first_funding_utc().to_string().into();
            b["expires_at"] = (agreement.validated().first_funding_utc() + 10)
                .to_string()
                .into();
        },
        2,
    );
    assert!(record_peer_ready(
        &mut journal,
        &agreement,
        &expired_pair,
        agreement.validated().first_funding_utc()
    )
    .is_err());
    let expired_before_local = resign(
        &peer,
        |b| {
            b["created_at"] = (NOW - 11).to_string().into();
            b["expires_at"] = (NOW - 6).to_string().into();
        },
        2,
    );
    assert!(record_peer_ready(&mut journal, &agreement, &expired_before_local, NOW).is_err());
    for state in [
        json!({}),
        json!({"ready_sent":false}),
        json!({"ready_sent":false,"watch_installed":true}),
    ] {
        let mut missing = Journal::memory().unwrap();
        missing
            .commit(agreement.validated().trade_id(), 0, &state, &[])
            .unwrap();
        assert!(record_peer_ready(&mut missing, &agreement, &peer, NOW).is_err());
        assert_eq!(
            missing
                .load(agreement.validated().trade_id())
                .unwrap()
                .unwrap(),
            (1, state)
        );
    }
}

#[test]
fn conflicting_ready_never_replaces_first_signed_event() {
    let (mut journal, agreement, _, peer) = fixture(true);
    record_peer_ready(&mut journal, &agreement, &peer, NOW).unwrap();
    let conflicting = resign(&peer, |b| b["nonce"] = "77".repeat(32).into(), 2);
    let before = journal.load(agreement.validated().trade_id()).unwrap();
    assert!(record_peer_ready(&mut journal, &agreement, &conflicting, NOW).is_err());
    assert_eq!(
        journal.load(agreement.validated().trade_id()).unwrap(),
        before
    );
}

#[test]
fn late_ready_is_observation_only_and_preserves_pause_and_recovery_isolation() {
    let (mut journal, agreement, _, peer) = fixture(false);
    let trade = agreement.validated().trade_id();
    let (revision, mut state) = journal.load(trade).unwrap().unwrap();
    state["watch_reorg_pending"] = json!({"first":true,"second":true});
    journal.commit(trade, revision, &state, &[]).unwrap();
    let package = journal.export_recovery(trade, &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[7; 32]).unwrap();
    assert!(record_peer_ready(
        &mut restored,
        &agreement,
        &peer,
        agreement.validated().first_funding_utc() + 100
    )
    .unwrap());
    let (_, state) = restored.load(trade).unwrap().unwrap();
    assert_eq!(state["recovery_only"], true);
    assert_eq!(
        state["watch_reorg_pending"],
        json!({"first":true,"second":true})
    );
    assert!(restored.pending(trade).unwrap().is_empty());
    assert!(state.get("frozen_funding").is_none());
}

#[test]
fn ready_intake_and_duplicate_require_current_writer_after_takeover() {
    let (_, agreement, state, peer) = fixture(true);
    let trade = agreement.validated().trade_id();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let mut old = Journal::create_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    let local = &state["ready_event"];
    old.commit(
        trade,
        0,
        &state,
        &[Action {
            id: local["event_id"].as_str().unwrap().into(),
            payload: json!({"type":"READY","event":local}),
        }],
    )
    .unwrap();
    record_peer_ready(&mut old, &agreement, &peer, NOW).unwrap();
    let mut current = Journal::open_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert!(record_peer_ready(&mut old, &agreement, &peer, NOW).is_err());
    assert!(!record_peer_ready(&mut current, &agreement, &peer, NOW).unwrap());
    let (_, saved) = current.load(trade).unwrap().unwrap();
    assert_eq!(saved["peer_ready_event"], *peer.value());
}

#[test]
fn historical_ready_after_peer_abort_preserves_termination_and_existing_outbox() {
    let (mut journal, agreement, _, peer) = fixture(false);
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let abort = purity_wire::verify(
        &serde_json::to_vec(&events[9]["event"]).unwrap(),
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    purity_swap_runtime::record_peer_abort(&mut journal, &agreement, &abort, NOW).unwrap();
    let trade = agreement.validated().trade_id();
    let (revision, mut expected) = journal.load(trade).unwrap().unwrap();
    assert!(record_peer_ready(
        &mut journal,
        &agreement,
        &peer,
        agreement.validated().first_funding_utc() + 100
    )
    .unwrap());
    expected["peer_ready_event"] = peer.value().clone();
    expected["peer_ready_event_id"] = peer.id().into();
    assert_eq!(
        journal.load(trade).unwrap().unwrap(),
        (revision + 1, expected)
    );
    assert!(journal.pending(trade).unwrap().is_empty());
}

fn encrypted_peer_event(
    journal: &Journal,
    agreement: &SignedAgreement,
    peer: &VerifiedEvent,
    nonce: u8,
) -> Value {
    let (_, state) = journal
        .load(agreement.validated().trade_id())
        .unwrap()
        .unwrap();
    let transcript = &state["signed_agreement_transcript"];
    let local_maker = state["ready_event"]["author_pubkey"] == transcript["order"]["author_pubkey"];
    let contact = &transcript[if local_maker { "order" } else { "take" }]["payload"]["contact"];
    let mut key = [0; 32];
    key[31] = if local_maker { 2 } else { 1 };
    purity_wire::seal_private(
        peer,
        contact,
        purity_wire::SealKeys {
            signing_key: &key,
            nonce: &[nonce; 32],
            entropy: &[nonce + 1; 32],
            aux: &[0; 32],
        },
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap()
    .value()
    .clone()
}

fn private_assets<'a>(state: &'a Value) -> ApprovedAssetLimits<'a> {
    let c = &state["signed_agreement_transcript"]["order"]["payload"]["context"];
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

#[test]
fn private_ready_pins_signed_contact_and_deduplicates_inner_id_after_reencryption() {
    for initiator in [true, false] {
        let (mut journal, agreement, state, peer) = fixture(initiator);
        let trade = agreement.validated().trade_id();
        let assets = private_assets(&state);
        let mut key = [0; 32];
        key[31] = if initiator { 21 } else { 22 };
        let first = encrypted_peer_event(&journal, &agreement, &peer, 80);
        let other = encrypted_peer_event(&journal, &agreement, &peer, 82);
        assert_ne!(first["event_id"], other["event_id"]);
        let time = VerifyTime {
            now: NOW,
            future_tolerance: 0,
        };
        let result = purity_swap_runtime::receive_private_swap_event(
            &mut journal,
            &assets,
            trade,
            &serde_json::to_vec(&first).unwrap(),
            &key,
            time,
        )
        .unwrap();
        assert!(result.changed);
        assert_eq!(result.inner_event_id, peer.id());
        assert_eq!(result.message_type, "READY");
        let after = journal.load(trade).unwrap();
        let duplicate = purity_swap_runtime::receive_private_swap_event(
            &mut journal,
            &assets,
            trade,
            &serde_json::to_vec(&other).unwrap(),
            &key,
            time,
        )
        .unwrap();
        assert!(!duplicate.changed);
        assert_eq!(journal.load(trade).unwrap(), after);
    }
}

#[test]
fn private_intake_rejects_plaintext_wrong_key_signature_and_expired_envelope_without_mutation() {
    let (mut journal, agreement, state, peer) = fixture(true);
    let assets = private_assets(&state);
    let trade = agreement.validated().trade_id();
    let mut key = [0; 32];
    key[31] = 21;
    let outer = encrypted_peer_event(&journal, &agreement, &peer, 84);
    let mut tampered = outer.clone();
    tampered["signature"] = "00".repeat(64).into();
    let before = journal.load(trade).unwrap();
    for (value, recipient, now) in [
        (peer.value(), key, NOW),
        (&outer, [0; 32], NOW),
        (&tampered, key, NOW),
        (
            &outer,
            key,
            purity_wire::uint(&outer["expires_at"]).unwrap(),
        ),
    ] {
        assert!(purity_swap_runtime::receive_private_swap_event(
            &mut journal,
            &assets,
            trade,
            &serde_json::to_vec(value).unwrap(),
            &recipient,
            VerifyTime {
                now,
                future_tolerance: 0
            }
        )
        .is_err());
        assert_eq!(journal.load(trade).unwrap(), before);
    }
}

#[test]
fn encrypted_recovery_intake_is_observation_only_and_unsupported_messages_fail_closed() {
    let (journal, agreement, state, peer) = fixture(true);
    let assets = private_assets(&state);
    let trade = agreement.validated().trade_id();
    let mut key = [0; 32];
    key[31] = 21;
    let package = journal.export_recovery(trade, &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[7; 32]).unwrap();
    let outer = encrypted_peer_event(&restored, &agreement, &peer, 86);
    purity_swap_runtime::receive_private_swap_event(
        &mut restored,
        &assets,
        trade,
        &serde_json::to_vec(&outer).unwrap(),
        &key,
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let (_, saved) = restored.load(trade).unwrap().unwrap();
    assert_eq!(saved["recovery_only"], true);
    assert!(restored.pending(trade).unwrap().is_empty());
    let private: Value =
        serde_json::from_str(include_str!("../../../test-vectors/private.json")).unwrap();
    let before = restored.load(trade).unwrap();
    assert!(purity_swap_runtime::receive_private_swap_event(
        &mut restored,
        &assets,
        trade,
        &serde_json::to_vec(&private["outer"]).unwrap(),
        &key,
        VerifyTime {
            now: NOW,
            future_tolerance: 0
        }
    )
    .is_err());
    assert_eq!(restored.load(trade).unwrap(), before);
}

#[test]
fn relay_inbox_policy_and_recipient_are_checked_before_connecting() {
    for url in [
        "ws://127.0.0.1:8787/ws",
        "ws://[::1]:8787/ws",
        "wss://relay.example/ws",
    ] {
        assert!(purity_swap_runtime::valid_private_relay_url(url));
    }
    for url in [
        "http://127.0.0.1:8787/ws",
        "ws://relay.example/ws",
        "ws://user:pass@127.0.0.1/ws",
        "wss://relay.example/ws#fragment",
        "invalid",
    ] {
        assert!(!purity_swap_runtime::valid_private_relay_url(url));
    }
    let (mut journal, agreement, state, _) = fixture(true);
    let assets = private_assets(&state);
    let trade = agreement.validated().trade_id();
    let before = journal.load(trade).unwrap();
    for (url, key, limit) in [
        ("ws://127.0.0.1:1/ws", [0; 32], 64),
        ("ws://relay.example/ws", [0; 32], 64),
        ("ws://127.0.0.1:1/ws", [0; 32], 0),
        ("ws://127.0.0.1:1/ws", [0; 32], 65),
    ] {
        assert!(matches!(
            purity_swap_runtime::poll_private_relay_inbox(
                &mut journal,
                &assets,
                trade,
                url,
                &key,
                limit
            ),
            Err(purity_swap_runtime::RelayInboxError::Binding)
        ));
        assert_eq!(journal.load(trade).unwrap(), before);
    }
}

#[test]
fn relay_former_cursor_reset_and_slow_relay_preserve_funds_state() {
    use std::{
        net::TcpListener,
        time::{Duration, Instant},
    };
    use tokio_tungstenite::tungstenite::{accept, Message};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for since in [None, Some(0u64), None] {
            let (stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            let mut ws = accept(stream).unwrap();
            let request: Value =
                serde_json::from_str(ws.read().unwrap().to_text().unwrap()).unwrap();
            assert_eq!(request[0], "REQ");
            assert_eq!(request[1], "inbox");
            assert!(request[2].get("kinds").is_none());
            assert_eq!(request[2]["limit"], json!(100));
            assert_eq!(request[2]["#b"].as_array().unwrap().len(), 1);
            assert!(request[2].get("#y").is_none());
            assert!(request[2].get("#u").is_none());
            assert_eq!(request[2].get("since").and_then(Value::as_u64), since);
            ws.send(Message::Text(json!(["EOSE", "inbox"]).to_string().into()))
                .unwrap();
        }
        let (_stream, _) = listener.accept().unwrap();
        std::thread::sleep(Duration::from_secs(4));
    });
    let (mut journal, agreement, state, _) = fixture(true);
    let assets = private_assets(&state);
    let trade = agreement.validated().trade_id();
    let mut key = [0; 32];
    key[31] = 21;
    let first =
        purity_swap_runtime::poll_private_relay_inbox(&mut journal, &assets, trade, &url, &key, 2)
            .unwrap();
    assert_eq!(first.received, 0);
    assert!(!first.cursor_reset);
    let (_, saved) = journal.load(trade).unwrap().unwrap();
    assert!(saved["relay_inbox_cursors"]
        .as_object()
        .unwrap()
        .values()
        .all(|c| *c == format!("0:{}", "0".repeat(64))));
    let second =
        purity_swap_runtime::poll_private_relay_inbox(&mut journal, &assets, trade, &url, &key, 2)
            .unwrap();
    assert!(!second.cursor_reset);
    let (revision, mut saved) = journal.load(trade).unwrap().unwrap();
    for cursor in saved["relay_inbox_cursors"]
        .as_object_mut()
        .unwrap()
        .values_mut()
    {
        *cursor = "first:0".into();
    }
    journal.commit(trade, revision, &saved, &[]).unwrap();
    let third =
        purity_swap_runtime::poll_private_relay_inbox(&mut journal, &assets, trade, &url, &key, 2)
            .unwrap();
    assert!(third.cursor_reset);
    let before = journal.load(trade).unwrap();
    let started = Instant::now();
    assert!(matches!(
        purity_swap_runtime::poll_private_relay_inbox(&mut journal, &assets, trade, &url, &key, 2),
        Err(purity_swap_runtime::RelayInboxError::Transport)
    ));
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(journal.load(trade).unwrap(), before);
    let (_, mut saved) = journal.load(trade).unwrap().unwrap();
    saved.as_object_mut().unwrap().remove("relay_inbox_cursors");
    assert_eq!(saved, state);
    server.join().unwrap();
}

#[test]
fn private_abort_and_ack_use_existing_termination_bindings_and_replay_rules() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |index: usize| {
        purity_wire::verify(
            &serde_json::to_vec(&vectors[index]["event"]).unwrap(),
            VerifyTime {
                now: NOW,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let abort = verify(9);
    let ack = verify(10);
    for local_maker in [false, true] {
        let (mut journal, agreement, state, _) = fixture(local_maker);
        let assets = private_assets(&state);
        let trade = agreement.validated().trade_id();
        let mut key = [0; 32];
        key[31] = if local_maker { 21 } else { 22 };
        let inner = if local_maker {
            purity_swap_runtime::stage_local_abort(&mut journal, &agreement, &abort, NOW).unwrap();
            &ack
        } else {
            &abort
        };
        let outer = encrypted_peer_event(&journal, &agreement, inner, 90);
        let result = purity_swap_runtime::receive_private_swap_event(
            &mut journal,
            &assets,
            trade,
            &serde_json::to_vec(&outer).unwrap(),
            &key,
            VerifyTime {
                now: NOW,
                future_tolerance: 0,
            },
        )
        .unwrap();
        assert!(result.changed);
        assert_eq!(result.message_type, inner.kind());
        let before = journal.load(trade).unwrap();
        let replay = encrypted_peer_event(&journal, &agreement, inner, 92);
        let result = purity_swap_runtime::receive_private_swap_event(
            &mut journal,
            &assets,
            trade,
            &serde_json::to_vec(&replay).unwrap(),
            &key,
            VerifyTime {
                now: NOW,
                future_tolerance: 0,
            },
        )
        .unwrap();
        assert!(!result.changed);
        assert_eq!(journal.load(trade).unwrap(), before);
        assert!(journal
            .load(trade)
            .unwrap()
            .unwrap()
            .1
            .get("frozen_funding")
            .is_none());
    }
}

#[test]
fn private_sender_pins_local_identity_and_peer_signed_contact_for_both_roles() {
    for initiator in [true, false] {
        let (journal, agreement, state, _) = fixture(initiator);
        let assets = private_assets(&state);
        let mut key = [0; 32];
        key[31] = if initiator { 1 } else { 2 };
        let sender = purity_swap_runtime::private_swap_sender(
            &journal,
            &assets,
            agreement.validated().trade_id(),
            &key,
        )
        .unwrap();
        assert_eq!(sender.author_pubkey, state["ready_event"]["author_pubkey"]);
        let peer_contact = &state["signed_agreement_transcript"]
            [if initiator { "take" } else { "order" }]["payload"]["contact"];
        assert_eq!(sender.recipient_mailbox, peer_contact["recipient_mailbox"]);
        key[31] = 3;
        assert!(purity_swap_runtime::private_swap_sender(
            &journal,
            &assets,
            agreement.validated().trade_id(),
            &key
        )
        .is_err());
        assert_eq!(
            journal
                .load(agreement.validated().trade_id())
                .unwrap()
                .unwrap()
                .1,
            state
        );
    }
}

#[test]
fn private_control_dispatch_obeys_recovery_pause_and_pending_evidence_without_network() {
    use purity_swap_runtime::PrivateControlKind;
    for recovery in [false, true] {
        let (mut journal, agreement, mut state, _) = fixture(true);
        let trade = agreement.validated().trade_id();
        if recovery {
            state["recovery_only"] = true.into();
        } else {
            state["watch_reorg_pending"] = json!({"first":true,"second":false});
        }
        journal.commit(trade, 1, &state, &[]).unwrap();
        let assets = private_assets(&state);
        let mut key = [0; 32];
        key[31] = 1;
        let result = purity_swap_runtime::dispatch_private_relay_control(
            &mut journal,
            &assets,
            trade,
            PrivateControlKind::Ready,
            &["ws://127.0.0.1:1/ws".into()],
            &key,
        )
        .unwrap();
        assert_eq!(
            result.status,
            if recovery { "isolated" } else { "risk_paused" }
        );
        assert_eq!(result.attempts, 0);
        assert!(journal
            .has_unacked_action(trade, state["ready_event_id"].as_str().unwrap())
            .unwrap());
        assert_eq!(journal.load(trade).unwrap().unwrap().1, state);
    }
    let (mut journal, agreement, state, _) = fixture(true);
    let assets = private_assets(&state);
    let trade = agreement.validated().trade_id();
    let mut key = [0; 32];
    key[31] = 1;
    for kind in [PrivateControlKind::Abort, PrivateControlKind::AbortAck] {
        let result = purity_swap_runtime::dispatch_private_relay_control(
            &mut journal,
            &assets,
            trade,
            kind,
            &["ws://127.0.0.1:1/ws".into()],
            &key,
        )
        .unwrap();
        assert_eq!(result.status, "no_pending");
        assert_eq!(result.attempts, 0);
    }
    for urls in [
        vec![],
        vec!["ws://example.org/ws".into()],
        vec!["ws://127.0.0.1:1/ws".into(); 2],
    ] {
        assert!(purity_swap_runtime::dispatch_private_relay_control(
            &mut journal,
            &assets,
            trade,
            PrivateControlKind::Ready,
            &urls,
            &key
        )
        .is_err());
    }
    assert_eq!(journal.load(trade).unwrap().unwrap().1, state);
}

#[test]
fn private_control_transport_failure_keeps_exact_ready_pending_and_does_not_prepare_funds() {
    use purity_swap_runtime::PrivateControlKind;
    let (_, agreement, mut state, peer) = fixture(false);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let ready = resign(
        &peer,
        |v| {
            v["created_at"] = (now - 1).to_string().into();
            v["expires_at"] = (now + 300).to_string().into();
            v["payload"]["sender_role"] = "Participant".into();
        },
        2,
    );
    state["ready_event"] = ready.value().clone();
    state["ready_event_id"] = ready.id().into();
    let mut journal = Journal::memory().unwrap();
    let trade = agreement.validated().trade_id();
    journal
        .commit(
            trade,
            0,
            &state,
            &[Action {
                id: ready.id().into(),
                payload: json!({"type":"READY","event":ready.value()}),
            }],
        )
        .unwrap();
    let assets = private_assets(&state);
    let mut key = [0; 32];
    key[31] = 2;
    let before = journal.load(trade).unwrap().unwrap();
    let result = purity_swap_runtime::dispatch_private_relay_control(
        &mut journal,
        &assets,
        trade,
        PrivateControlKind::Ready,
        &["ws://127.0.0.1:1/ws".into(), "ws://127.0.0.1:2/ws".into()],
        &key,
    )
    .unwrap();
    assert_eq!(result.status, "retryable");
    assert_eq!(result.attempts, 2);
    assert_eq!(result.accepted_relays, 0);
    assert!(journal.has_unacked_action(trade, ready.id()).unwrap());
    assert_eq!(journal.load(trade).unwrap().unwrap(), before);
    for (created, expires, expected) in [
        (now - 600, now - 1, "expired"),
        (now + 600, now + 900, "binding_rejected"),
    ] {
        let stale = resign(
            &ready,
            |v| {
                v["created_at"] = created.to_string().into();
                v["expires_at"] = expires.to_string().into();
            },
            2,
        );
        let mut snapshot = state.clone();
        snapshot["ready_event"] = stale.value().clone();
        snapshot["ready_event_id"] = stale.id().into();
        let mut restored = Journal::memory().unwrap();
        restored
            .commit(
                trade,
                0,
                &snapshot,
                &[Action {
                    id: stale.id().into(),
                    payload: json!({"type":"READY","event":stale.value()}),
                }],
            )
            .unwrap();
        let assets = private_assets(&snapshot);
        let result = purity_swap_runtime::dispatch_private_relay_control(
            &mut restored,
            &assets,
            trade,
            PrivateControlKind::Ready,
            &["ws://127.0.0.1:1/ws".into()],
            &key,
        );
        if expected == "expired" {
            let report = result.unwrap();
            assert_eq!(report.status, expected);
            assert_eq!(report.attempts, 0);
        } else {
            assert!(matches!(
                result,
                Err(purity_swap_runtime::PrivateRelayDispatchError::Binding)
            ));
        }
        assert_eq!(restored.load(trade).unwrap().unwrap().1, snapshot);
        assert!(restored.has_unacked_action(trade, stale.id()).unwrap());
    }
}

#[test]
fn native_funding_notice_never_creates_funding_when_only_ready_exists() {
    for initiator in [true, false] {
        let (mut journal, agreement, state, peer) = fixture(initiator);
        let assets = private_assets(&state);
        let trade = agreement.validated().trade_id();
        record_peer_ready(&mut journal, &agreement, &peer, NOW).unwrap();
        let before = journal.load(trade).unwrap();
        let pending = serde_json::to_value(journal.pending(trade).unwrap()).unwrap();
        let mut key = [0; 32];
        key[31] = if initiator { 1 } else { 2 };
        assert!(purity_swap_runtime::prepare_local_funding_notice(
            &mut journal,
            &assets,
            trade,
            &key,
            3600,
            NOW
        )
        .is_err());
        assert_eq!(journal.load(trade).unwrap(), before);
        assert_eq!(
            serde_json::to_value(journal.pending(trade).unwrap()).unwrap(),
            pending
        );
    }
}
