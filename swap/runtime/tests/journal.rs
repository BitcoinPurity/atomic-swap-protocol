use bitcoin::{
    consensus::{deserialize, serialize},
    hashes::Hash,
    Transaction, Witness,
};
use purity_swap::{evaluate_reveal, ChainEvidence, ChainRisk, RevealPolicy};
use purity_swap_runtime::{
    dispatch_pending_ready, Action, CheckpointStore, Journal, PendingCheckpoint,
    ReadyDispatchStatus, SqliteCheckpointStore,
};
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

#[test]
fn ordinary_commit_cannot_forge_second_redeem_replacements() {
    let mut journal = Journal::memory().unwrap();
    journal.commit("draft", 0, &json!({}), &[]).unwrap();
    let before = journal.load("draft").unwrap();
    for candidate in [json!([]), json!([{"txid":"forged"}])] {
        assert!(journal
            .commit(
                "draft",
                1,
                &json!({"second_redeem_replacements":candidate}),
                &[]
            )
            .is_err());
        assert_eq!(journal.load("draft").unwrap(), before);
    }
}

fn signed_transcript(events: &serde_json::Value) -> serde_json::Value {
    json!({
        "version":"1",
        "verified_at_utc":"1800000000",
        "future_tolerance_seconds":"0",
        "order":events[0]["event"],
        "take":events[1]["event"],
        "accept":events[2]["event"],
    })
}

