use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    poll_durable_regtest_cpfps, poll_durable_regtest_fundings, poll_durable_regtest_observations,
    poll_durable_regtest_queued_cancels, poll_durable_regtest_queued_first_redeems,
    poll_durable_regtest_queued_refunds, poll_durable_regtest_recovery_cycle,
    poll_durable_regtest_resolutions, poll_durable_regtest_secret_sources,
    poll_durable_regtest_watches, run_durable_regtest_observation_loop,
    run_durable_regtest_recovery_loop, run_durable_regtest_watch_loop, Action, Journal,
    RecoveryCancelStatus, RecoveryCpfpStatus, RecoveryFirstRedeemStatus, RecoveryFundingStatus,
    RecoveryRefundStatus, RecoveryResolutionStatus, RecoverySecondRedeemStatus,
    RecoverySecretStatus, RecoveryWatchStatus, WatchError,
};
use purity_wire::VerifyTime;
use serde_json::{json, Value};
use std::time::Duration;

#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

#[test]
fn recovery_cycle_accepts_electrum_and_keeps_unfunded_drafts_inactive() {
    let base = unavailable_electrum("purity", 1);
    let quote = unavailable_electrum("bitcoin", 2);
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let assets = ApprovedAssetLimits {
        base_chain_profile: base.bound_runtime_profile_id(),
        quote_chain_profile: quote.bound_runtime_profile_id(),
        ..limits(&events)
    };
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let before = journal.load("draft").unwrap();
    let cycle =
        poll_durable_regtest_recovery_cycle(&mut journal, &assets, [&base, &quote], 1).unwrap();
    assert_eq!(cycle.observations.watches.len(), 1);
    assert!(matches!(
        cycle.observations.watches[0].status,
        RecoveryWatchStatus::NotReady
    ));
    assert!(journal.pending("draft").unwrap().is_empty());
    assert_eq!(journal.load("draft").unwrap(), before);
}

#[test]
fn one_pause_review_rejects_unbound_or_ineligible_grants_before_rpc() {
    use purity_swap_runtime::{
        load_watch_review_context, poll_durable_regtest_watch_reviews, LocalWatchReviewPolicy,
        LocalWatchReviewScope, SqliteCheckpointStore,
    };
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let dir = tempfile::tempdir().unwrap();
    let mut journal = Journal::create_guarded(
        &dir.path().join("journal"),
        &[42; 32],
        SqliteCheckpointStore::open(&dir.path().join("checkpoint")).unwrap(),
    )
    .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    assert!(load_watch_review_context(&journal, &trade).is_err());
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    state["watch_reorg_pending"] = json!({"first":true,"second":false});
    journal.commit(&trade, revision, &state, &[]).unwrap();
    let context = load_watch_review_context(&journal, &trade).unwrap();
    assert_eq!(context.review_count, 0);
    let unavailable = unavailable_electrum("purity", 1);
    let mut policy = LocalWatchReviewPolicy {
        scope: LocalWatchReviewScope::Unfunded,
        expected_review_count: 0,
        pause_context: "00".repeat(32),
        utc_reserve_seconds: 0,
    };
    let before = journal.load(&trade).unwrap();
    for (scope, count, digest, reserve) in [
        (LocalWatchReviewScope::Unfunded, 0, "00".repeat(32), 0),
        (
            LocalWatchReviewScope::Unfunded,
            1,
            context.pause_context.clone(),
            0,
        ),
        (
            LocalWatchReviewScope::FirstFunded,
            0,
            context.pause_context.clone(),
            30,
        ),
    ] {
        policy.scope = scope;
        policy.expected_review_count = count;
        policy.pause_context = digest;
        policy.utc_reserve_seconds = reserve;
        let grants = std::collections::BTreeMap::from([(trade.clone(), policy.clone())]);
        let results = poll_durable_regtest_watch_reviews(
            &mut journal,
            &limits,
            [&unavailable, &unavailable],
            &grants,
            |_, _| panic!("unbound/ineligible grant"),
        )
        .unwrap();
        assert!(matches!(results[0].result, Err(WatchError::State)));
        assert_eq!(journal.load(&trade).unwrap(), before);
    }
    let (rev, mut changed) = journal.load(&trade).unwrap().unwrap();
    changed["watch_reorg_pending"]["second"] = true.into();
    journal.commit(&trade, rev, &changed, &[]).unwrap();
    assert_ne!(
        load_watch_review_context(&journal, &trade)
            .unwrap()
            .pause_context,
        context.pause_context
    );
    policy.expected_review_count = 1024;
    let invalid = std::collections::BTreeMap::from([(trade, policy)]);
    assert!(poll_durable_regtest_watch_reviews(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        &invalid,
        |_, _| panic!("invalid policy")
    )
    .is_err());
}

