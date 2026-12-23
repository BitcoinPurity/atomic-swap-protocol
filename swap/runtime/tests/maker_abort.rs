use purity_order_protocol::MarketLimits;
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits, SignedAgreement};
use purity_swap_runtime::{
    accept_order, resolve_unreleased_maker_inventory, stage_local_abort,
    stage_pre_ready_maker_abort, Action, Journal, MakerAbortInventoryRequest,
    SqliteCheckpointStore,
};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

fn fixtures() -> (Vec<VerifiedEvent>, SignedAgreement, MarketLimits) {
    let values: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let events: Vec<_> = values
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            verify(
                &serde_json::to_vec(&v["event"]).unwrap(),
                VerifyTime {
                    now: 1800000001,
                    future_tolerance: 0,
                },
            )
            .unwrap()
        })
        .collect();
    let c = &events[0].value()["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&events[0], &events[1], &events[2], &assets).unwrap();
    let market = MarketLimits::new(
        assets.base_asset_profile,
        8,
        assets.base_max_money,
        assets.quote_asset_profile,
        8,
        assets.quote_max_money,
    )
    .unwrap();
    (events, agreement, market)
}

fn install(
    journal: &mut Journal,
    e: &[VerifiedEvent],
    a: &SignedAgreement,
    market: &MarketLimits,
    ready: bool,
) {
    accept_order(journal, &e[0], &e[1], &e[2], market, 1800000001).unwrap();
    let mut state = json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":"1800000001","future_tolerance_seconds":"0",
        "order":e[0].value(),"take":e[1].value(),"accept":e[2].value()}});
    let mut actions = vec![];
    if ready {
        state["ready_sent"] = true.into();
        state["watch_installed"] = true.into();
        state["ready_event"] = e[6].value().clone();
        state["ready_event_id"] = e[6].id().into();
        state["watch_plan"] = json!({"agreement_id":a.validated().agreement_id(),
            "first":{"chain_profile":a.validated().first().chain_profile,"script_pubkey":hex::encode(a.validated().first().htlc.script_pubkey().as_bytes()),"from_height":"0","from_block_hash":"22".repeat(32)},
            "second":{"chain_profile":a.validated().second().chain_profile,"script_pubkey":hex::encode(a.validated().second().htlc.script_pubkey().as_bytes()),"from_height":"0","from_block_hash":"44".repeat(32)}});
        actions.push(Action {
            id: e[6].id().into(),
            payload: json!({"type":"READY","event":e[6].value()}),
        });
    }
    journal
        .commit(a.validated().trade_id(), 0, &state, &actions)
        .unwrap();
}

#[test]
fn never_funded_maker_abort_releases_once_before_or_after_ready() {
    let (e, a, market) = fixtures();
    for ready in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let mut j = Journal::create_guarded(
            &dir.path().join("journal"),
            &[42; 32],
            SqliteCheckpointStore::open(&dir.path().join("checkpoint")).unwrap(),
        )
        .unwrap();
        install(&mut j, &e, &a, &market, ready);
        let request = MakerAbortInventoryRequest {
            agreement: &a,
            order: &e[0],
            limits: &market,
        };
        assert!(
            resolve_unreleased_maker_inventory(&request, &mut j, |_| panic!("no signed stop"))
                .is_err()
        );
        if ready {
            stage_local_abort(&mut j, &a, &e[9], 1800000001).unwrap();
        } else {
            stage_pre_ready_maker_abort(&mut j, &a, &e[9], 1800000001).unwrap();
        }
        let before = j.load(e[0].id()).unwrap().unwrap();
        assert!(
            resolve_unreleased_maker_inventory(&request, &mut j, |_| false)
                .unwrap()
                .is_none()
        );
        assert_eq!(j.load(e[0].id()).unwrap(), Some(before.clone()));
        let result = resolve_unreleased_maker_inventory(&request, &mut j, |proof| {
            assert_eq!(proof["abort_event_id"], e[9].id());
            true
        })
        .unwrap()
        .unwrap();
        assert_eq!(
            result.resolution,
            purity_order_protocol::Resolution::UnreleasedAborted
        );
        assert!(!result.already_recorded);
        let after = j.load(e[0].id()).unwrap().unwrap();
        assert_eq!(after.0, before.0 + 1);
        assert_eq!(after.1["inventory"]["reserved"], 0);
        assert_eq!(after.1["inventory"]["remaining"], 100_000_000);
        assert!(
            resolve_unreleased_maker_inventory(&request, &mut j, |_| panic!("historical approval"))
                .unwrap()
                .unwrap()
                .already_recorded
        );
        assert_eq!(j.load(e[0].id()).unwrap(), Some(after.clone()));
        assert!(j.has_unacked_action(e[0].id(), e[2].id()).unwrap());
        assert!(j
            .with_pending_action(e[0].id(), e[2].id(), |_| panic!("aborted ACCEPT"))
            .unwrap()
            .is_none());
        assert!(accept_order(&mut j, &e[0], &e[1], &e[2], &market, 1800000001).is_err());
        let mut changed = after.1.clone();
        changed["maker_inventory_resolutions"][a.validated().trade_id()]["abort_event_id"] =
            "00".repeat(32).into();
        assert!(j.commit(e[0].id(), after.0, &changed, &[]).is_err());
        let mut restarted = Journal::open_guarded(
            &dir.path().join("journal"),
            &[42; 32],
            SqliteCheckpointStore::open(&dir.path().join("checkpoint")).unwrap(),
        )
        .unwrap();
        assert!(
            resolve_unreleased_maker_inventory(&request, &mut restarted, |_| panic!(
                "restart approval"
            ))
            .unwrap()
            .unwrap()
            .already_recorded
        );
        assert_eq!(restarted.load(e[0].id()).unwrap(), Some(after));
    }
}