#[test]
fn ordinary_commit_cannot_forge_second_redeem_publication() {
    let mut journal = Journal::memory().unwrap();
    journal.commit("draft", 0, &json!({}), &[]).unwrap();
    let before = journal.load("draft").unwrap();
    let mut state = before.clone().unwrap().1;
    state["second_redeem_publication"] = json!({
        "version":"1", "agreement_id":"11".repeat(32),
        "txid":"22".repeat(32), "second_outpoint":format!("{}:0", "33".repeat(32)),
        "chain_profile":"44".repeat(32), "tip_hash":"55".repeat(32),
        "tip_height":"100", "tip_mtp":"1800000000", "tip_chainwork":"66".repeat(32),
        "observed_at_utc":"1800000000", "source":"mempool"
    });
    assert!(journal.commit("draft", 1, &state, &[]).is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    assert!(journal.commit("forged", 0, &state, &[]).is_err());
    assert!(journal.load("forged").unwrap().is_none());
}

fn live_ready(events: &serde_json::Value) -> serde_json::Value {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let mut body = events[6]["event"].clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    body["created_at"] = (now - 1).to_string().into();
    body["expires_at"] = (now + 300).to_string().into();
    let mut key = [0u8; 32];
    key[31] = 1;
    purity_wire::sign(
        body,
        &key,
        &[0u8; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap()
    .value()
    .clone()
}

fn exposure_state() -> serde_json::Value {
    let risk = ChainRisk {
        min_confirmations: 1,
        min_chainwork_delta: 1,
        mtp_advance: 10,
        mtp_lag: 10,
        confirmation_budget: 10,
        observation_budget: 10,
        reorg_margin: 10,
        fee_bump_margin: 10,
        max_age: 30,
        require_mempool: false,
        require_replacement: false,
    };
    let policy = RevealPolicy {
        first: risk.clone(),
        second: risk,
        latest_reveal: 120,
        max_clock_uncertainty: 2,
    };
    let evidence = |id, refund_locktime| ChainEvidence {
        profile: [id; 32],
        tip: [id + 1; 32],
        funding_txid: [id + 2; 32],
        funding_vout: 0,
        observed_utc: 100,
        mtp: 100,
        refund_locktime,
        confirmations: 2,
        chainwork_delta: 5,
        unspent: true,
        mempool: true,
        replacement_reliable: true,
        fee_reserve_sufficient: true,
    };
    let proof = evaluate_reveal(&policy, &evidence(1, 1000), &evidence(5, 500), 100, 101).unwrap();
    json!({
        "secret_exposure_possible":true,
        "secret_hex":hex::encode([7u8; 32]),
        "exposure_record":{
            "agreement_id":"test-agreement",
            "redeem_txid":"11".repeat(32),
            "secret_hash":bitcoin::hashes::sha256::Hash::hash(&[7u8; 32]).to_string(),
            "risk_evidence":proof,
        }
    })
}
#[test]
fn cas_and_outbox_are_atomic() {
    let mut j = Journal::memory().unwrap();
    let events: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let ready_value = live_ready(&events);
    let ready = &ready_value;
    let trade_id = ready["payload"]["trade_id"].as_str().unwrap();
    let a = Action {
        id: ready["event_id"].as_str().unwrap().into(),
        payload: json!({"type":"READY","event":ready}),
    };
    assert!(j
        .commit(trade_id, 0, &json!({"ready_sent":true}), &[])
        .is_err());
    assert!(j
        .commit(
            trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":a.id,"ready_event":ready}),
            &[],
        )
        .is_err());
    let mut forged = ready.clone();
    forged["signature"] = "00".repeat(64).into();
    assert!(j
        .commit(
            trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":a.id,"ready_event":forged}),
            std::slice::from_ref(&a),
        )
        .is_err());
    assert!(j
        .commit(
            trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":a.id,"ready_event":ready}),
            std::slice::from_ref(&a),
        )
        .is_err());
    let starts = ready["payload"]["observation_start"].as_array().unwrap();
    let watch_plan = json!({
        "agreement_id":ready["payload"]["agreement_id"],
        "first":{
            "chain_profile":starts[0]["chain_profile"],
            "script_pubkey":format!("0020{}", "11".repeat(32)),
            "from_height":"0",
            "from_block_hash":"22".repeat(32)
        },
        "second":{
            "chain_profile":starts[1]["chain_profile"],
            "script_pubkey":format!("0020{}", "33".repeat(32)),
            "from_height":"0",
            "from_block_hash":"44".repeat(32)
        }
    });
    assert!(j
        .commit(
            trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":a.id,"ready_event":ready,"watch_plan":watch_plan}),
            std::slice::from_ref(&a),
        )
        .is_err());
    j.commit(
        trade_id,
        0,
        &json!({"ready_sent":true,"ready_event_id":a.id,"ready_event":ready,"watch_installed":true,"watch_plan":watch_plan}),
        std::slice::from_ref(&a),
    )
    .unwrap();
    assert!(j
        .commit(trade_id, 1, &json!({"ready_sent":false}), &[])
        .is_err());
    assert!(j
        .commit(
            trade_id,
            1,
            &json!({"ready_sent":true,"ready_event_id":"00","ready_event":ready}),
            &[],
        )
        .is_err());
    assert_eq!(j.load(trade_id).unwrap().unwrap().0, 1);
    let (_, mut changed_watch) = j.load(trade_id).unwrap().unwrap();
    changed_watch["watch_plan"]["first"]["script_pubkey"] =
        format!("0020{}", "55".repeat(32)).into();
    assert!(j.commit(trade_id, 1, &changed_watch, &[]).is_err());
    let (_, mut removed_watch) = j.load(trade_id).unwrap().unwrap();
    removed_watch["watch_installed"] = false.into();
    assert!(j.commit(trade_id, 1, &removed_watch, &[]).is_err());
    assert!(dispatch_pending_ready(&mut j, trade_id, |_| {
        panic!("READY without durable signed terms must not be sent")
    })
    .is_err());
    assert!(j
        .with_pending_action(trade_id, a.id.as_str(), |_| {
            panic!("generic callback must not send READY without durable signed terms")
        })
        .unwrap()
        .is_none());
    let (revision, mut state) = j.load(trade_id).unwrap().unwrap();
    state["signed_agreement_transcript"] = signed_transcript(&events);
    j.commit(trade_id, revision, &state, &[]).unwrap();
    assert_eq!(j.pending(trade_id).unwrap().len(), 1);
    assert_eq!(
        dispatch_pending_ready(&mut j, trade_id, |event| {
            assert_eq!(event, ready);
            false
        })
        .unwrap(),
        ReadyDispatchStatus::Retryable
    );
    assert_eq!(j.pending(trade_id).unwrap().len(), 1);
    assert_eq!(
        dispatch_pending_ready(&mut j, trade_id, |event| {
            assert_eq!(event, ready);
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted
    );
    assert!(j.pending(trade_id).unwrap().is_empty());
    assert_eq!(
        dispatch_pending_ready(&mut j, trade_id, |_| panic!("acked READY must not resend"))
            .unwrap(),
        ReadyDispatchStatus::NoPending
    );
    let (revision, mut state) = j.load(trade_id).unwrap().unwrap();
    state["watch_reorg_pending"]["first"] = true.into();
    j.commit(trade_id, revision, &state, &[]).unwrap();
    assert_eq!(
        dispatch_pending_ready(&mut j, trade_id, |_| panic!("acked READY must not resend"))
            .unwrap(),
        ReadyDispatchStatus::NoPending
    );
}

#[test]
fn expired_or_far_future_ready_cannot_leave_through_dedicated_or_generic_dispatch() {
    let events: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let mut key = [0u8; 32];
    key[31] = 1;
    for (created, expiry) in [(now - 60, now - 1), (now + 3600, now + 3900)] {
        let mut body = events[6]["event"].clone();
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body["created_at"] = created.to_string().into();
        body["expires_at"] = expiry.to_string().into();
        let ready = purity_wire::sign(
            body,
            &key,
            &[0u8; 32],
            purity_wire::VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .unwrap();
        let trade = ready.value()["payload"]["trade_id"].as_str().unwrap();
        let starts = ready.value()["payload"]["observation_start"]
            .as_array()
            .unwrap();
        let plan = json!({
            "agreement_id":ready.value()["payload"]["agreement_id"],
            "first":{"chain_profile":starts[0]["chain_profile"],"script_pubkey":format!("0020{}", "11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
            "second":{"chain_profile":starts[1]["chain_profile"],"script_pubkey":format!("0020{}", "33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)},
        });
        let mut journal = Journal::memory().unwrap();
        journal
            .commit(
                trade,
                0,
                &json!({"ready_sent":true,"ready_event_id":ready.id(),"ready_event":ready.value(),"watch_installed":true,"watch_plan":plan,"signed_agreement_transcript":signed_transcript(&events)}),
                &[Action {
                    id: ready.id().into(),
                    payload: json!({"type":"READY","event":ready.value()}),
                }],
            )
            .unwrap();
        assert!(dispatch_pending_ready(&mut journal, trade, |_| {
            panic!("READY outside its time window must not leave")
        })
        .is_err());
        assert!(journal
            .with_pending_action(trade, ready.id(), |_| panic!("generic READY bypass"))
            .unwrap()
            .is_none());
        assert!(journal.pending(trade).unwrap().is_empty());
        assert!(journal.has_unacked_action(trade, ready.id()).unwrap());
    }
}

#[test]
fn ready_transport_acceptance_before_callback_return_resends_the_same_event() {
    let events: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let ready_value = live_ready(&events);
    let ready = &ready_value;
    let trade_id = ready["payload"]["trade_id"].as_str().unwrap();
    let ready_id = ready["event_id"].as_str().unwrap();
    let starts = ready["payload"]["observation_start"].as_array().unwrap();
    let watch_plan = json!({
        "agreement_id":ready["payload"]["agreement_id"],
        "first":{
            "chain_profile":starts[0]["chain_profile"],
            "script_pubkey":format!("0020{}", "11".repeat(32)),
            "from_height":"0",
            "from_block_hash":"22".repeat(32)
        },
        "second":{
            "chain_profile":starts[1]["chain_profile"],
            "script_pubkey":format!("0020{}", "33".repeat(32)),
            "from_height":"0",
            "from_block_hash":"44".repeat(32)
        }
    });
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ready.sqlite");
    let checkpoint = dir.path().join("ready-checkpoint.sqlite");
    let key = [42u8; 32];
    let mut first = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    first
        .commit(
            trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":ready_id,"ready_event":ready,"watch_installed":true,"watch_plan":watch_plan,"signed_agreement_transcript":signed_transcript(&events)}),
            &[Action {
                id: ready_id.into(),
                payload: json!({"type":"READY","event":ready}),
            }],
        )
        .unwrap();
    let sent = std::cell::RefCell::new(Vec::new());
    let interrupted = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        dispatch_pending_ready(&mut first, trade_id, |event| {
            sent.borrow_mut().push(event.clone());
            panic!("process exits after transport accepts READY")
        })
        .unwrap();
    }));
    assert!(interrupted.is_err());
    assert_eq!(sent.borrow().len(), 1);
    assert_eq!(&sent.borrow()[0], ready);
    drop(first);
    let mut recovered = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(recovered.pending(trade_id).unwrap().len(), 1);
    assert_eq!(
        dispatch_pending_ready(&mut recovered, trade_id, |event| {
            sent.borrow_mut().push(event.clone());
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted
    );
    assert_eq!(sent.borrow().len(), 2);
    assert_eq!(&sent.borrow()[0], ready);
    assert_eq!(&sent.borrow()[1], ready);
    assert!(recovered.pending(trade_id).unwrap().is_empty());
    let created = ready["created_at"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    assert!(recovered.requeue_ready(trade_id, created + 301).is_err());
    let mut takeover = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert!(recovered.requeue_ready(trade_id, created + 1).is_err());
    assert!(takeover.requeue_ready(trade_id, created + 1).unwrap());
    assert!(!takeover.requeue_ready(trade_id, created + 1).unwrap());
    assert_eq!(
        dispatch_pending_ready(&mut takeover, trade_id, |event| {
            sent.borrow_mut().push(event.clone());
            true
        })
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted
    );
    assert_eq!(sent.borrow().len(), 3);
    assert_eq!(&sent.borrow()[2], ready);
    drop(takeover);
    let reopened = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert!(reopened.pending(trade_id).unwrap().is_empty());
}

#[test]
fn pending_ready_is_not_sent_during_either_chain_risk_pause() {
    let events: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let ready = &events[6]["event"];
    let trade_id = ready["payload"]["trade_id"].as_str().unwrap();
    let ready_id = ready["event_id"].as_str().unwrap();
    let starts = ready["payload"]["observation_start"].as_array().unwrap();
    let watch_plan = json!({
        "agreement_id":ready["payload"]["agreement_id"],
        "first":{
            "chain_profile":starts[0]["chain_profile"],
            "script_pubkey":format!("0020{}", "11".repeat(32)),
            "from_height":"0",
            "from_block_hash":"22".repeat(32)
        },
        "second":{
            "chain_profile":starts[1]["chain_profile"],
            "script_pubkey":format!("0020{}", "33".repeat(32)),
            "from_height":"0",
            "from_block_hash":"44".repeat(32)
        }
    });
    for leg in ["first", "second"] {
        let mut journal = Journal::memory().unwrap();
        journal
            .commit(
                trade_id,
                0,
                &json!({"ready_sent":true,"ready_event_id":ready_id,"ready_event":ready,"watch_installed":true,"watch_plan":watch_plan,"signed_agreement_transcript":signed_transcript(&events)}),
                &[Action {
                    id: ready_id.into(),
                    payload: json!({"type":"READY","event":ready}),
                }],
            )
            .unwrap();
        let (revision, mut state) = journal.load(trade_id).unwrap().unwrap();
        state["watch_reorg_pending"][leg] = true.into();
        journal.commit(trade_id, revision, &state, &[]).unwrap();
        assert!(journal
            .with_pending_action(trade_id, ready_id, |_| {
                panic!("generic outbox dispatch must not bypass READY risk pause")
            })
            .unwrap()
            .is_none());
        assert!(journal.ack(trade_id, ready_id).is_err());
        assert_eq!(
            dispatch_pending_ready(&mut journal, trade_id, |_| {
                panic!("READY must not leave while chain risk is paused")
            })
            .unwrap(),
            ReadyDispatchStatus::RiskPaused
        );
        assert!(journal.has_unacked_action(trade_id, ready_id).unwrap());
        assert!(journal.pending(trade_id).unwrap().is_empty());
    }
}

#[test]
fn a_new_journal_writer_fences_old_processes_even_at_current_revision() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let mut old = Journal::open(&path, &key).unwrap();
    let action = Action {
        id: "notice".into(),
        payload: json!({"type":"NOTICE"}),
    };
    old.commit("trade", 0, &json!({"stage":"created"}), &[action])
        .unwrap();
    let mut new = Journal::open(&path, &key).unwrap();
    let (revision, state) = old.load("trade").unwrap().unwrap();
    assert_eq!(revision, 1);
    assert!(old.commit("trade", revision, &state, &[]).is_err());
    assert!(old.pending("trade").is_err());
    assert!(old.ack("trade", "notice").is_err());
    assert_eq!(new.commit("trade", revision, &state, &[]).unwrap(), 2);
    assert_eq!(new.pending("trade").unwrap().len(), 1);
}

#[test]
fn recovery_bootstrap_enumerates_durable_trades_only_for_current_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let mut old = Journal::open(&path, &key).unwrap();
    old.commit("trade-z", 0, &json!({"stage":"watching"}), &[])
        .unwrap();
    old.commit("trade-a", 0, &json!({"stage":"recovering"}), &[])
        .unwrap();
    assert_eq!(old.recovery_trade_ids().unwrap(), ["trade-a", "trade-z"]);

    let new = Journal::open(&path, &key).unwrap();
    assert!(matches!(
        old.recovery_trade_ids(),
        Err(purity_swap_runtime::Error::Conflict)
    ));
    assert_eq!(new.recovery_trade_ids().unwrap(), ["trade-a", "trade-z"]);
    assert!(Journal::open(&path, &[43u8; 32]).is_err());
}

#[test]
fn guarded_journal_rejects_unguarded_takeover_without_fencing_the_current_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    journal
        .commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    let epoch_before: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(Journal::open(&path, &key).is_err());
    let epoch_after: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_after, epoch_before);
    assert_eq!(
        journal
            .commit("trade", 1, &json!({"stage":"later"}), &[])
            .unwrap(),
        2
    );
}

#[test]
fn independent_checkpoint_rejects_an_old_database_before_outbox_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let journal_dir = dir.path().join("journal");
    let checkpoint_dir = dir.path().join("checkpoint");
    std::fs::create_dir_all(&journal_dir).unwrap();
    std::fs::create_dir_all(&checkpoint_dir).unwrap();
    let path = journal_dir.join("swap.sqlite");
    let backup = dir.path().join("old.sqlite");
    let checkpoint = checkpoint_dir.join("checkpoint.sqlite");
    let key = [42u8; 32];
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    let action = Action {
        id: "notice".into(),
        payload: json!({"type":"NOTICE"}),
    };
    journal
        .commit("trade", 0, &json!({"stage":"created"}), &[action])
        .unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("VACUUM INTO ?1", [backup.to_str().unwrap()])
        .unwrap();
    drop(db);
    journal
        .commit("trade", 1, &json!({"stage":"later"}), &[])
        .unwrap();
    drop(journal);
    let mut resumed = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(resumed.pending("trade").unwrap().len(), 1);
    resumed.ack("trade", "notice").unwrap();
    drop(resumed);
    assert!(Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint_dir.join("missing.sqlite")).unwrap(),
    )
    .is_err());
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    std::fs::copy(&backup, &path).unwrap();
    let epoch_before: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .is_err());
    let epoch_after: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_before, epoch_after);
    assert!(Journal::open(&path, &key).is_err());
    let revision: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT revision FROM trades WHERE id=?1",
            [purity_swap_runtime::journal_trade_row(&key, "trade").unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision, 1);
}

#[test]
fn guarded_open_detects_writer_epoch_rollback_even_when_trade_state_is_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let backup = dir.path().join("old.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let journal = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    drop(journal);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("VACUUM INTO ?1", [backup.to_str().unwrap()])
        .unwrap();
    drop(db);
    let journal = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    drop(journal);
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    std::fs::copy(&backup, &path).unwrap();
    assert!(Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .is_err());
}

struct FailingCheckpoint {
    inner: SqliteCheckpointStore,
    fail_advance: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(unix)]
#[test]
fn guarded_storage_is_private_from_creation_even_if_initial_cas_fails() {
    use std::os::unix::fs::PermissionsExt;
    if std::env::var_os("PURITY_PRIVATE_STORAGE_CHILD").is_none() {
        let result = std::process::Command::new("/bin/sh")
            .args([
                "-c",
                "umask 022; exec \"$1\" --exact guarded_storage_is_private_from_creation_even_if_initial_cas_fails --nocapture",
                "purity-private-storage",
            ])
            .arg(std::env::current_exe().unwrap())
            .env("PURITY_PRIVATE_STORAGE_CHILD", "1")
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let store = SqliteCheckpointStore::open(&checkpoint).unwrap();
    assert_eq!(
        std::fs::metadata(&checkpoint).unwrap().permissions().mode() & 0o777,
        0o600,
        "checkpoint must be private before journal creation"
    );
    assert!(store.current().unwrap().is_none());
    assert!(store.pending_checkpoint().unwrap().is_none());
    assert!(Journal::create_guarded(
        &path,
        &[42; 32],
        FailingCheckpoint {
            inner: store,
            fail_advance: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
        }
    )
    .is_err());
    for file in [&path, &checkpoint] {
        assert_eq!(
            std::fs::metadata(file).unwrap().permissions().mode() & 0o777,
            0o600,
            "storage must remain private after an initial CAS failure"
        );
    }
    assert!(Journal::open_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap()
    )
    .is_err());
    assert!(Journal::open(&path, &[42; 32]).is_err());
    assert!(SqliteCheckpointStore::open(&checkpoint)
        .unwrap()
        .current()
        .unwrap()
        .is_none());
    let existing = dir.path().join("existing.sqlite");
    drop(SqliteCheckpointStore::open(&existing).unwrap());
    std::fs::set_permissions(&existing, std::fs::Permissions::from_mode(0o640)).unwrap();
    let bytes = std::fs::read(&existing).unwrap();
    drop(SqliteCheckpointStore::open(&existing).unwrap());
    assert_eq!(
        std::fs::metadata(&existing).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert_eq!(std::fs::read(&existing).unwrap(), bytes);
}

impl CheckpointStore for FailingCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        if self
            .fail_advance
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            return Err(purity_swap_runtime::Error::Storage);
        }
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        if self
            .fail_advance
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            return Err(purity_swap_runtime::Error::Storage);
        }
        self.inner.begin_checkpoint(expected, next)
    }

    fn finish_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.finish_checkpoint(expected, next)
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[test]
fn failed_initial_checkpoint_cannot_fall_back_to_unguarded_open() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    assert!(Journal::create_guarded(
        &path,
        &key,
        FailingCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            fail_advance: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
        },
    )
    .is_err());
    assert!(path.exists());
    assert!(Journal::open(&path, &key).is_err());
    assert!(Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .is_err());
}