#[test]
fn peer_funding_pass_skips_drafts_and_missing_notices_without_rpc() {
    use purity_swap_runtime::{poll_durable_regtest_peer_fundings, RecoveryPeerFundingStatus};
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    for ready_index in [6, 7] {
        let mut journal = Journal::memory().unwrap();
        journal
            .commit("draft", 0, &json!({"stage":"draft"}), &[])
            .unwrap();
        let trade = install_ready(&mut journal, &events, &limits, true, ready_index);
        let unavailable = unavailable_electrum("purity", 1);
        let before = journal.load(&trade).unwrap();
        let outcomes =
            poll_durable_regtest_peer_fundings(&mut journal, &limits, [&unavailable, &unavailable])
                .unwrap();
        assert_eq!(outcomes.len(), 2);
        assert!(outcomes.iter().any(|item| item.trade_id == "draft"
            && matches!(item.status, RecoveryPeerFundingStatus::NotReady)));
        assert!(outcomes.iter().any(|item| item.trade_id == trade
            && matches!(item.status, RecoveryPeerFundingStatus::NoNotice)));
        assert_eq!(journal.load(&trade).unwrap(), before);
    }
}

#[test]
fn durable_cpfp_dispatch_skips_drafts_and_unsigned_work_without_rpc() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes = purity_swap_runtime::poll_durable_regtest_queued_cpfps(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        None,
    )
    .unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(matches!(
        outcomes
            .iter()
            .find(|x| x.trade_id == "draft")
            .unwrap()
            .status,
        purity_swap_runtime::RecoveryCpfpDispatchStatus::NotReady
    ));
    assert!(matches!(
        outcomes
            .iter()
            .find(|x| x.trade_id == trade)
            .unwrap()
            .status,
        purity_swap_runtime::RecoveryCpfpDispatchStatus::NoQueuedCpfp
    ));
}

#[test]
fn invalid_cpfp_cycle_policy_rejects_before_observation_or_actions() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let before = journal.load(&trade).unwrap().unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    assert!(matches!(
        purity_swap_runtime::poll_durable_regtest_recovery_cycle_with_cpfp_policy(
            &mut journal,
            &limits,
            [&unavailable, &unavailable],
            1,
            Some(purity_swap_runtime::LocalCpfpDispatchPolicy {
                max_fee_sat: 0,
                min_fee_increment_sat: 500
            }),
        ),
        Err(purity_swap_runtime::Error::Conflict)
    ));
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
}

#[test]
fn funding_dispatch_requires_released_work_and_valid_local_policy() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let before = journal.load(&trade).unwrap().unwrap();
    let outcomes =
        purity_swap_runtime::poll_durable_regtest_queued_fundings(&mut journal, &limits, None)
            .unwrap();
    assert!(matches!(
        outcomes
            .iter()
            .find(|item| item.trade_id == "draft")
            .unwrap()
            .status,
        purity_swap_runtime::RecoveryFundingDispatchStatus::NotReady
    ));
    assert!(matches!(
        outcomes
            .iter()
            .find(|item| item.trade_id == trade)
            .unwrap()
            .status,
        purity_swap_runtime::RecoveryFundingDispatchStatus::NotReleased
    ));
    let invalid = purity_swap_runtime::LocalFundingRiskPolicy {
        max_own_amount: 0,
        min_root_depth: 101,
        min_first_confirmations: 1,
        min_first_chainwork_delta: 2,
        max_fee_sat: 1000,
        max_tip_age_seconds: 30,
        min_refund_headroom_seconds: 300,
    };
    let unavailable = unavailable_electrum("purity", 1);
    assert!(matches!(
        purity_swap_runtime::poll_durable_regtest_recovery_cycle_with_policies(
            &mut journal,
            &limits,
            [&unavailable, &unavailable],
            1,
            Some(invalid),
            None
        ),
        Err(purity_swap_runtime::Error::Conflict)
    ));
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
}