#[test]
fn abort_inventory_refuses_a_changed_source_or_writer_after_approval() {
    let (e, a, market) = fixtures();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal");
    let checkpoint = dir.path().join("checkpoint");
    let mut j = Journal::create_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    install(&mut j, &e, &a, &market, false);
    stage_pre_ready_maker_abort(&mut j, &a, &e[9], 1800000001).unwrap();
    let before = j.load(e[0].id()).unwrap();
    let request = MakerAbortInventoryRequest {
        agreement: &a,
        order: &e[0],
        limits: &market,
    };
    assert!(resolve_unreleased_maker_inventory(&request, &mut j, |_| {
        let mut replacement = Journal::open_guarded(
            &path,
            &[42; 32],
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
        )
        .unwrap();
        let (revision, mut source) = replacement.load(a.validated().trade_id()).unwrap().unwrap();
        source["watch_reorg_pending"] = json!({"first":true});
        replacement
            .commit(a.validated().trade_id(), revision, &source, &[])
            .unwrap();
        true
    })
    .is_err());
    let mut j = Journal::open_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(j.load(e[0].id()).unwrap(), before);
    assert!(resolve_unreleased_maker_inventory(&request, &mut j, |_| panic!("paused")).is_err());
}

#[test]
fn unreleased_abort_requires_sealed_staging_and_recovery_stays_quarantined() {
    let (e, a, market) = fixtures();
    let dir = tempfile::tempdir().unwrap();
    let mut j = Journal::create_guarded(
        &dir.path().join("original"),
        &[42; 32],
        SqliteCheckpointStore::open(&dir.path().join("original-checkpoint")).unwrap(),
    )
    .unwrap();
    install(&mut j, &e, &a, &market, false);
    let trade = a.validated().trade_id();
    let (revision, mut forged) = j.load(trade).unwrap().unwrap();
    forged["local_abort_event"] = e[9].value().clone();
    forged["local_abort_event_id"] = e[9].id().into();
    assert!(j
        .commit(
            trade,
            revision,
            &forged,
            &[Action {
                id: e[9].id().into(),
                payload: json!({"type":"ABORT","event":e[9].value()})
            }]
        )
        .is_err());
    stage_pre_ready_maker_abort(&mut j, &a, &e[9], 1800000001).unwrap();
    let request = MakerAbortInventoryRequest {
        agreement: &a,
        order: &e[0],
        limits: &market,
    };
    resolve_unreleased_maker_inventory(&request, &mut j, |_| true)
        .unwrap()
        .unwrap();
    let original = j.load(e[0].id()).unwrap().unwrap().1;
    let order_package = j.export_recovery(e[0].id(), &[7; 32]).unwrap();
    let swap_package = j.export_recovery(trade, &[7; 32]).unwrap();
    let mut restored = Journal::create_guarded(
        &dir.path().join("restored"),
        &[42; 32],
        SqliteCheckpointStore::open(&dir.path().join("restored-checkpoint")).unwrap(),
    )
    .unwrap();
    restored.import_recovery(&order_package, &[7; 32]).unwrap();
    restored.import_recovery(&swap_package, &[7; 32]).unwrap();
    assert!(
        resolve_unreleased_maker_inventory(&request, &mut restored, |_| panic!(
            "quarantined approval"
        ))
        .is_err()
    );
    assert!(restored.pending(e[0].id()).unwrap().is_empty());
    purity_swap_runtime::protect_durable_maker_inventories(&mut restored).unwrap();
    let state = restored.load(e[0].id()).unwrap().unwrap().1;
    assert_eq!(
        state["maker_inventory_resolutions"],
        original["maker_inventory_resolutions"]
    );
    assert_eq!(
        state["inventory"]["remaining"],
        original["inventory"]["remaining"]
    );
    assert_eq!(state["inventory"]["reserved"], 0);
    assert_eq!(state["inventory"]["closed"], true);
}