#[test]
fn checkpoint_prepare_failure_rolls_back_state_and_quarantines_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let fail = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let store = FailingCheckpoint {
        inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
        fail_advance: fail.clone(),
    };
    let mut journal = Journal::create_guarded(&path, &[42; 32], store).unwrap();
    journal
        .commit(
            "trade",
            0,
            &json!({"stage":"created"}),
            &[Action {
                id: "notice".into(),
                payload: json!({"type":"NOTICE"}),
            }],
        )
        .unwrap();
    fail.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(journal
        .commit("trade", 1, &json!({"stage":"later"}), &[])
        .is_err());
    assert_eq!(journal.load("trade").unwrap().unwrap().0, 1);
    assert!(journal.pending("trade").is_err());
    let mut sent = false;
    assert!(journal
        .with_pending_action("trade", "notice", |_| sent = true)
        .is_err());
    assert!(!sent);
    drop(journal);
    let reopened = Journal::open_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(reopened.load("trade").unwrap().unwrap().0, 1);
}

struct CrashAfterStateCommitCheckpoint {
    inner: SqliteCheckpointStore,
    crash_before_commit: std::sync::Arc<std::sync::atomic::AtomicBool>,
    crash: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl CheckpointStore for CrashAfterStateCommitCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.begin_checkpoint(expected, next)?;
        if self
            .crash_before_commit
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            panic!("process exited after checkpoint prepare, before SQLite state commit");
        }
        Ok(())
    }

    fn finish_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        if self.crash.swap(false, std::sync::atomic::Ordering::SeqCst) {
            panic!("process exited after SQLite state commit, before checkpoint update");
        }
        self.inner.finish_checkpoint(expected, next)
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[test]
fn guarded_state_commit_recovers_after_sqlite_commit_before_checkpoint_update() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let crash = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        CrashAfterStateCommitCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            crash_before_commit: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            crash: crash.clone(),
        },
    )
    .unwrap();
    journal
        .commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    crash.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = journal.commit(
            "trade",
            1,
            &json!({"stage":"funding_frozen"}),
            &[Action {
                id: "funding".into(),
                payload: json!({"type":"BROADCAST_FUNDING","txid":"test","raw_hex":"00"}),
            }],
        );
    }))
    .is_err());
    drop(journal);
    let recovered = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(recovered.load("trade").unwrap().unwrap().0, 2);
    assert!(recovered.has_unacked_action("trade", "funding").unwrap());
}