#[test]
fn peer_first_participant_review_has_separate_scope_and_rejects_missing_confirmation_before_rpc() {
    use purity_swap_runtime::{
        LocalWatchReviewPolicy, LocalWatchReviewScope, SqliteCheckpointStore,
    };
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let dir = tempfile::tempdir().unwrap();
    let mut journal = Journal::create_guarded(
        &dir.path().join("journal"),
        &[42; 32],
        SqliteCheckpointStore::open(&dir.path().join("checkpoint")).unwrap(),
    )
    .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&journal, &trade, &limits)
            .unwrap();
    let notice = first_notice_fixture(&events, &agreement);
    purity_swap_runtime::record_peer_first_funding_notice(
        &mut journal,
        &agreement,
        &notice,
        1_800_000_001,
    )
    .unwrap();
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    state["watch_reorg_pending"] = json!({"first":true,"second":false});
    journal.commit(&trade, revision, &state, &[]).unwrap();
    let context = purity_swap_runtime::load_watch_review_context(&journal, &trade).unwrap();
    let policy:LocalWatchReviewPolicy=serde_json::from_value(json!({"scope":"peer_first_funded_participant","expected_review_count":0,"pause_context":context.pause_context,"utc_reserve_seconds":1})).unwrap();
    assert_eq!(
        policy.scope,
        LocalWatchReviewScope::PeerFirstFundedParticipant
    );
    assert!(policy.is_valid());
    let mut zero = policy.clone();
    zero.utc_reserve_seconds = 0;
    assert!(!zero.is_valid());
    let before = journal.load(&trade).unwrap().unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    for scope in [
        LocalWatchReviewScope::Unfunded,
        LocalWatchReviewScope::FirstFunded,
        LocalWatchReviewScope::BothFundedInitiator,
        LocalWatchReviewScope::BothFundedParticipant,
        policy.scope,
    ] {
        let mut scoped = policy.clone();
        scoped.scope = scope;
        if scope == LocalWatchReviewScope::Unfunded {
            scoped.utc_reserve_seconds = 0;
        }
        let result = purity_swap_runtime::poll_durable_regtest_watch_reviews(
            &mut journal,
            &limits,
            [&unavailable, &unavailable],
            &std::collections::BTreeMap::from([(trade.clone(), scoped)]),
            |_, _| panic!("ineligible scope reached approval"),
        )
        .unwrap();
        assert!(matches!(result[0].result, Err(WatchError::State)));
        assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
    }
}

fn first_notice_fixture(
    events: &Value,
    agreement: &purity_swap::SignedAgreement,
) -> purity_wire::VerifiedEvent {
    use bitcoin::hashes::{sha256, Hash};
    let mut body = events[8]["event"].clone();
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    body["payload"]["script_hash"] =
        sha256::Hash::hash(agreement.validated().first().htlc.script().as_bytes())
            .to_string()
            .into();
    sign_first_notice(body)
}

fn sign_first_notice(mut body: Value) -> purity_wire::VerifiedEvent {
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    let mut key = [0; 32];
    key[31] = 1;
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
fn participant_records_first_notice_before_own_funding_idempotently() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&journal, &trade, &limits)
            .unwrap();
    let notice = first_notice_fixture(&events, &agreement);
    let before_pending = journal.pending(&trade).unwrap();
    let outpoint = purity_swap_runtime::record_peer_first_funding_notice(
        &mut journal,
        &agreement,
        &notice,
        1_800_000_001,
    )
    .unwrap();
    let saved = journal.load(&trade).unwrap().unwrap();
    assert_eq!(saved.1["peer_ready_event"], events[6]["event"]);
    assert_eq!(saved.1["first_funding_notice_event"], *notice.value());
    assert_eq!(
        saved.1["first_funding_outpoint"]["txid"],
        outpoint.txid.to_string()
    );
    assert!(saved.1.get("frozen_funding").is_none());
    assert!(saved.1.get("peer_first_funding_confirmation").is_none());
    assert_ne!(saved.1["funding_released"], true);
    assert_eq!(
        serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
        serde_json::to_value(before_pending).unwrap()
    );
    assert_eq!(
        purity_swap_runtime::record_peer_first_funding_notice(
            &mut journal,
            &agreement,
            &notice,
            1_800_000_501
        )
        .unwrap(),
        outpoint
    );
    assert_eq!(journal.load(&trade).unwrap().unwrap(), saved);
    let mut changed = notice.value().clone();
    changed["payload"]["txid"] = "66".repeat(32).into();
    assert!(purity_swap_runtime::record_peer_first_funding_notice(
        &mut journal,
        &agreement,
        &sign_first_notice(changed),
        1_800_000_001
    )
    .is_err());
    assert_eq!(journal.load(&trade).unwrap().unwrap(), saved);
}

