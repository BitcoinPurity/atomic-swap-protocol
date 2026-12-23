use purity_swap::{validate_signed_agreement, ApprovedAssetLimits, SignedAgreement};
use purity_swap_runtime::{
    dispatch_pending_abort, dispatch_pending_abort_ack, dispatch_pending_ready, record_peer_abort,
    record_peer_abort_ack, stage_local_abort, stage_local_abort_ack, Action, Journal,
    ReadyDispatchStatus,
};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

fn fixture_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        .max(1_800_000_001)
}

fn fixtures() -> (Value, SignedAgreement, VerifiedEvent) {
    let mut events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .unwrap()
                .as_bytes(),
            VerifyTime {
                now: 1_800_000_001,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let context = &order.value()["payload"]["context"];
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
    let agreement = validate_signed_agreement(&order, &verify(1), &verify(2), &limits).unwrap();
    let now = fixture_now();
    let ready_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    for (index, signer) in [(6, 1u8), (7, 2u8)] {
        let mut body = events[index]["event"].clone();
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body["created_at"] = (ready_now - 1).to_string().into();
        body["expires_at"] = (ready_now + 300).to_string().into();
        let mut key = [0u8; 32];
        key[31] = signer;
        events[index]["event"] = purity_wire::sign(
            body,
            &key,
            &[0u8; 32],
            VerifyTime {
                now: ready_now,
                future_tolerance: 0,
            },
        )
        .unwrap()
        .value()
        .clone();
    }
    let mut abort_body = events[9]["event"].clone();
    abort_body.as_object_mut().unwrap().remove("event_id");
    abort_body.as_object_mut().unwrap().remove("signature");
    abort_body["created_at"] = (now - 1).to_string().into();
    abort_body["expires_at"] = (now + 300).to_string().into();
    let mut maker_key = [0u8; 32];
    maker_key[31] = 1;
    let abort = purity_wire::sign(
        abort_body,
        &maker_key,
        &[0u8; 32],
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    events[9]["event"] = abort.value().clone();
    let mut ack_body = events[10]["event"].clone();
    ack_body.as_object_mut().unwrap().remove("event_id");
    ack_body.as_object_mut().unwrap().remove("signature");
    ack_body["payload"]["abort_id"] = abort.id().into();
    ack_body["created_at"] = (now - 1).to_string().into();
    ack_body["expires_at"] = (now + 300).to_string().into();
    let mut taker_key = [0u8; 32];
    taker_key[31] = 2;
    let ack = purity_wire::sign(
        ack_body,
        &taker_key,
        &[0u8; 32],
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    events[10]["event"] = ack.value().clone();
    (events, agreement, abort)
}

fn install_ready(journal: &mut Journal, ready: &Value, peer: &Value) -> String {
    let signed_events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let trade_id = ready["payload"]["trade_id"].as_str().unwrap().to_owned();
    let starts = ready["payload"]["observation_start"].as_array().unwrap();
    let plan = json!({
        "agreement_id":ready["payload"]["agreement_id"],
        "first":{"chain_profile":starts[0]["chain_profile"],"script_pubkey":format!("0020{}", "11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
        "second":{"chain_profile":starts[1]["chain_profile"],"script_pubkey":format!("0020{}", "33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)},
    });
    journal
        .commit(
            &trade_id,
            0,
            &json!({
                "ready_sent":true,
                "ready_event_id":ready["event_id"],
                "ready_event":ready,
                "peer_ready_event_id":peer["event_id"],
                "peer_ready_event":peer,
                "watch_installed":true,
                "watch_plan":plan,
                "signed_agreement_transcript":{
                    "version":"1",
                    "verified_at_utc":"1800000001",
                    "future_tolerance_seconds":"0",
                    "order":signed_events[0]["event"],
                    "take":signed_events[1]["event"],
                    "accept":signed_events[2]["event"],
                },
            }),
            &[Action {
                id: ready["event_id"].as_str().unwrap().to_owned(),
                payload: json!({"type":"READY","event":ready}),
            }],
        )
        .unwrap();
    trade_id
}

#[test]
fn signed_peer_abort_fences_ready_and_cannot_be_rolled_back() {
    let (events, agreement, abort) = fixtures();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("peer-abort.sqlite");
    let key = [42u8; 32];
    let mut journal = Journal::open(&path, &key).unwrap();
    let trade = install_ready(&mut journal, &events[7]["event"], &events[6]["event"]);
    assert_eq!(journal.pending(&trade).unwrap().len(), 1);
    assert!(record_peer_abort(&mut journal, &agreement, &abort, 1_800_000_001).unwrap());
    drop(journal);
    let mut journal = Journal::open(&path, &key).unwrap();
    assert!(!record_peer_abort(&mut journal, &agreement, &abort, 1_800_000_001).unwrap());
    assert!(journal.pending(&trade).unwrap().is_empty());
    assert_eq!(
        dispatch_pending_ready(&mut journal, &trade, |_| panic!("ABORT must fence READY")).unwrap(),
        ReadyDispatchStatus::NoPending,
    );
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    assert_eq!(state["peer_abort_event_id"], abort.id());
    assert_eq!(state["watch_installed"], true);
    assert_ne!(state["recovery_only"], true);
    state["watch_reorg_pending"]["first"] = true.into();
    journal.commit(&trade, revision, &state, &[]).unwrap();
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    assert_eq!(state["watch_reorg_pending"]["first"], true);
    state.as_object_mut().unwrap().remove("peer_abort_event");
    state.as_object_mut().unwrap().remove("peer_abort_event_id");
    assert!(journal.commit(&trade, revision, &state, &[]).is_err());
}

#[test]
fn local_abort_cannot_impersonate_peer() {
    let (events, agreement, abort) = fixtures();
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events[6]["event"], &events[7]["event"]);
    assert!(record_peer_abort(&mut journal, &agreement, &abort, 1_800_000_001).is_err());
    assert_eq!(journal.pending(&trade).unwrap().len(), 1);
}

#[test]
fn local_abort_persists_the_exact_event_and_retries_after_restart() {
    let (events, agreement, abort) = fixtures();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("local-abort.sqlite");
    let key = [43u8; 32];
    let mut journal = Journal::open(&path, &key).unwrap();
    let trade = install_ready(&mut journal, &events[6]["event"], &events[7]["event"]);
    assert!(stage_local_abort(&mut journal, &agreement, &abort, 1_800_000_001).unwrap());
    assert!(!stage_local_abort(&mut journal, &agreement, &abort, 1_800_000_001).unwrap());
    assert_eq!(journal.pending(&trade).unwrap().len(), 1);
    assert_eq!(journal.pending(&trade).unwrap()[0].id, abort.id());
    assert_eq!(
        dispatch_pending_ready(&mut journal, &trade, |_| panic!("READY was stopped")).unwrap(),
        ReadyDispatchStatus::NoPending,
    );
    assert_eq!(
        dispatch_pending_abort(&mut journal, &trade, 1_800_000_001, |_| false).unwrap(),
        ReadyDispatchStatus::Retryable,
    );
    drop(journal);
    let mut journal = Journal::open(&path, &key).unwrap();
    assert_eq!(journal.pending(&trade).unwrap()[0].id, abort.id());
    assert_eq!(
        dispatch_pending_abort(&mut journal, &trade, 1_800_000_001, |event| {
            assert_eq!(event, abort.value());
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted,
    );
    assert!(journal.pending(&trade).unwrap().is_empty());
    assert!(journal.requeue_abort(&trade, 1_800_000_001).unwrap());
    assert!(!journal.requeue_abort(&trade, 1_800_000_001).unwrap());
    assert_eq!(journal.pending(&trade).unwrap()[0].id, abort.id());
    assert_eq!(
        dispatch_pending_abort(&mut journal, &trade, 1_800_000_001, |event| {
            assert_eq!(event, abort.value());
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted,
    );
    let expires = abort.value()["expires_at"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(journal.requeue_abort(&trade, expires).is_err());
    assert_eq!(
        dispatch_pending_abort(&mut journal, &trade, 1_800_000_001, |_| panic!(
            "ABORT already sent"
        ))
        .unwrap(),
        ReadyDispatchStatus::NoPending,
    );
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    assert_eq!(state["local_abort_event_id"], abort.id());
    assert_eq!(state["watch_installed"], true);
    state.as_object_mut().unwrap().remove("local_abort_event");
    state
        .as_object_mut()
        .unwrap()
        .remove("local_abort_event_id");
    assert!(journal.commit(&trade, revision, &state, &[]).is_err());
    let takeover = Journal::open(&path, &key).unwrap();
    assert!(journal.requeue_abort(&trade, 1_800_000_001).is_err());
    assert!(takeover.pending(&trade).unwrap().is_empty());
}

#[test]
fn peer_authored_abort_cannot_be_staged_as_local() {
    let (events, agreement, abort) = fixtures();
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events[7]["event"], &events[6]["event"]);
    assert!(stage_local_abort(&mut journal, &agreement, &abort, 1_800_000_001).is_err());
    assert_eq!(journal.pending(&trade).unwrap().len(), 1);
}

#[test]
fn expired_abort_is_neither_staged_nor_dispatched() {
    let (events, agreement, abort) = fixtures();
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events[6]["event"], &events[7]["event"]);
    let expires = abort.value()["expires_at"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(stage_local_abort(&mut journal, &agreement, &abort, expires).is_err());
    assert!(stage_local_abort(&mut journal, &agreement, &abort, 1_800_000_001).unwrap());
    assert!(
        dispatch_pending_abort(&mut journal, &trade, expires, |_| panic!("expired ABORT")).is_err()
    );
    assert!(journal.has_unacked_action(&trade, abort.id()).unwrap());
}

#[test]
fn expired_peer_abort_does_not_fence_ready() {
    let (events, agreement, abort) = fixtures();
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events[7]["event"], &events[6]["event"]);
    let expires = abort.value()["expires_at"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!(record_peer_abort(&mut journal, &agreement, &abort, expires).is_err());
    assert_eq!(journal.pending(&trade).unwrap().len(), 1);
}

#[test]
fn abort_ack_roundtrip_is_durable_but_never_releases_recovery_obligations() {
    let (events, agreement, abort) = fixtures();
    let ack = purity_wire::verify(
        serde_json::to_string(&events[10]["event"])
            .unwrap()
            .as_bytes(),
        VerifyTime {
            now: fixture_now(),
            future_tolerance: 0,
        },
    )
    .unwrap();
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("abort-ack.sqlite");
    let key = [44u8; 32];
    let mut initiator = Journal::memory().unwrap();
    let trade = install_ready(&mut initiator, &events[6]["event"], &events[7]["event"]);
    assert!(record_peer_abort_ack(&mut initiator, &agreement, &ack, 1_800_000_001).is_err());
    stage_local_abort(&mut initiator, &agreement, &abort, 1_800_000_001).unwrap();

    let mut participant = Journal::open(&path, &key).unwrap();
    install_ready(&mut participant, &events[7]["event"], &events[6]["event"]);
    record_peer_abort(&mut participant, &agreement, &abort, 1_800_000_001).unwrap();
    assert!(stage_local_abort_ack(&mut participant, &agreement, &ack, 1_800_000_001).unwrap());
    assert!(!stage_local_abort_ack(&mut participant, &agreement, &ack, 1_800_000_001).unwrap());
    assert_eq!(participant.pending(&trade).unwrap()[0].id, ack.id());
    assert_eq!(
        dispatch_pending_abort_ack(&mut participant, &trade, 1_800_000_001, |_| false).unwrap(),
        ReadyDispatchStatus::Retryable,
    );
    drop(participant);
    let mut participant = Journal::open(&path, &key).unwrap();
    assert_eq!(
        dispatch_pending_abort_ack(&mut participant, &trade, 1_800_000_001, |event| {
            assert_eq!(event, ack.value());
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted,
    );
    assert!(participant.pending(&trade).unwrap().is_empty());
    assert!(participant
        .requeue_abort_ack(&trade, 1_800_000_001)
        .unwrap());
    assert!(!participant
        .requeue_abort_ack(&trade, 1_800_000_001)
        .unwrap());
    assert_eq!(participant.pending(&trade).unwrap()[0].id, ack.id());
    assert_eq!(
        dispatch_pending_abort_ack(&mut participant, &trade, 1_800_000_001, |event| {
            assert_eq!(event, ack.value());
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted,
    );
    let expires = ack.value()["expires_at"].as_str().unwrap().parse().unwrap();
    assert!(participant.requeue_abort_ack(&trade, expires).is_err());
    assert!(participant.pending(&trade).unwrap().is_empty());
    let (revision, mut state) = participant.load(&trade).unwrap().unwrap();
    assert_eq!(state["watch_installed"], true);
    assert_eq!(state["peer_abort_event_id"], abort.id());
    assert_ne!(state["funding_cancel_requested"], true);
    state
        .as_object_mut()
        .unwrap()
        .remove("local_abort_ack_event");
    state
        .as_object_mut()
        .unwrap()
        .remove("local_abort_ack_event_id");
    assert!(participant.commit(&trade, revision, &state, &[]).is_err());

    assert!(record_peer_abort_ack(&mut initiator, &agreement, &ack, 1_800_000_001).unwrap());
    assert!(!record_peer_abort_ack(&mut initiator, &agreement, &ack, 1_800_000_001).unwrap());
    let (revision, mut state) = initiator.load(&trade).unwrap().unwrap();
    assert_eq!(state["peer_abort_ack_event_id"], ack.id());
    assert_eq!(state["local_abort_event_id"], abort.id());
    assert_eq!(state["watch_installed"], true);
    assert_ne!(state["funding_cancel_requested"], true);
    state
        .as_object_mut()
        .unwrap()
        .remove("peer_abort_ack_event");
    state
        .as_object_mut()
        .unwrap()
        .remove("peer_abort_ack_event_id");
    assert!(initiator.commit(&trade, revision, &state, &[]).is_err());
}

#[test]
fn abort_ack_cannot_be_staged_by_the_abort_author() {
    let (events, agreement, abort) = fixtures();
    let ack = purity_wire::verify(
        serde_json::to_string(&events[10]["event"])
            .unwrap()
            .as_bytes(),
        VerifyTime {
            now: fixture_now(),
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events[6]["event"], &events[7]["event"]);
    stage_local_abort(&mut journal, &agreement, &abort, 1_800_000_001).unwrap();
    assert!(stage_local_abort_ack(&mut journal, &agreement, &ack, 1_800_000_001).is_err());
    assert_eq!(journal.pending(&trade).unwrap()[0].id, abort.id());
}

#[test]
fn validly_signed_ack_for_another_abort_and_expired_ack_are_rejected() {
    let (events, agreement, abort) = fixtures();
    let ack = purity_wire::verify(
        serde_json::to_string(&events[10]["event"])
            .unwrap()
            .as_bytes(),
        VerifyTime {
            now: fixture_now(),
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut body = ack.value().clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    body["payload"]["abort_id"] = "11".repeat(32).into();
    let mut taker_key = [0u8; 32];
    taker_key[31] = 2;
    let wrong_ack = purity_wire::sign(
        body,
        &taker_key,
        &[0u8; 32],
        VerifyTime {
            now: fixture_now(),
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut initiator = Journal::memory().unwrap();
    let trade = install_ready(&mut initiator, &events[6]["event"], &events[7]["event"]);
    stage_local_abort(&mut initiator, &agreement, &abort, 1_800_000_001).unwrap();
    assert!(record_peer_abort_ack(&mut initiator, &agreement, &wrong_ack, 1_800_000_001).is_err());
    assert!(initiator
        .pending(&trade)
        .unwrap()
        .iter()
        .any(|action| action.id == abort.id()));

    let mut participant = Journal::memory().unwrap();
    install_ready(&mut participant, &events[7]["event"], &events[6]["event"]);
    record_peer_abort(&mut participant, &agreement, &abort, 1_800_000_001).unwrap();
    assert!(
        stage_local_abort_ack(&mut participant, &agreement, &wrong_ack, 1_800_000_001).is_err()
    );
    let expires = ack.value()["expires_at"].as_str().unwrap().parse().unwrap();
    assert!(stage_local_abort_ack(&mut participant, &agreement, &ack, expires).is_err());
    assert!(stage_local_abort_ack(&mut participant, &agreement, &ack, 1_800_000_001).unwrap());
    assert!(
        dispatch_pending_abort_ack(&mut participant, &trade, expires, |_| panic!("expired ACK"))
            .is_err()
    );
    assert!(participant.has_unacked_action(&trade, ack.id()).unwrap());
}