#[test]
fn guarded_state_commit_pending_checkpoint_does_not_accept_old_database_rollback() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let backup = dir.path().join("old.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let crash = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        CrashAfterStateCommitCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            crash_before_commit: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            crash: crash.clone(),
        },
    )
    .unwrap();
    journal
        .commit("trade", 0, &json!({"stage":"before_secret"}), &[])
        .unwrap();
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("VACUUM INTO ?1", [backup.to_str().unwrap()])
        .unwrap();
    crash.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = journal.commit("trade", 1, &json!({"stage":"secret_observed"}), &[]);
    }))
    .is_err());
    drop(journal);
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    std::fs::copy(&backup, &path).unwrap();
    assert!(Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .is_err());
}

#[test]
fn guarded_state_commit_prepared_but_not_committed_fails_closed() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let crash_before_commit = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        CrashAfterStateCommitCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            crash_before_commit: crash_before_commit.clone(),
            crash: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        },
    )
    .unwrap();
    journal
        .commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    crash_before_commit.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = journal.commit("trade", 1, &json!({"stage":"not_committed"}), &[]);
    }))
    .is_err());
    assert!(journal.pending("trade").is_err());
    drop(journal);
    assert!(Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .is_err());
    let revision: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT revision FROM trades WHERE id=?1",
            [purity_swap_runtime::journal_trade_row(&key, "trade").unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(revision, 1);
}

#[test]
fn guarded_ready_ack_and_requeue_survive_checkpoint_finalize_crashes() {
    let events: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let ready_value = live_ready(&events);
    let ready = &ready_value;
    let trade_id = ready["payload"]["trade_id"].as_str().unwrap();
    let ready_id = ready["event_id"].as_str().unwrap();
    let created = ready["created_at"]
        .as_str()
        .unwrap()
        .parse::<u64>()
        .unwrap();
    let starts = ready["payload"]["observation_start"].as_array().unwrap();
    let watch_plan = json!({
        "agreement_id":ready["payload"]["agreement_id"],
        "first":{"chain_profile":starts[0]["chain_profile"],"script_pubkey":format!("0020{}", "11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
        "second":{"chain_profile":starts[1]["chain_profile"],"script_pubkey":format!("0020{}", "33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)}
    });
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("ready.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let crash = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        CrashAfterStateCommitCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            crash_before_commit: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            crash: crash.clone(),
        },
    )
    .unwrap();
    journal
        .commit(
            trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":ready_id,"ready_event":ready,"watch_installed":true,"watch_plan":watch_plan,"signed_agreement_transcript":signed_transcript(&events)}),
            &[Action { id: ready_id.into(), payload: json!({"type":"READY","event":ready}) }],
        )
        .unwrap();
    crash.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = journal.ack(trade_id, ready_id);
    }))
    .is_err());
    drop(journal);
    let mut recovered = Journal::open_guarded(
        &path,
        &key,
        CrashAfterStateCommitCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            crash_before_commit: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            crash: crash.clone(),
        },
    )
    .unwrap();
    assert!(recovered.pending(trade_id).unwrap().is_empty());
    crash.store(true, std::sync::atomic::Ordering::SeqCst);
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = recovered.requeue_ready(trade_id, created + 1);
    }))
    .is_err());
    drop(recovered);
    let mut reopened = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    let pending = reopened.pending(trade_id).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, ready_id);
    assert_eq!(pending[0].payload["event"], *ready);
    assert!(!reopened.requeue_ready(trade_id, created + 1).unwrap());
}

#[test]
fn failed_guarded_writer_takeover_rolls_back_and_old_writer_can_continue() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let mut old = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    old.commit(
        "trade",
        0,
        &json!({"stage":"created"}),
        &[Action {
            id: "notice".into(),
            payload: json!({"type":"NOTICE"}),
        }],
    )
    .unwrap();
    let epoch_before: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(Journal::open_guarded(
        &path,
        &key,
        FailingCheckpoint {
            inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            fail_advance: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
        },
    )
    .is_err());
    assert_eq!(old.pending("trade").unwrap().len(), 1);
    let epoch_after_failure: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_before, epoch_after_failure);
    let replacement = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert!(old.pending("trade").is_err());
    assert_eq!(replacement.pending("trade").unwrap().len(), 1);
    let epoch_after: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_before + 1, epoch_after);
}

struct CrashAfterTakeoverCheckpoint {
    inner: SqliteCheckpointStore,
}

impl CheckpointStore for CrashAfterTakeoverCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.begin_checkpoint(expected, next)?;
        panic!("process exited after pending takeover, before SQLite commit");
    }

    fn finish_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.finish_checkpoint(expected, next)
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[test]
fn guarded_takeover_recovers_after_prepared_checkpoint_crash() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let mut old = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    old.commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    let original = old.load("trade").unwrap();
    let epoch_before: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = Journal::open_guarded(
            &path,
            &key,
            CrashAfterTakeoverCheckpoint {
                inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            },
        );
    }))
    .is_err());
    assert!(old.pending("trade").is_err());
    let epoch_after_crash: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_after_crash, epoch_before);
    let recovered = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    let epoch_after_recovery: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_after_recovery, epoch_before + 1);
    assert_eq!(recovered.load("trade").unwrap(), original);
}

struct CrashBeforeTakeoverFinalizeCheckpoint {
    inner: SqliteCheckpointStore,
}

impl CheckpointStore for CrashBeforeTakeoverFinalizeCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.begin_checkpoint(expected, next)
    }

    fn finish_checkpoint(
        &mut self,
        _expected: [u8; 32],
        _next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        panic!("process exited after SQLite takeover commit, before checkpoint finalize");
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[test]
fn guarded_takeover_recovers_after_sqlite_commit_before_checkpoint_finalize() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let mut old = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    old.commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    let original = old.load("trade").unwrap();
    let epoch_before: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = Journal::open_guarded(
            &path,
            &key,
            CrashBeforeTakeoverFinalizeCheckpoint {
                inner: SqliteCheckpointStore::open(&checkpoint).unwrap(),
            },
        );
    }))
    .is_err());
    assert!(old.pending("trade").is_err());
    let epoch_after_crash: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_after_crash, epoch_before + 1);
    let mut recovered = Journal::open_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(recovered.load("trade").unwrap(), original);
    let epoch_after_recovery: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(epoch_after_recovery, epoch_before + 2);
    recovered
        .commit("trade", 1, &json!({"stage":"recovered"}), &[])
        .unwrap();
}

struct PausedOpenCheckpoint {
    inner: SqliteCheckpointStore,
    journal_path: std::path::PathBuf,
    initial_epoch: i64,
    pause_once: bool,
    reached: std::sync::mpsc::Sender<()>,
    release: std::sync::mpsc::Receiver<()>,
}

impl CheckpointStore for PausedOpenCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        if !self.pause_once {
            return self.inner.begin_checkpoint(expected, next);
        }
        self.pause_once = false;
        let epoch: i64 = rusqlite::Connection::open(&self.journal_path)
            .unwrap()
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .unwrap();
        if epoch == self.initial_epoch {
            self.inner.begin_checkpoint(expected, next)?;
        }
        self.reached.send(()).unwrap();
        self.release
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap();
        if epoch != self.initial_epoch {
            self.inner.begin_checkpoint(expected, next)?;
        }
        Ok(())
    }

    fn finish_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.finish_checkpoint(expected, next)
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[test]
fn concurrent_guarded_opens_wait_for_the_first_checkpoint_takeover() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    drop(
        Journal::create_guarded(
            &path,
            &key,
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
        )
        .unwrap(),
    );
    let initial_epoch: i64 = rusqlite::Connection::open(&path)
        .unwrap()
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    let (reached_tx, reached_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let first_path = path.clone();
    let first_checkpoint = checkpoint.clone();
    let first = std::thread::spawn(move || {
        Journal::open_guarded(
            &first_path,
            &key,
            PausedOpenCheckpoint {
                inner: SqliteCheckpointStore::open(&first_checkpoint).unwrap(),
                journal_path: first_path.clone(),
                initial_epoch,
                pause_once: true,
                reached: reached_tx,
                release: release_rx,
            },
        )
        .is_ok()
    });
    reached_rx
        .recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
    let second_path = path.clone();
    let second_checkpoint = checkpoint.clone();
    let (result_tx, result_rx) = std::sync::mpsc::channel();
    let second = std::thread::spawn(move || {
        result_tx
            .send(
                Journal::open_guarded(
                    &second_path,
                    &key,
                    SqliteCheckpointStore::open(&second_checkpoint).unwrap(),
                )
                .is_ok(),
            )
            .unwrap();
    });
    let early = result_rx.recv_timeout(std::time::Duration::from_millis(100));
    let completed_early = early.is_ok();
    release_tx.send(()).unwrap();
    let first_ok = first.join().unwrap();
    let second_ok = match early {
        Ok(value) => value,
        Err(_) => result_rx
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap(),
    };
    second.join().unwrap();
    assert!(first_ok);
    assert!(second_ok);
    assert!(!completed_early);
}