#[test]
fn early_first_notice_rejects_wrong_contract_role_ready_and_future_without_mutation() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&journal, &trade, &limits)
            .unwrap();
    let notice = first_notice_fixture(&events, &agreement);
    let before = journal.load(&trade).unwrap().unwrap();
    for (field, value) in [
        ("amount", json!("1")),
        ("script_hash", json!("55".repeat(32))),
        ("leg", json!("second")),
        ("vout", json!("4294967296")),
        ("agreement_id", json!("66".repeat(32))),
    ] {
        let mut invalid = notice.value().clone();
        invalid["payload"][field] = value;
        assert!(
            purity_swap_runtime::record_peer_first_funding_notice(
                &mut journal,
                &agreement,
                &sign_first_notice(invalid),
                1_800_000_001
            )
            .is_err(),
            "{field}"
        );
        assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
    }
    let mut mismatched = notice.value().clone();
    mismatched["payload"]["ready_events"][1] = events[6]["event"].clone();
    assert!(purity_swap_runtime::record_peer_first_funding_notice(
        &mut journal,
        &agreement,
        &sign_first_notice(mismatched),
        1_800_000_001
    )
    .is_err());
    assert!(purity_swap_runtime::record_peer_first_funding_notice(
        &mut journal,
        &agreement,
        &notice,
        1_799_999_999
    )
    .is_err());
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
    let mut wrong_role = Journal::memory().unwrap();
    install_ready(&mut wrong_role, &events, &limits, true, 6);
    let wrong_before = wrong_role.load(&trade).unwrap().unwrap();
    assert!(purity_swap_runtime::record_peer_first_funding_notice(
        &mut wrong_role,
        &agreement,
        &notice,
        1_800_000_001
    )
    .is_err());
    assert_eq!(wrong_role.load(&trade).unwrap().unwrap(), wrong_before);
}

#[test]
fn early_first_notice_requires_transcript_and_keeps_existing_peer_ready_binding() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut valid = Journal::memory().unwrap();
    let trade = install_ready(&mut valid, &events, &limits, true, 7);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&valid, &trade, &limits).unwrap();
    let notice = first_notice_fixture(&events, &agreement);
    let mut missing = Journal::memory().unwrap();
    install_ready(&mut missing, &events, &limits, false, 7);
    let before = missing.load(&trade).unwrap().unwrap();
    assert!(purity_swap_runtime::record_peer_first_funding_notice(
        &mut missing,
        &agreement,
        &notice,
        1_800_000_001
    )
    .is_err());
    assert_eq!(missing.load(&trade).unwrap().unwrap(), before);
    let (revision, mut state) = valid.load(&trade).unwrap().unwrap();
    let mut body = events[6]["event"].clone();
    body["nonce"] = "77".repeat(32).into();
    let peer = sign_first_notice(body);
    state["peer_ready_event"] = peer.value().clone();
    state["peer_ready_event_id"] = peer.id().into();
    valid.commit(&trade, revision, &state, &[]).unwrap();
    let bound = valid.load(&trade).unwrap().unwrap();
    assert!(purity_swap_runtime::record_peer_first_funding_notice(
        &mut valid,
        &agreement,
        &notice,
        1_800_000_001
    )
    .is_err());
    assert_eq!(valid.load(&trade).unwrap().unwrap(), bound);
    let mut matching = notice.value().clone();
    matching["payload"]["ready_events"][0] = peer.value().clone();
    purity_swap_runtime::record_peer_first_funding_notice(
        &mut valid,
        &agreement,
        &sign_first_notice(matching),
        1_800_000_001,
    )
    .unwrap();
    assert_eq!(
        valid.load(&trade).unwrap().unwrap().1["peer_ready_event"],
        *peer.value()
    );
}

#[test]
fn expired_first_notice_can_be_observed_on_paused_and_recovery_only_sources() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&journal, &trade, &limits)
            .unwrap();
    let notice = first_notice_fixture(&events, &agreement);
    let before_notice_backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
    let mut early_restored = Journal::memory().unwrap();
    early_restored
        .import_recovery(&before_notice_backup, &[7; 32])
        .unwrap();
    purity_swap_runtime::record_peer_first_funding_notice(
        &mut early_restored,
        &agreement,
        &notice,
        1_800_000_501,
    )
    .unwrap();
    let recovered = early_restored.load(&trade).unwrap().unwrap().1;
    assert_eq!(recovered["recovery_only"], true);
    assert!(recovered.get("frozen_funding").is_none());
    assert!(early_restored.pending(&trade).unwrap().is_empty());
    let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
    state["watch_reorg_pending"] = json!({"first":true,"second":false});
    journal.commit(&trade, revision, &state, &[]).unwrap();
    purity_swap_runtime::record_peer_first_funding_notice(
        &mut journal,
        &agreement,
        &notice,
        1_800_000_501,
    )
    .unwrap();
    let backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&backup, &[7; 32]).unwrap();
    let saved = restored.load(&trade).unwrap().unwrap();
    assert_eq!(saved.1["recovery_only"], true);
    purity_swap_runtime::record_peer_first_funding_notice(
        &mut restored,
        &agreement,
        &notice,
        1_800_000_601,
    )
    .unwrap();
    assert_eq!(restored.load(&trade).unwrap().unwrap(), saved);
    assert!(restored.pending(&trade).unwrap().is_empty());
    assert_eq!(saved.1["watch_reorg_pending"]["first"], true);
    assert!(saved.1.get("frozen_funding").is_none());
}