#[test]
fn private_pre_ready_maker_abort_uses_signed_peer_contact_and_no_funding_authority() {
    let (e, a, market) = fixtures();
    let dir = tempfile::tempdir().unwrap();
    let mut journal = Journal::create_guarded(
        &dir.path().join("journal"),
        &[42; 32],
        SqliteCheckpointStore::open(&dir.path().join("checkpoint")).unwrap(),
    )
    .unwrap();
    install(&mut journal, &e, &a, &market, false);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let mut key = [0; 32];
    key[31] = 1;
    let mut body = e[9].value().clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    body["created_at"] = (now - 1).to_string().into();
    body["expires_at"] = (now + 300).to_string().into();
    let abort = purity_wire::sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    stage_pre_ready_maker_abort(&mut journal, &a, &abort, now).unwrap();
    let c = &e[0].value()["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let before = journal.load(a.validated().trade_id()).unwrap().unwrap();
    let sender =
        purity_swap_runtime::private_swap_sender(&journal, &assets, a.validated().trade_id(), &key)
            .unwrap();
    assert_eq!(
        sender.recipient_mailbox,
        e[1].value()["payload"]["contact"]["recipient_mailbox"]
    );
    let result = purity_swap_runtime::dispatch_private_relay_control(
        &mut journal,
        &assets,
        a.validated().trade_id(),
        purity_swap_runtime::PrivateControlKind::Abort,
        &["ws://127.0.0.1:1/ws".into()],
        &key,
    )
    .unwrap();
    assert_eq!(result.status, "retryable");
    assert_eq!(result.attempts, 1);
    assert_eq!(
        journal.load(a.validated().trade_id()).unwrap().unwrap(),
        before
    );
    assert!(journal
        .has_unacked_action(a.validated().trade_id(), abort.id())
        .unwrap());
}

#[test]
fn native_pre_ready_maker_abort_preserves_inventory_and_uses_guarded_authority() {
    let (events, agreement, market) = fixtures();
    let values: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let context = &values[0]["event"]["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal");
    let checkpoint = dir.path().join("checkpoint");
    let mut journal = Journal::create_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    install(&mut journal, &events, &agreement, &market, false);
    let trade = agreement.validated().trade_id();
    let original = journal.load(events[0].id()).unwrap();
    let request = purity_swap_runtime::LocalAbortRequest {
        trade_id: trade,
        phase: "NEGOTIATED",
        reason_code: "USER_ABORT",
        lifetime_seconds: 300,
    };
    let mut key = [0; 32];
    key[31] = 2;
    assert!(purity_swap_runtime::prepare_local_abort(
        &mut journal,
        &assets,
        request,
        &key,
        1800000001
    )
    .is_err());
    key[31] = 1;
    let event =
        purity_swap_runtime::prepare_local_abort(&mut journal, &assets, request, &key, 1800000001)
            .unwrap();
    assert_eq!(journal.load(events[0].id()).unwrap(), original);
    let (revision, state) = journal.load(trade).unwrap().unwrap();
    assert_ne!(state["ready_sent"], true);
    assert!(state.get("watch_plan").is_none());
    assert!(journal.has_unacked_action(trade, event.id()).unwrap());
    drop(journal);
    let mut journal = Journal::open_guarded(
        &path,
        &[42; 32],
        SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(
        purity_swap_runtime::prepare_local_abort(&mut journal, &assets, request, &key, 1800000400)
            .unwrap()
            .value(),
        event.value()
    );
    assert_eq!(journal.load(trade).unwrap().unwrap().0, revision);
    assert_eq!(journal.load(events[0].id()).unwrap(), original);
}