struct PausedCommitCheckpoint {
    inner: SqliteCheckpointStore,
    pause: std::sync::Arc<std::sync::atomic::AtomicBool>,
    reached: std::sync::mpsc::Sender<()>,
    release: std::sync::mpsc::Receiver<()>,
}

impl CheckpointStore for PausedCommitCheckpoint {
    fn current(&self) -> Result<Option<[u8; 32]>, purity_swap_runtime::Error> {
        self.inner.current()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.compare_and_swap(expected, next)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, purity_swap_runtime::Error> {
        self.inner.pending_checkpoint()
    }

    fn begin_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.begin_checkpoint(expected, next)
    }

    fn finish_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        if self.pause.swap(false, std::sync::atomic::Ordering::SeqCst) {
            self.reached.send(()).unwrap();
            self.release
                .recv_timeout(std::time::Duration::from_secs(3))
                .unwrap();
        }
        self.inner.finish_checkpoint(expected, next)
    }

    fn abort_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
    ) -> Result<(), purity_swap_runtime::Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[test]
fn guarded_open_waits_for_a_committed_state_to_reach_its_checkpoint() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    drop(
        Journal::create_guarded(
            &path,
            &key,
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
        )
        .unwrap(),
    );
    let (reached_tx, reached_rx) = std::sync::mpsc::channel();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let pause = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer_path = path.clone();
    let writer_checkpoint = checkpoint.clone();
    let writer_pause = pause.clone();
    let writer = std::thread::spawn(move || {
        let mut journal = Journal::open_guarded(
            &writer_path,
            &key,
            PausedCommitCheckpoint {
                inner: SqliteCheckpointStore::open(&writer_checkpoint).unwrap(),
                pause: writer_pause.clone(),
                reached: reached_tx,
                release: release_rx,
            },
        )
        .unwrap();
        writer_pause.store(true, std::sync::atomic::Ordering::SeqCst);
        journal
            .commit("trade", 0, &json!({"stage":"created"}), &[])
            .is_ok()
    });
    reached_rx
        .recv_timeout(std::time::Duration::from_secs(3))
        .unwrap();
    let opener_path = path.clone();
    let opener_checkpoint = checkpoint.clone();
    let (result_tx, result_rx) = std::sync::mpsc::channel();
    let opener = std::thread::spawn(move || {
        result_tx
            .send(
                Journal::open_guarded(
                    &opener_path,
                    &key,
                    SqliteCheckpointStore::open(&opener_checkpoint).unwrap(),
                )
                .is_ok(),
            )
            .unwrap();
    });
    let early = result_rx.recv_timeout(std::time::Duration::from_millis(100));
    let completed_early = early.is_ok();
    release_tx.send(()).unwrap();
    assert!(writer.join().unwrap());
    let opened = match early {
        Ok(value) => value,
        Err(_) => result_rx
            .recv_timeout(std::time::Duration::from_secs(3))
            .unwrap(),
    };
    opener.join().unwrap();
    assert!(opened);
    assert!(!completed_early);
}

#[test]
fn money_broadcast_actions_cannot_be_acked_before_finality_policy() {
    let mut journal = Journal::memory().unwrap();
    let action = Action {
        id: "redeem:known-txid".into(),
        payload: json!({"type":"BROADCAST_SECOND_REDEEM","txid":"known-txid","raw_hex":"00"}),
    };
    journal
        .commit("trade", 0, &json!({"stage":"recovering"}), &[action])
        .unwrap();
    assert!(journal.ack("trade", "redeem:known-txid").is_err());
    assert!(journal
        .with_pending_action("trade", "redeem:known-txid", |_| {
            panic!("redeem callback must require a specialized dispatcher")
        })
        .unwrap()
        .is_none());
    let pending = journal.pending("trade").unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, "redeem:known-txid");
}

#[test]
fn generic_outbox_callback_cannot_dispatch_money_actions() {
    let mut journal = Journal::memory().unwrap();
    journal
        .commit(
            "trade",
            0,
            &json!({"stage":"recovering"}),
            &[
                Action {
                    id: "refund:known-txid".into(),
                    payload: json!({"type":"BROADCAST_REFUND","txid":"known-txid","raw_hex":"00"}),
                },
                Action {
                    id: "notice".into(),
                    payload: json!({"type":"NOTICE"}),
                },
            ],
        )
        .unwrap();
    assert!(journal
        .with_pending_action("trade", "refund:known-txid", |_| {
            panic!("money callback must require a specialized dispatcher")
        })
        .unwrap()
        .is_none());
    assert!(journal
        .has_unacked_action("trade", "refund:known-txid")
        .unwrap());
    assert_eq!(
        journal
            .with_pending_action("trade", "notice", |action| action.payload.clone())
            .unwrap(),
        Some(json!({"type":"NOTICE"}))
    );
}

#[test]
fn reopening_rearms_legacy_acked_money_broadcast_actions() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("journal.sqlite");
    let key = [42u8; 32];
    let action = Action {
        id: "refund:known-txid".into(),
        payload: json!({"type":"BROADCAST_REFUND","txid":"known-txid","raw_hex":"00"}),
    };
    let notice = Action {
        id: "notice".into(),
        payload: json!({"type":"NOTICE"}),
    };
    let mut journal = Journal::open(&path, &key).unwrap();
    journal
        .commit(
            "trade",
            0,
            &json!({"stage":"recovering"}),
            &[action, notice],
        )
        .unwrap();
    journal.ack("trade", "notice").unwrap();
    drop(journal);
    let connection = rusqlite::Connection::open(&path).unwrap();
    connection
        .execute(
            "UPDATE outbox SET sent=1 WHERE trade=?1 AND id=?2",
            [
                purity_swap_runtime::journal_trade_row(&key, "trade").unwrap(),
                purity_swap_runtime::journal_action_row(&key, "trade", "refund:known-txid")
                    .unwrap(),
            ],
        )
        .unwrap();
    drop(connection);
    let mut reopened = Journal::open(&path, &key).unwrap();
    assert_eq!(reopened.pending("trade").unwrap().len(), 1);
    assert!(reopened
        .with_pending_action("trade", "refund:known-txid", |_| {
            panic!("rearmed money action must use a specialized dispatcher")
        })
        .unwrap()
        .is_none());
    assert!(reopened
        .has_unacked_action("trade", "refund:known-txid")
        .unwrap());
    assert!(reopened
        .with_pending_action("trade", "notice", |_| ())
        .unwrap()
        .is_none());
}

#[test]
fn wrong_key_cannot_take_over_the_writer_fence() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let mut owner = Journal::open(&path, &[42; 32]).unwrap();
    owner
        .commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    assert!(Journal::open(&path, &[43; 32]).is_err());
    assert_eq!(
        owner
            .commit("trade", 1, &json!({"stage":"created"}), &[])
            .unwrap(),
        2
    );
}