fn limits(events: &Value) -> ApprovedAssetLimits<'_> {
    let context = &events[0]["event"]["payload"]["context"];
    ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}

fn install_ready(
    journal: &mut Journal,
    events: &Value,
    limits: &ApprovedAssetLimits<'_>,
    transcript: bool,
    ready_index: usize,
) -> String {
    let verified = [0, 1, 2].map(|index| {
        purity_wire::verify(
            &serde_json::to_vec(&events[index]["event"]).unwrap(),
            VerifyTime {
                now: 1_800_000_001,
                future_tolerance: 0,
            },
        )
        .unwrap()
    });
    let agreement =
        validate_signed_agreement(&verified[0], &verified[1], &verified[2], limits).unwrap();
    let ready = &events[ready_index]["event"];
    let trade = agreement.validated().trade_id().to_owned();
    let terms = agreement.validated();
    let mut state = json!({
        "ready_sent":true,
        "ready_event_id":ready["event_id"],
        "ready_event":ready,
        "watch_installed":true,
        "watch_plan":{
            "agreement_id":terms.agreement_id(),
            "first":{"chain_profile":terms.first().chain_profile,"script_pubkey":hex::encode(terms.first().htlc.script_pubkey().as_bytes()),"from_height":"0","from_block_hash":"22".repeat(32)},
            "second":{"chain_profile":terms.second().chain_profile,"script_pubkey":hex::encode(terms.second().htlc.script_pubkey().as_bytes()),"from_height":"0","from_block_hash":"44".repeat(32)},
        },
    });
    if transcript {
        state["signed_agreement_transcript"] = json!({
            "version":"1",
            "verified_at_utc":"1800000001",
            "future_tolerance_seconds":"0",
            "order":events[0]["event"],
            "take":events[1]["event"],
            "accept":events[2]["event"],
        });
    }
    journal
        .commit(
            &trade,
            0,
            &state,
            &[Action {
                id: ready["event_id"].as_str().unwrap().into(),
                payload: json!({"type":"READY","event":ready}),
            }],
        )
        .unwrap();
    trade
}

#[test]
fn restart_watch_pass_enumerates_trades_and_keeps_backend_fault_local() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("watch.sqlite");
    let key = [42u8; 32];
    let mut old = Journal::open(&path, &key).unwrap();
    old.commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut old, &events, &limits, true, 6);
    drop(old);
    let mut journal = Journal::open(&path, &key).unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_watches(&mut journal, &limits, [&unavailable, &unavailable], 1)
            .unwrap();
    assert_eq!(outcomes.len(), 2);
    let draft = outcomes
        .iter()
        .find(|item| item.trade_id == "draft")
        .unwrap();
    assert!(matches!(draft.status, RecoveryWatchStatus::NotReady));
    let watched = outcomes.iter().find(|item| item.trade_id == trade).unwrap();
    assert!(matches!(
        watched.status,
        RecoveryWatchStatus::Watch(Err(WatchError::Backend))
    ));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(state["watch_reorg_pending"]["first"], true);
    assert_eq!(state["watch_reorg_pending"]["second"], true);
    drop(journal);
    let reopened = Journal::open(&path, &key).unwrap();
    let persisted = reopened.load(&trade).unwrap().unwrap().1;
    assert_eq!(persisted["watch_reorg_pending"]["first"], true);
    assert_eq!(persisted["watch_reorg_pending"]["second"], true);
}

#[test]
fn durable_second_redeem_scan_skips_drafts_and_no_queued_redeem_without_rpc() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes = purity_swap_runtime::poll_durable_regtest_second_redeems(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
    )
    .unwrap();
    assert_eq!(outcomes.len(), 2);
    let draft = outcomes
        .iter()
        .find(|item| item.trade_id == "draft")
        .unwrap();
    assert!(matches!(draft.status, RecoverySecondRedeemStatus::NotReady));
    let ready = outcomes.iter().find(|item| item.trade_id == trade).unwrap();
    assert!(matches!(
        ready.status,
        RecoverySecondRedeemStatus::NoQueuedRedeem
    ));
}

#[test]
fn restart_watch_pass_reports_missing_terms_without_querying_chains() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, false, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_watches(&mut journal, &limits, [&unavailable, &unavailable], 1)
            .unwrap();
    assert_eq!(outcomes.len(), 1);
    assert_eq!(outcomes[0].trade_id, trade);
    assert!(matches!(
        outcomes[0].status,
        RecoveryWatchStatus::NeedsAgreement
    ));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(state["watch_reorg_pending"]["first"], true);
    assert_eq!(state["watch_reorg_pending"]["second"], true);
    let revision = journal.load(&trade).unwrap().unwrap().0;
    poll_durable_regtest_watches(&mut journal, &limits, [&unavailable, &unavailable], 1).unwrap();
    assert_eq!(journal.load(&trade).unwrap().unwrap().0, revision);
}

