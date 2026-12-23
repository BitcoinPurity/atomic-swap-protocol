use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    prepare_local_abort, prepare_local_abort_ack, record_peer_abort, record_peer_abort_ack, Action,
    Journal, LocalAbortRequest,
};
use purity_wire::VerifyTime;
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
fn seed(events: &Value, scalar: u8) -> (Journal, String, [u8; 32]) {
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
    let mut key = [0; 32];
    key[31] = scalar;
    (journal, trade, key)
}
fn request(trade: &str) -> LocalAbortRequest<'_> {
    LocalAbortRequest {
        trade_id: trade,
        phase: "WAIT_INITIATOR_CONFIRMATIONS",
        reason_code: "USER_ABORT",
        lifetime_seconds: 300,
    }
}
#[test]
fn native_abort_and_ack_both_roles_bind_exact_persisted_evidence_without_funds_permission() {
    let events = events();
    let limits = limits(&events);
    for scalar in [1, 2] {
        let (mut owner, trade, key) = seed(&events, scalar);
        let (mut peer, _, peer_key) = seed(&events, 3 - scalar);
        let agreement =
            purity_swap_runtime::recover_signed_agreement_transcript(&owner, &trade, &limits)
                .unwrap();
        let original = owner.load(&trade).unwrap().unwrap().1;
        let abort = prepare_local_abort(&mut owner, &limits, request(&trade), &key, NOW).unwrap();
        assert_eq!(abort.kind(), "ABORT");
        assert_eq!(abort.value()["payload"]["known_transactions"], json!([]));
        assert_eq!(abort.value()["payload"]["reason_code"], "USER_ABORT");
        let (revision, state) = owner.load(&trade).unwrap().unwrap();
        assert_eq!(state["watch_plan"], original["watch_plan"]);
        assert_eq!(state["local_abort_event"], *abort.value());
        assert_ne!(state["funding_released"], true);
        assert_ne!(state["secret_exposure_possible"], true);
        assert!(owner.has_unacked_action(&trade, abort.id()).unwrap());
        assert_eq!(
            owner
                .pending(&trade)
                .unwrap()
                .iter()
                .filter(|a| a.payload["type"] == "READY")
                .count(),
            0
        );
        let again = prepare_local_abort(
            &mut owner,
            &limits,
            LocalAbortRequest {
                reason_code: "DIFFERENT",
                ..request(&trade)
            },
            &key,
            NOW + 4000,
        )
        .unwrap();
        assert_eq!(again.value(), abort.value());
        assert_eq!(owner.load(&trade).unwrap().unwrap().0, revision);
        assert!(record_peer_abort(&mut peer, &agreement, &abort, NOW).unwrap());
        for (ttl, time, signer) in [
            (0, NOW, scalar),
            (3601, NOW, scalar),
            (300, NOW, scalar),
            (300, NOW - 2, 3 - scalar),
        ] {
            let before = peer.load(&trade).unwrap();
            let mut wrong = [0; 32];
            wrong[31] = signer;
            assert!(
                prepare_local_abort_ack(&mut peer, &limits, &trade, &wrong, ttl, time).is_err()
            );
            assert_eq!(peer.load(&trade).unwrap(), before);
        }
        let ack = prepare_local_abort_ack(&mut peer, &limits, &trade, &peer_key, 300, NOW).unwrap();
        assert_eq!(ack.kind(), "ABORT_ACK");
        assert_eq!(ack.value()["payload"]["abort_id"], abort.id());
        assert_eq!(ack.value()["payload"]["stopped_actions"], json!([]));
        assert!(peer.has_unacked_action(&trade, ack.id()).unwrap());
        let before = peer.load(&trade).unwrap();
        assert_eq!(
            prepare_local_abort_ack(&mut peer, &limits, &trade, &peer_key, 300, NOW + 4000)
                .unwrap()
                .value(),
            ack.value()
        );
        assert_eq!(peer.load(&trade).unwrap(), before);
        assert!(record_peer_abort_ack(&mut owner, &agreement, &ack, NOW).unwrap());
        for (journal, event) in [(&owner, &abort), (&peer, &ack)] {
            purity_wire::verify(
                &purity_wire::canonical(event.value()).unwrap(),
                VerifyTime {
                    now: NOW,
                    future_tolerance: 0,
                },
            )
            .unwrap();
            let backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
            let mut restored = Journal::memory().unwrap();
            restored.import_recovery(&backup, &[7; 32]).unwrap();
            assert!(restored.pending(&trade).unwrap().is_empty());
            if event.kind() == "ABORT" {
                assert!(
                    prepare_local_abort(&mut restored, &limits, request(&trade), &key, NOW)
                        .is_err()
                );
            } else {
                assert!(prepare_local_abort_ack(
                    &mut restored,
                    &limits,
                    &trade,
                    &peer_key,
                    300,
                    NOW
                )
                .is_err());
            }
        }
        let (revision, mut state) = owner.load(&trade).unwrap().unwrap();
        state.as_object_mut().unwrap().remove("local_abort_event");
        state
            .as_object_mut()
            .unwrap()
            .remove("local_abort_event_id");
        assert!(owner.commit(&trade, revision, &state, &[]).is_err());
    }
}
#[test]
fn native_controls_reject_wrong_identity_invalid_ttl_missing_peer_and_malformed_codes() {
    let events = events();
    let limits = limits(&events);
    for case in 0..6 {
        let (mut journal, trade, mut key) = seed(&events, 1);
        let before = journal.load(&trade).unwrap();
        let mut req = request(&trade);
        match case {
            0 => key[31] = 2,
            1 => req.lifetime_seconds = 0,
            2 => req.lifetime_seconds = 3601,
            3 => req.phase = "bad/phase",
            4 => req.reason_code = "",
            _ => req.reason_code = "bad reason",
        }
        assert!(prepare_local_abort(&mut journal, &limits, req, &key, NOW).is_err());
        assert_eq!(journal.load(&trade).unwrap(), before);
    }
    let (mut journal, trade, key) = seed(&events, 1);
    let before = journal.load(&trade).unwrap();
    assert!(prepare_local_abort_ack(&mut journal, &limits, &trade, &key, 300, NOW).is_err());
    assert_eq!(journal.load(&trade).unwrap(), before);
}
#[test]
fn native_abort_is_available_during_pause_and_ack_after_peer_message_expiry() {
    let events = events();
    let limits = limits(&events);
    let (mut owner, trade, key) = seed(&events, 1);
    let (mut peer, _, peer_key) = seed(&events, 2);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&owner, &trade, &limits).unwrap();
    for journal in [&mut owner, &mut peer] {
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        state["watch_reorg_pending"] = json!({"first":true});
        journal.commit(&trade, revision, &state, &[]).unwrap();
    }
    let abort = prepare_local_abort(&mut owner, &limits, request(&trade), &key, NOW).unwrap();
    record_peer_abort(&mut peer, &agreement, &abort, NOW).unwrap();
    let ack =
        prepare_local_abort_ack(&mut peer, &limits, &trade, &peer_key, 300, NOW + 301).unwrap();
    assert_eq!(ack.value()["payload"]["abort_id"], abort.id());
    assert_eq!(
        peer.load(&trade).unwrap().unwrap().1["watch_reorg_pending"]["first"],
        true
    );
}

#[test]
fn native_controls_reject_stale_writer_and_restart_reuses_the_original_signature() {
    let values = events();
    let assets = limits(&values);
    let (memory, trade, key) = seed(&values, 1);
    let (_, state) = memory.load(&trade).unwrap().unwrap();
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
    let mut current = Journal::open_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert!(prepare_local_abort(&mut old, &assets, request(&trade), &key, NOW).is_err());
    let abort = prepare_local_abort(&mut current, &assets, request(&trade), &key, NOW).unwrap();
    let revision = current.load(&trade).unwrap().unwrap().0;
    drop(current);
    let mut current = Journal::open_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(
        prepare_local_abort(&mut current, &assets, request(&trade), &key, NOW + 4000)
            .unwrap()
            .value(),
        abort.value()
    );
    assert_eq!(current.load(&trade).unwrap().unwrap().0, revision);
    assert!(current.has_unacked_action(&trade, abort.id()).unwrap());
}