#[test]
fn read_only_trade_inspection_never_takes_over_the_active_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let mut writer = Journal::open(&path, &key).unwrap();
    writer
        .commit(
            "trade",
            0,
            &json!({"stage":"watching","private_note":"do-not-print"}),
            &[],
        )
        .unwrap();
    let first = Journal::inspect_trade_read_only(&path, &key, "trade")
        .unwrap()
        .unwrap();
    assert_eq!(first.revision, 1);
    assert!(!first.secret_recorded);
    assert_eq!(
        Journal::inspect_reveal_dispatch_reviews_read_only(&path, &key, "trade").unwrap(),
        Some(vec![])
    );
    assert!(Journal::inspect_reveal_dispatch_reviews_read_only(&path, &[43; 32], "trade").is_err());
    assert!(!format!("{first:?}").contains("do-not-print"));
    assert!(Journal::inspect_trade_read_only(&path, &[43; 32], "trade").is_err());
    assert_eq!(
        writer
            .commit("trade", 1, &json!({"stage":"funded"}), &[])
            .unwrap(),
        2
    );
    let second = Journal::inspect_trade_read_only(&path, &key, "trade")
        .unwrap()
        .unwrap();
    assert_eq!(second.revision, 2);
    assert!(!second.risk_first);
    assert!(!second.risk_second);
    assert!(!second.settlement_fault_first);
    assert!(!second.settlement_fault_second);
    assert_eq!(
        writer
            .commit("trade", 2, &json!({"stage":"recovering"}), &[])
            .unwrap(),
        3
    );
}

#[test]
fn read_only_exposure_inspection_survives_recovery_without_taking_the_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let mut writer = Journal::open(&path, &key).unwrap();
    let private = json!({"stage":"created"});
    writer.commit("trade", 0, &private, &[]).unwrap();
    let before = Journal::inspect_trade_read_only(&path, &key, "trade")
        .unwrap()
        .unwrap();
    assert!(!before.secret_exposure_possible);
    let mut exposed = exposure_state();
    writer.commit("trade", 1, &exposed, &[]).unwrap();
    let inspection = Journal::inspect_trade_read_only(&path, &key, "trade")
        .unwrap()
        .unwrap();
    assert!(inspection.secret_exposure_possible);
    assert!(!inspection.secret_recorded);
    assert_eq!(inspection.revision, 2);
    assert!(!format!("{inspection:?}").contains(exposed["secret_hex"].as_str().unwrap()));
    assert!(Journal::inspect_trade_read_only(&path, &[43; 32], "trade").is_err());
    assert!(writer.commit("trade", 2, &private, &[]).is_err());
    exposed["stage"] = "watching".into();
    assert_eq!(writer.commit("trade", 2, &exposed, &[]).unwrap(), 3);
    let backup = writer.export_recovery("trade", &[44; 32]).unwrap();
    let restored_path = dir.path().join("restored.db");
    let mut restored = Journal::open(&restored_path, &key).unwrap();
    restored.import_recovery(&backup, &[44; 32]).unwrap();
    let recovery = Journal::inspect_trade_read_only(&restored_path, &key, "trade")
        .unwrap()
        .unwrap();
    assert!(recovery.secret_exposure_possible);
    assert!(recovery.recovery_only);
    assert!(!recovery.secret_recorded);
    assert!(Journal::inspect_trade_read_only(&restored_path, &[43; 32], "trade").is_err());
}

#[test]
fn fenced_outbox_callback_never_runs_for_an_old_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let mut old = Journal::open(&path, &key).unwrap();
    old.commit(
        "trade",
        0,
        &json!({"stage":"created"}),
        &[Action {
            id: "notice".into(),
            payload: json!({"type":"NOTICE"}),
        }],
    )
    .unwrap();
    let mut new = Journal::open(&path, &key).unwrap();
    let mut old_called = false;
    assert!(old
        .with_pending_action("trade", "notice", |_| {
            old_called = true;
        })
        .is_err());
    assert!(!old_called);
    let mut new_called = false;
    assert_eq!(
        new.with_pending_action("trade", "notice", |action| {
            new_called = true;
            action.payload["type"].as_str().unwrap().to_owned()
        })
        .unwrap(),
        Some("NOTICE".to_owned())
    );
    assert!(new_called);
    assert_eq!(new.pending("trade").unwrap().len(), 1);
}

#[test]
fn writer_takeover_waits_until_fenced_outbox_callback_returns() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let mut owner = Journal::open(&path, &key).unwrap();
    owner
        .commit(
            "trade",
            0,
            &json!({"stage":"created"}),
            &[Action {
                id: "notice".into(),
                payload: json!({"type":"NOTICE"}),
            }],
        )
        .unwrap();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (opened_tx, opened_rx) = std::sync::mpsc::channel();
    let mut opener = None;
    owner
        .with_pending_action("trade", "notice", |_| {
            let path = path.clone();
            opener = Some(std::thread::spawn(move || {
                started_tx.send(()).unwrap();
                opened_tx.send(Journal::open(&path, &key).is_ok()).unwrap();
            }));
            started_rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .unwrap();
            assert!(opened_rx
                .recv_timeout(std::time::Duration::from_millis(100))
                .is_err());
        })
        .unwrap();
    assert!(opened_rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .unwrap());
    opener.unwrap().join().unwrap();
    assert!(owner.pending("trade").is_err());
}
#[test]
fn exposure_cannot_be_rolled_back() {
    let mut j = Journal::memory().unwrap();
    assert!(j
        .commit("t", 0, &json!({"secret_exposure_possible":true}), &[])
        .is_err());
    let state = exposure_state();
    let mut wrong_hash = state.clone();
    wrong_hash["exposure_record"]["secret_hash"] = "00".repeat(32).into();
    assert!(j.commit("t", 0, &wrong_hash, &[]).is_err());
    let mut missing_evidence = state.clone();
    missing_evidence["exposure_record"]
        .as_object_mut()
        .unwrap()
        .remove("risk_evidence");
    assert!(j.commit("t", 0, &missing_evidence, &[]).is_err());
    j.commit("t", 0, &state, &[]).unwrap();
    assert!(j
        .commit("t", 1, &json!({"secret_exposure_possible":false}), &[])
        .is_err());
    assert!(j.commit("t", 1, &json!({}), &[]).is_err());
    let mut changed = state.clone();
    changed["exposure_record"]["redeem_txid"] = "22".repeat(32).into();
    assert!(j.commit("t", 1, &changed, &[]).is_err());
}

#[test]
fn watch_reorg_pending_cannot_be_cleared_by_a_generic_commit() {
    let mut j = Journal::memory().unwrap();
    j.commit(
        "t",
        0,
        &json!({"watch_reorg_pending":{"first":true,"second":false}}),
        &[],
    )
    .unwrap();
    assert!(j
        .commit(
            "t",
            1,
            &json!({"watch_reorg_pending":{"first":false,"second":false}}),
            &[]
        )
        .is_err());
    assert!(j.commit("t", 1, &json!({}), &[]).is_err());
    assert!(j
        .commit(
            "t",
            1,
            &json!({"watch_reorg_pending":{"first":"true"}}),
            &[]
        )
        .is_err());
    assert!(j
        .commit(
            "t",
            1,
            &json!({"watch_reorg_pending":{"first":true,"other":true}}),
            &[]
        )
        .is_err());
    assert_eq!(j.load("t").unwrap().unwrap().0, 1);
}

#[test]
fn confirmed_htlc_spend_history_is_append_only() {
    let mut journal = Journal::memory().unwrap();
    let first = json!({
        "outpoint":format!("{}:0", "11".repeat(32)),
        "txid":"22".repeat(32),
        "block_hash":"33".repeat(32),
        "refund":false
    });
    let initial = json!({"htlc_spend_history":{"first":[first]}});
    journal.commit("t", 0, &initial, &[]).unwrap();
    assert!(journal.commit("t", 1, &json!({}), &[]).is_err());
    let mut changed = initial.clone();
    changed["htlc_spend_history"]["first"][0]["block_hash"] = "44".repeat(32).into();
    assert!(journal.commit("t", 1, &changed, &[]).is_err());
    let mut malformed = initial.clone();
    malformed["htlc_spend_history"]["second"] = json!([{
        "outpoint":format!("{}:0", "11".repeat(32)),
        "txid":"22".repeat(32),
        "block_hash":"invalid",
        "refund":true
    }]);
    assert!(journal.commit("t", 1, &malformed, &[]).is_err());
    let mut mismatched = initial.clone();
    mismatched["htlc_funding_history"] = json!({"first":[{
        "outpoint":format!("{}:0", "66".repeat(32)),
        "block_hash":"77".repeat(32),
        "height":"101"
    }]});
    assert!(journal.commit("t", 1, &mismatched, &[]).is_err());
    mismatched["htlc_funding_history"]["first"][0]["outpoint"] =
        initial["htlc_spend_history"]["first"][0]["outpoint"].clone();
    Journal::memory()
        .unwrap()
        .commit("matching", 0, &mismatched, &[])
        .unwrap();
    let mut appended = initial.clone();
    appended["htlc_spend_history"]["first"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "outpoint":format!("{}:0", "11".repeat(32)),
            "txid":"22".repeat(32),
            "block_hash":"55".repeat(32),
            "refund":false
        }));
    appended["watch_reorg_pending"]["first"] = true.into();
    assert!(journal.commit("t", 1, &appended, &[]).is_err());
    appended["settlement_observation_fault"]["first"] = true.into();
    journal.commit("t", 1, &appended, &[]).unwrap();
}