#[test]
fn durable_watch_loop_accepts_electrum_configuration_without_node_credentials() {
    use bitcoin::{blockdata::constants::genesis_block, Network};
    use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};

    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let assets = limits(&events);
    let profile = RegtestRuntimeProfile::parse(
        &serde_json::to_vec(&json!({
            "profile_version":"1", "chain":"purity", "network":"regtest", "runtime_enabled":true,
            "decimals":"8", "max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":"33".repeat(32),
                "genesis_hash":genesis_block(Network::Regtest).block_hash()},
        }))
        .unwrap(),
    )
    .unwrap();
    let backend = ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &profile).unwrap();
    let mut journal = Journal::memory().unwrap();
    journal.commit("draft", 0, &json!({}), &[]).unwrap();
    let mut passes = 0;
    run_durable_regtest_watch_loop(
        &mut journal,
        &assets,
        [&backend, &backend],
        128,
        Duration::from_millis(1),
        |rows| {
            passes += 1;
            assert!(matches!(rows[0].status, RecoveryWatchStatus::NotReady));
            true
        },
    )
    .unwrap();
    assert_eq!(passes, 1);
    let resolutions =
        poll_durable_regtest_resolutions(&mut journal, &assets, [&backend, &backend]).unwrap();
    assert!(matches!(
        resolutions[0].status,
        RecoveryResolutionStatus::NotReady
    ));
}

#[test]
fn restart_watch_loop_retries_backend_faults_without_losing_other_trades() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    let mut passes = 0;
    run_durable_regtest_watch_loop(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        1,
        Duration::from_millis(1),
        |outcomes| {
            passes += 1;
            assert_eq!(outcomes.len(), 2);
            assert!(outcomes.iter().any(|item| {
                item.trade_id == trade
                    && matches!(
                        item.status,
                        RecoveryWatchStatus::Watch(Err(WatchError::Backend))
                    )
            }));
            assert!(outcomes.iter().any(|item| {
                item.trade_id == "draft" && matches!(item.status, RecoveryWatchStatus::NotReady)
            }));
            passes == 2
        },
    )
    .unwrap();
    assert_eq!(passes, 2);
    assert!(run_durable_regtest_watch_loop(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        1,
        Duration::ZERO,
        |_| true,
    )
    .is_err());
}

#[test]
fn restart_resolution_pass_skips_drafts_and_waits_for_both_funding_claims() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_resolutions(&mut journal, &limits, [&unavailable, &unavailable])
            .unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(outcomes.iter().any(|item| {
        item.trade_id == "draft" && matches!(item.status, RecoveryResolutionStatus::NotReady)
    }));
    assert!(outcomes.iter().any(|item| {
        item.trade_id == trade && matches!(item.status, RecoveryResolutionStatus::AwaitingFunding)
    }));
}

#[test]
fn restart_resolution_pass_pauses_ready_without_signed_terms() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, false, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_resolutions(&mut journal, &limits, [&unavailable, &unavailable])
            .unwrap();
    assert_eq!(outcomes.len(), 1);
    assert_eq!(outcomes[0].trade_id, trade);
    assert!(matches!(
        outcomes[0].status,
        RecoveryResolutionStatus::NeedsAgreement
    ));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(state["watch_reorg_pending"]["first"], true);
    assert_eq!(state["watch_reorg_pending"]["second"], true);
}

#[test]
fn durable_secret_pass_distinguishes_draft_and_unfunded_participant() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_secret_sources(&mut journal, &limits, [&unavailable, &unavailable], 1)
            .unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(outcomes.iter().any(|item| {
        item.trade_id == "draft" && matches!(item.status, RecoverySecretStatus::NotReady)
    }));
    assert!(outcomes.iter().any(|item| {
        item.trade_id == trade && matches!(item.status, RecoverySecretStatus::AwaitingFunding)
    }));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_ne!(state["watch_reorg_pending"]["second"], true);
    assert!(poll_durable_regtest_secret_sources(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        0,
    )
    .is_err());
    let mut initiator = Journal::memory().unwrap();
    let initiator_trade = install_ready(&mut initiator, &events, &limits, true, 6);
    let outcomes = poll_durable_regtest_secret_sources(
        &mut initiator,
        &limits,
        [&unavailable, &unavailable],
        1,
    )
    .unwrap();
    assert_eq!(outcomes.len(), 1);
    assert_eq!(outcomes[0].trade_id, initiator_trade);
    assert!(matches!(
        outcomes[0].status,
        RecoverySecretStatus::NotParticipant
    ));
}

#[test]
fn electrum_secret_pass_keeps_unfunded_trades_read_only() {
    use bitcoin::{blockdata::constants::genesis_block, Network};
    use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};

    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let profile = RegtestRuntimeProfile::parse(
        &serde_json::to_vec(&json!({
            "profile_version":"1","chain":"bitcoin","network":"regtest","runtime_enabled":true,
            "decimals":"8","max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":"11".repeat(32),
                "genesis_hash":genesis_block(Network::Regtest).block_hash()},
        }))
        .unwrap(),
    )
    .unwrap();
    let backend = ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &profile).unwrap();
    let before = journal.load(&trade).unwrap();
    let outcomes =
        poll_durable_regtest_secret_sources(&mut journal, &limits, [&backend, &backend], 1)
            .unwrap();
    assert!(matches!(
        outcomes[0].status,
        RecoverySecretStatus::AwaitingFunding
    ));
    assert_eq!(journal.load(&trade).unwrap(), before);
}

#[test]
fn durable_secret_pass_pauses_participant_without_signed_transcript() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    let trade = install_ready(&mut journal, &events, &limits, false, 7);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_secret_sources(&mut journal, &limits, [&unavailable, &unavailable], 1)
            .unwrap();
    assert_eq!(outcomes.len(), 1);
    assert!(matches!(
        outcomes[0].status,
        RecoverySecretStatus::NeedsAgreement
    ));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(state["watch_reorg_pending"]["first"], true);
    assert_eq!(state["watch_reorg_pending"]["second"], true);
    assert!(state.get("observed_secret").is_none());
}

#[test]
fn durable_observation_loop_scans_all_layers_without_dispatching_actions() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let ready_id = events[6]["event"]["event_id"].as_str().unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    let mut passes = 0;
    run_durable_regtest_observation_loop(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        1,
        Duration::from_millis(1),
        |cycle| {
            passes += 1;
            assert_eq!(cycle.watches.len(), 2);
            assert_eq!(cycle.fundings.len(), 2);
            assert_eq!(cycle.peer_fundings.len(), 2);
            assert_eq!(cycle.secrets.len(), 2);
            assert_eq!(cycle.resolutions.len(), 2);
            assert!(cycle.watches.iter().any(|item| {
                item.trade_id == trade
                    && matches!(
                        item.status,
                        RecoveryWatchStatus::Watch(Err(WatchError::Backend))
                    )
            }));
            assert!(cycle.secrets.iter().any(|item| {
                item.trade_id == trade
                    && matches!(item.status, RecoverySecretStatus::NotParticipant)
            }));
            assert!(cycle.fundings.iter().any(|item| {
                item.trade_id == trade
                    && matches!(item.status, RecoveryFundingStatus::AwaitingFunding)
            }));
            assert!(cycle.resolutions.iter().any(|item| {
                item.trade_id == trade
                    && matches!(item.status, RecoveryResolutionStatus::AwaitingFunding)
            }));
            passes == 2
        },
    )
    .unwrap();
    assert_eq!(passes, 2);
    assert!(journal.has_unacked_action(&trade, ready_id).unwrap());
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_eq!(state["watch_reorg_pending"]["first"], true);
    assert_eq!(state["watch_reorg_pending"]["second"], true);
    assert!(poll_durable_regtest_observations(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        0,
    )
    .is_err());
    assert!(run_durable_regtest_observation_loop(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        1,
        Duration::ZERO,
        |_| true,
    )
    .is_err());
    let outcomes =
        poll_durable_regtest_fundings(&mut journal, &limits, [&unavailable, &unavailable]).unwrap();
    assert!(outcomes.iter().any(|item| {
        item.trade_id == "draft" && matches!(item.status, RecoveryFundingStatus::NotReady)
    }));
}

#[test]
fn durable_cancel_pass_skips_drafts_and_unqueued_trades_without_network_calls() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_queued_cancels(&mut journal, &limits, [&unavailable, &unavailable])
            .unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(outcomes.iter().any(|item| {
        item.trade_id == "draft" && matches!(item.status, RecoveryCancelStatus::NotReady)
    }));
    assert!(outcomes.iter().any(|item| {
        item.trade_id == trade && matches!(item.status, RecoveryCancelStatus::NoQueuedCancel)
    }));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_ne!(state["watch_reorg_pending"]["first"], true);
}

#[test]
fn durable_cpfp_pass_skips_drafts_and_unqueued_trades_without_network_calls() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_cpfps(&mut journal, &limits, [&unavailable, &unavailable]).unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(outcomes.iter().any(
        |item| item.trade_id == "draft" && matches!(item.status, RecoveryCpfpStatus::NotReady)
    ));
    assert!(outcomes
        .iter()
        .any(|item| item.trade_id == trade
            && matches!(item.status, RecoveryCpfpStatus::NoCandidates)));
    assert_ne!(
        journal.load(&trade).unwrap().unwrap().1["watch_reorg_pending"]["first"],
        true
    );
}