#[test]
fn mixed_spend_histories_require_both_legs_paused() {
    let mut journal = Journal::memory().unwrap();
    let mut mixed = json!({
        "htlc_spend_history":{
            "first":[{"outpoint":format!("{}:0", "11".repeat(32)),"txid":"33".repeat(32),"block_hash":"44".repeat(32),"refund":false}],
            "second":[{"outpoint":format!("{}:0", "22".repeat(32)),"txid":"55".repeat(32),"block_hash":"66".repeat(32),"refund":true}],
        },
        "watch_reorg_pending":{"first":false,"second":true},
        "settlement_observation_fault":{"second":true},
    });
    assert!(journal.commit("mixed", 0, &mixed, &[]).is_err());
    mixed["watch_reorg_pending"]["first"] = true.into();
    mixed["settlement_observation_fault"]["first"] = true.into();
    journal.commit("mixed", 0, &mixed, &[]).unwrap();
}

#[test]
fn funding_release_requires_immutable_matching_frozen_transaction() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("funding-journal.db");
    let mut j = Journal::open(&path, &[42; 32]).unwrap();
    assert!(j
        .commit("trade", 0, &json!({"funding_released":true}), &[])
        .is_err());
    let vector: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding = &vector["transactions"][0];
    let frozen = json!({
        "txid": funding["txid"],
        "raw_hex": funding["raw_hex"],
        "prevouts": [{
            "txid": "4242424242424242424242424242424242424242424242424242424242424242",
            "vout": "1",
            "amount_sat": funding["input_amount"],
            "script_pubkey": "0014185140bb54704a9e735016faa7a8dbee4449bddc"
        }]
    });
    let mut invalid = frozen.clone();
    invalid["txid"] = "00".into();
    assert!(j
        .commit("trade", 0, &json!({"frozen_funding":invalid}), &[])
        .is_err());
    invalid = frozen.clone();
    invalid["prevouts"][0]["vout"] = "2".into();
    assert!(j
        .commit("trade", 0, &json!({"frozen_funding":invalid}), &[])
        .is_err());
    invalid = frozen.clone();
    invalid["raw_hex"] = funding["stripped_hex"].clone();
    assert!(j
        .commit("trade", 0, &json!({"frozen_funding":invalid}), &[])
        .is_err());
    invalid = frozen.clone();
    let mut tampered: Transaction =
        deserialize(&hex::decode(funding["raw_hex"].as_str().unwrap()).unwrap()).unwrap();
    let mut witness = tampered.input[0]
        .witness
        .iter()
        .map(|item| item.to_vec())
        .collect::<Vec<_>>();
    witness[0][5] ^= 1;
    tampered.input[0].witness = Witness::from_slice(&witness);
    invalid["raw_hex"] = hex::encode(serialize(&tampered)).into();
    assert!(j
        .commit("trade", 0, &json!({"frozen_funding":invalid}), &[])
        .is_err());
    invalid = frozen.clone();
    invalid["prevouts"][0]["amount_sat"] = "201001".into();
    assert!(j
        .commit("trade", 0, &json!({"frozen_funding":invalid}), &[])
        .is_err());
    let state = json!({"frozen_funding":frozen,"funding_released":false});
    j.commit("trade", 0, &state, &[]).unwrap();
    let mut changed = state.clone();
    changed["frozen_funding"]["txid"] = "00".into();
    assert!(j.commit("trade", 1, &changed, &[]).is_err());
    let mut released = state;
    released["funding_released"] = true.into();
    assert!(j.commit("trade", 1, &released, &[]).is_err());
    let intent = Action {
        id: format!("funding:{}", funding["txid"].as_str().unwrap()),
        payload: json!({
            "type":"BROADCAST_FUNDING",
            "txid":funding["txid"],
            "raw_hex":funding["raw_hex"],
        }),
    };
    let mut wrong_raw = intent.clone();
    wrong_raw.payload["raw_hex"] = funding["stripped_hex"].clone();
    assert!(j.commit("trade", 1, &released, &[wrong_raw]).is_err());
    let mut wrong_id = intent.clone();
    wrong_id.id = "funding:wrong".into();
    assert!(j.commit("trade", 1, &released, &[wrong_id]).is_err());
    let mut extra_field = intent.clone();
    extra_field.payload["unverified"] = true.into();
    assert!(j.commit("trade", 1, &released, &[extra_field]).is_err());
    j.commit("trade", 1, &released, std::slice::from_ref(&intent))
        .unwrap();
    drop(j);
    let mut j = Journal::open(&path, &[42; 32]).unwrap();
    assert_eq!(
        j.load("trade").unwrap().unwrap().1["funding_released"],
        true
    );
    assert_eq!(j.pending("trade").unwrap().len(), 1);
    let mut removed = released;
    removed.as_object_mut().unwrap().remove("frozen_funding");
    assert!(j.commit("trade", 2, &removed, &[]).is_err());
}
#[test]
fn action_id_cannot_change_payload() {
    let mut j = Journal::memory().unwrap();
    j.commit(
        "t",
        0,
        &json!({}),
        &[Action {
            id: "a".into(),
            payload: json!({"raw_tx":"one"}),
        }],
    )
    .unwrap();
    assert!(j
        .commit(
            "t",
            1,
            &json!({}),
            &[Action {
                id: "a".into(),
                payload: json!({"raw_tx":"other"})
            }]
        )
        .is_err());
    assert_eq!(j.load("t").unwrap().unwrap().0, 1);
}
#[test]
fn disk_state_is_encrypted_and_restarts_require_same_key() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    {
        let mut j = Journal::open(&path, &key).unwrap();
        j.commit(
            "t",
            0,
            &json!({"secret":"never-store-this-plaintext","secret_exposure_possible":true,"secret_hex":exposure_state()["secret_hex"],"exposure_record":exposure_state()["exposure_record"]}),
            &[Action {
                id: "ready".into(),
                payload: json!({"sensitive":"never-store-this-plaintext"}),
            }],
        )
        .unwrap();
    }
    let data = std::fs::read(&path).unwrap();
    assert!(!data
        .windows(b"never-store-this-plaintext".len())
        .any(|s| s == b"never-store-this-plaintext"));
    let good = Journal::open(&path, &key).unwrap();
    assert_eq!(
        good.load("t").unwrap().unwrap().1["secret"],
        "never-store-this-plaintext"
    );
    assert!(Journal::open(&path, &[41; 32]).is_err());
    assert!(good.pending("t").is_ok());
}
#[test]
fn encrypted_recovery_import_starts_in_recovery_only_and_cannot_overwrite_live_state() {
    let mut source = Journal::memory().unwrap();
    source
        .commit(
            "t",
            0,
            &json!({"secret":"backup-test-secret","secret_exposure_possible":true,"secret_hex":exposure_state()["secret_hex"],"exposure_record":exposure_state()["exposure_record"]}),
            &[Action {
                id: "redeem".into(),
                payload: json!({"raw":"sensitive"}),
            }],
        )
        .unwrap();
    let package = source.export_recovery("t", &[5; 32]).unwrap();
    assert!(!package.to_string().contains("backup-test-secret"));
    let mut restored = Journal::memory().unwrap();
    assert!(restored.import_recovery(&package, &[6; 32]).is_err());
    restored.import_recovery(&package, &[5; 32]).unwrap();
    let state = restored.load("t").unwrap().unwrap().1;
    assert_eq!(state["recovery_only"], true);
    assert_eq!(state["secret_exposure_possible"], true);
    assert_eq!(state["secret"], "backup-test-secret");
    assert!(restored.pending("t").unwrap().is_empty());
    assert!(restored.import_recovery(&package, &[5; 32]).is_err());
}