#[test]
fn durable_refund_pass_skips_drafts_and_unqueued_trades_without_network_calls() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 6);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes =
        poll_durable_regtest_queued_refunds(&mut journal, &limits, [&unavailable, &unavailable])
            .unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(outcomes.iter().any(|item| {
        item.trade_id == "draft" && matches!(item.status, RecoveryRefundStatus::NotReady)
    }));
    assert!(outcomes.iter().any(|item| {
        item.trade_id == trade && matches!(item.status, RecoveryRefundStatus::NoQueuedRefund)
    }));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_ne!(state["watch_reorg_pending"]["first"], true);
}

#[test]
fn durable_first_redeem_pass_skips_drafts_and_unqueued_trades_without_network_calls() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let unavailable = unavailable_electrum("purity", 1);
    let outcomes = poll_durable_regtest_queued_first_redeems(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
    )
    .unwrap();
    assert_eq!(outcomes.len(), 2);
    assert!(outcomes.iter().any(|item| {
        item.trade_id == "draft" && matches!(item.status, RecoveryFirstRedeemStatus::NotReady)
    }));
    assert!(outcomes.iter().any(|item| {
        item.trade_id == trade && matches!(item.status, RecoveryFirstRedeemStatus::NoQueuedRedeem)
    }));
    let state = journal.load(&trade).unwrap().unwrap().1;
    assert_ne!(state["watch_reorg_pending"]["first"], true);
}

#[test]
fn durable_recovery_cycle_observes_before_queued_actions_and_retries() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let trade = install_ready(&mut journal, &events, &limits, true, 7);
    let unavailable = unavailable_electrum("purity", 1);
    let mut passes = 0;
    run_durable_regtest_recovery_loop(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        1,
        Duration::from_millis(1),
        |cycle| {
            passes += 1;
            assert_eq!(cycle.observations.watches.len(), 2);
            assert_eq!(cycle.observations.cpfps.len(), 2);
            assert_eq!(cycle.cancels.len(), 2);
            assert_eq!(cycle.refunds.len(), 2);
            assert_eq!(cycle.first_redeems.len(), 2);
            assert_eq!(cycle.safety_paused_trades, 1);
            assert!(cycle.cancels.iter().any(|item| {
                item.trade_id == trade
                    && matches!(item.status, RecoveryCancelStatus::NoQueuedCancel)
            }));
            assert!(cycle.refunds.iter().any(|item| {
                item.trade_id == trade
                    && matches!(item.status, RecoveryRefundStatus::NoQueuedRefund)
            }));
            assert!(cycle.first_redeems.iter().any(|item| {
                item.trade_id == trade
                    && matches!(item.status, RecoveryFirstRedeemStatus::NoQueuedRedeem)
            }));
            passes == 2
        },
    )
    .unwrap();
    assert_eq!(passes, 2);
    assert!(poll_durable_regtest_recovery_cycle(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        0,
    )
    .is_err());
    assert!(run_durable_regtest_recovery_loop(
        &mut journal,
        &limits,
        [&unavailable, &unavailable],
        1,
        Duration::ZERO,
        |_| true,
    )
    .is_err());
}

#[test]
fn recovery_cycle_counts_distinct_persistently_paused_or_isolated_trades() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let limits = limits(&events);
    let mut source = Journal::memory().unwrap();
    source
        .commit("backup", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let backup = source.export_recovery("backup", &[63u8; 32]).unwrap();
    let mut journal = Journal::memory().unwrap();
    journal.import_recovery(&backup, &[63u8; 32]).unwrap();
    journal
        .commit(
            "paused",
            0,
            &json!({"watch_reorg_pending":{"first":true,"second":true}}),
            &[],
        )
        .unwrap();
    journal
        .commit("plain", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    journal
        .commit(
            "settlement",
            0,
            &json!({
                "watch_reorg_pending":{"second":true},
                "settlement_observation_fault":{"second":true}
            }),
            &[],
        )
        .unwrap();
    let unavailable = unavailable_electrum("purity", 1);
    let cycle =
        poll_durable_regtest_recovery_cycle(&mut journal, &limits, [&unavailable, &unavailable], 1)
            .unwrap();
    assert_eq!(cycle.observations.watches.len(), 4);
    assert_eq!(cycle.safety_paused_trades, 3);
    assert_eq!(
        serde_json::to_value(&cycle.safety_pauses).unwrap(),
        json!([
            {"trade_id":"backup","reasons":["recovery_only"]},
            {"trade_id":"paused","reasons":["first_watch_risk","second_watch_risk"]},
            {"trade_id":"settlement","reasons":["second_watch_risk","second_settlement_fault"]}
        ])
    );
}