#[test]
fn ordinary_initial_commit_cannot_claim_recovery_import_provenance() {
    let mut source = Journal::memory().unwrap();
    source
        .commit("recovered", 0, &json!({"local_note":"source"}), &[])
        .unwrap();
    let package = source.export_recovery("recovered", &[5; 32]).unwrap();
    let mut imported = Journal::memory().unwrap();
    imported.import_recovery(&package, &[5; 32]).unwrap();
    let before = imported.load("recovered").unwrap();
    let authentic_state = before.clone().unwrap().1;
    let claims = [
        authentic_state,
        json!({"recovery_only":true}),
        json!({"restored_revision":1}),
        json!({"recovery_pending_actions":[]}),
        json!({"recovery_only":false,"restored_revision":1,"recovery_pending_actions":[]}),
        json!({"recovery_only":true,"restored_revision":1,"recovery_pending_actions":[],"watch_risk_reviews":[]}),
    ];
    for guarded in [false, true] {
        for (index, state) in claims.iter().enumerate() {
            let directory = tempfile::tempdir().unwrap();
            let mut target = if guarded {
                Journal::create_guarded(
                    &directory.path().join("journal.sqlite"),
                    &[42; 32],
                    SqliteCheckpointStore::open(&directory.path().join("checkpoint.sqlite"))
                        .unwrap(),
                )
                .unwrap()
            } else {
                Journal::memory().unwrap()
            };
            assert!(
                target.commit("recovered", 0, state, &[]).is_err(),
                "guarded={guarded}, claim={index}"
            );
            assert!(target.load("recovered").unwrap().is_none());
            assert!(target.pending("recovered").unwrap().is_empty());
            assert_eq!(imported.load("recovered").unwrap(), before);
        }
    }
}

#[test]
fn authenticated_recovery_reimport_preserves_history_and_never_activates_outbox() {
    let mut source = Journal::memory().unwrap();
    source
        .commit(
            "recovered",
            0,
            &json!({"local_note":"source"}),
            &[Action {
                id: "notice:historical".into(),
                payload: json!({"type":"NOTICE"}),
            }],
        )
        .unwrap();
    let package = source.export_recovery("recovered", &[5; 32]).unwrap();
    let directory = tempfile::tempdir().unwrap();
    let mut first = Journal::create_guarded(
        &directory.path().join("first.sqlite"),
        &[42; 32],
        SqliteCheckpointStore::open(&directory.path().join("first-checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    first.import_recovery(&package, &[5; 32]).unwrap();
    let (revision, mut state) = first.load("recovered").unwrap().unwrap();
    state["local_note"] = "observed after import".into();
    first.commit("recovered", revision, &state, &[]).unwrap();
    let before = first.load("recovered").unwrap().unwrap();
    let repack = first.export_recovery("recovered", &[6; 32]).unwrap();
    let mut second = Journal::create_guarded(
        &directory.path().join("second.sqlite"),
        &[43; 32],
        SqliteCheckpointStore::open(&directory.path().join("second-checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    assert!(second.import_recovery(&repack, &[5; 32]).is_err());
    assert!(second.load("recovered").unwrap().is_none());
    second.import_recovery(&repack, &[6; 32]).unwrap();
    let (_, restored) = second.load("recovered").unwrap().unwrap();
    assert_eq!(restored["local_note"], before.1["local_note"]);
    assert_eq!(restored["restored_revision"], before.0);
    assert_eq!(restored["recovery_pending_actions"], json!([]));
    assert_eq!(restored["recovery_only"], true);
    assert!(first.pending("recovered").unwrap().is_empty());
    assert!(second.pending("recovered").unwrap().is_empty());
    assert_eq!(first.load("recovered").unwrap().unwrap(), before);
}

#[test]
fn recovery_only_cannot_be_cleared_or_enqueue_funds_with_generic_commit() {
    let mut source = Journal::memory().unwrap();
    source.commit("recovered", 0, &json!({}), &[]).unwrap();
    let package = source.export_recovery("recovered", &[5; 32]).unwrap();
    let mut journal = Journal::memory().unwrap();
    journal.import_recovery(&package, &[5; 32]).unwrap();
    let before = journal.load("recovered").unwrap();
    let mut state = before.clone().unwrap().1;
    state["recovery_only"] = false.into();
    assert!(journal.commit("recovered", 1, &state, &[]).is_err());
    state["recovery_only"] = true.into();
    assert!(journal
        .commit(
            "recovered",
            1,
            &state,
            &[Action {
                id: "refund:test".into(),
                payload: json!({"type":"BROADCAST_REFUND"}),
            }],
        )
        .is_err());
    assert_eq!(journal.load("recovered").unwrap(), before);
    assert!(journal.pending("recovered").unwrap().is_empty());

    let mut old_outbox = Journal::memory().unwrap();
    old_outbox
        .commit(
            "trade",
            0,
            &json!({}),
            &[
                Action {
                    id: "refund:old".into(),
                    payload: json!({"type":"BROADCAST_REFUND","txid":"old"}),
                },
                Action {
                    id: "notice:old".into(),
                    payload: json!({"type":"NOTICE"}),
                },
            ],
        )
        .unwrap();
    old_outbox
        .commit("trade", 1, &json!({"recovery_only":true}), &[])
        .unwrap();
    assert!(old_outbox
        .with_pending_action("trade", "refund:old", |_| {
            panic!("recovery-only journal must not dispatch old funds")
        })
        .unwrap()
        .is_none());
    assert!(old_outbox
        .has_unacked_action("trade", "refund:old")
        .unwrap());
    assert!(old_outbox.ack("trade", "notice:old").is_err());
    assert!(old_outbox
        .has_unacked_action("trade", "notice:old")
        .unwrap());
    assert!(old_outbox.pending("trade").unwrap().is_empty());
}

#[test]
fn an_operator_can_release_a_commit_interrupted_before_the_database_wrote() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("swap.sqlite");
    let checkpoint = dir.path().join("checkpoint.sqlite");
    let key = [42u8; 32];
    let mut journal = Journal::create_guarded(
        &path,
        &key,
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    journal
        .commit("trade", 0, &json!({"stage":"created"}), &[])
        .unwrap();
    drop(journal);
    // A crash after the external checkpoint began and before SQLite committed.
    let mut store = SqliteCheckpointStore::open(&checkpoint).unwrap();
    let previous = store.current().unwrap().unwrap();
    let lost = [7u8; 32];
    store.begin_checkpoint(previous, lost).unwrap();
    drop(store);
    let open = || {
        Journal::open_guarded(
            &path,
            &key,
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
        )
    };
    assert!(open().is_err());
    let release = |key: &[u8; 32], next: [u8; 32]| {
        Journal::release_interrupted_commit(
            &path,
            key,
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
            next,
        )
    };
    assert!(release(&key, [8u8; 32]).is_err());
    assert!(release(&[1u8; 32], lost).is_err());
    assert!(open().is_err());
    release(&key, lost).unwrap();
    let mut reopened = open().unwrap();
    assert_eq!(
        reopened.load("trade").unwrap().unwrap().1,
        json!({"stage":"created"})
    );
    reopened
        .commit("trade", 1, &json!({"stage":"later"}), &[])
        .unwrap();
}

#[test]
fn journal_rows_keep_trade_and_action_identifiers_inside_ciphertext() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.db");
    let key = [42u8; 32];
    let action = Action {
        id: "funding:private-action".into(),
        payload: json!({"type":"NOTICE"}),
    };
    Journal::open(&path, &key)
        .unwrap()
        .commit("private-trade", 0, &json!({"stage":"created"}), &[action])
        .unwrap();
    let db = rusqlite::Connection::open(&path).unwrap();
    let mut names: Vec<String> = db
        .prepare("SELECT id FROM trades UNION ALL SELECT trade FROM outbox UNION ALL SELECT id FROM outbox")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
    drop(db);
    names.sort();
    assert_eq!(names.len(), 3);
    for name in &names {
        assert!(name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()));
    }
    let bytes = std::fs::read(&path).unwrap();
    for plain in ["private-trade", "funding:private-action"] {
        assert!(!bytes.windows(plain.len()).any(|w| w == plain.as_bytes()));
    }
    let journal = Journal::open(&path, &key).unwrap();
    assert_eq!(journal.recovery_trade_ids().unwrap(), ["private-trade"]);
    assert_eq!(journal.load("private-trade").unwrap().unwrap().0, 1);
    assert_eq!(
        journal.pending("private-trade").unwrap()[0].id,
        "funding:private-action"
    );
    assert!(Journal::open(&path, &[43u8; 32]).is_err());
}
