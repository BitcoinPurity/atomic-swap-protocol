#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use purity_order_protocol::MarketLimits;
use purity_swap_runtime::{accept_order, dispatch_pending_accepts, Journal};
use purity_wire::{digest, sign, tagged, verify, VerifiedEvent, VerifyTime};
use serde_json::Value;

fn events() -> Vec<VerifiedEvent> {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    vectors
        .as_array()
        .unwrap()
        .iter()
        .map(|v| {
            verify(
                &serde_json::to_vec(&v["event"]).unwrap(),
                VerifyTime {
                    now: 1800000001,
                    future_tolerance: 120,
                },
            )
            .unwrap()
        })
        .collect()
}
fn limits(order: &VerifiedEvent) -> MarketLimits {
    let context = &order.value()["payload"]["context"];
    MarketLimits::new(
        context["base_asset_profile"].as_str().unwrap(),
        8,
        2100000000000000,
        context["quote_asset_profile"].as_str().unwrap(),
        8,
        2100000000000000,
    )
    .unwrap()
}

fn resign(mut body: Value, scalar: u8) -> VerifiedEvent {
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    let mut key = [0u8; 32];
    key[31] = scalar;
    sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120,
        },
    )
    .unwrap()
}

fn alternate_accept(e: &[VerifiedEvent], new_take: &VerifiedEvent) -> VerifiedEvent {
    let mut body = e[2].value().clone();
    body["nonce"] = "00000000000000000000000000000000000000000000000000000000000004ff".into();
    body["payload"]["order_id"] = e[0].id().into();
    body["payload"]["settlement"]["order_id"] = e[0].id().into();
    body["payload"]["take_id"] = new_take.id().into();
    body["payload"]["settlement"]["take_id"] = new_take.id().into();
    let mut trade_input = hex::decode(e[0].id()).unwrap();
    trade_input.extend(hex::decode(new_take.id()).unwrap());
    trade_input.extend(hex::decode(body["nonce"].as_str().unwrap()).unwrap());
    let trade_id = hex::encode(tagged("Purity/Trade/v1", &trade_input));
    body["payload"]["trade_id"] = trade_id.clone().into();
    body["payload"]["settlement"]["trade_id"] = trade_id.into();
    body["payload"]["agreement_id"] =
        digest("Purity/Settlement/v1", &body["payload"]["settlement"])
            .unwrap()
            .into();
    resign(body, 1)
}

#[test]
fn generic_commit_cannot_release_maker_inventory_or_rewrite_acceptance() {
    let e = events();
    let mut journal = Journal::memory().unwrap();
    accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let before = journal.load(e[0].id()).unwrap().unwrap();
    let trade = e[2].value()["payload"]["trade_id"].as_str().unwrap();
    let mut resolved = before.1.clone();
    let mut inventory = purity_order_protocol::Inventory::restore(
        &resolved["inventory"],
        100_000_000,
        10_000_000,
        1000,
    )
    .unwrap();
    inventory
        .resolve(trade, purity_order_protocol::Resolution::Settled)
        .unwrap();
    resolved["inventory"] = serde_json::to_value(inventory).unwrap();
    assert!(journal.commit(e[0].id(), before.0, &resolved, &[]).is_err());
    let mut fresh = Journal::memory().unwrap();
    assert!(fresh.commit(e[0].id(), 0, &resolved, &[]).is_err());
    let mut missing_take = before.1.clone();
    missing_take["takes"]
        .as_object_mut()
        .unwrap()
        .remove(e[1].id());
    assert!(journal
        .commit(e[0].id(), before.0, &missing_take, &[])
        .is_err());
    let mut changed = before.1.clone();
    changed["accepted"][e[1].id()]["payload"]["fill_amount"] = "1".into();
    assert!(journal.commit(e[0].id(), before.0, &changed, &[]).is_err());
    assert_eq!(journal.load(e[0].id()).unwrap().unwrap(), before);
}

#[test]
fn generic_commit_cannot_append_an_already_resolved_maker_trade() {
    let e = events();
    let mut journal = Journal::memory().unwrap();
    accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let before = journal.load(e[0].id()).unwrap().unwrap();
    let mut take_body = e[1].value().clone();
    take_body["nonce"] = "04".repeat(32).into();
    let take = resign(take_body, 2);
    let accept = alternate_accept(&e, &take);
    let trade = accept.value()["payload"]["trade_id"].as_str().unwrap();
    let mut appended = before.1.clone();
    appended["takes"][take.id()] = take.value().clone();
    appended["accepted"][take.id()] = accept.value().clone();
    appended["inventory"]["trades"][trade] = serde_json::json!({
        "take":take.id(), "amount":100_000_000, "resolution":"RefundConfirmed"
    });
    assert!(journal.commit(e[0].id(), before.0, &appended, &[]).is_err());
    assert_eq!(journal.load(e[0].id()).unwrap().unwrap(), before);
}

#[test]
fn closed_order_cannot_reissue_or_deliver_a_pending_accept() {
    let e = events();
    let mut journal = Journal::memory().unwrap();
    accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let (revision, mut state) = journal.load(e[0].id()).unwrap().unwrap();
    state["inventory"]["closed"] = true.into();
    journal.commit(e[0].id(), revision, &state, &[]).unwrap();
    assert!(accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000002
    )
    .is_err());
    let mut delivered = false;
    assert!(dispatch_pending_accepts(
        &mut journal,
        &e[0],
        || 1800000002,
        |_, _| {
            delivered = true;
            Ok(())
        }
    )
    .is_err());
    assert!(!delivered);
    assert!(journal
        .with_pending_action(e[0].id(), e[2].id(), |_| panic!("closed callback"))
        .unwrap()
        .is_none());
    let (revision, state) = journal.load(e[0].id()).unwrap().unwrap();
    let mut reopened = state.clone();
    reopened["inventory"]["closed"] = false.into();
    assert!(journal.commit(e[0].id(), revision, &reopened, &[]).is_err());
    assert_eq!(journal.load(e[0].id()).unwrap(), Some((revision, state)));
}

#[test]
fn maker_inventory_cycle_validates_authorization_before_any_effect() {
    use purity_swap::{ApprovedAssetLimits, SettlementChainRisk, SettlementPolicy};
    use purity_swap_runtime::{
        poll_durable_regtest_maker_inventories, Error, LocalMakerInventoryPolicy, StageFundingError,
    };
    use std::collections::BTreeMap;
    let e = events();
    let context = &e[0].value()["payload"]["context"];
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
    let backend = unavailable_electrum("purity", 1);
    let chain = SettlementChainRisk {
        min_confirmations: 1,
        min_chainwork_delta: 0,
        max_recent_reorg_depth: 0,
        max_age: 30,
    };
    let policy = LocalMakerInventoryPolicy {
        settlement: SettlementPolicy {
            first: chain.clone(),
            second: chain,
            max_clock_uncertainty: 0,
        },
        clock_uncertainty_seconds: 0,
        recent_reorg_depth: [0, 0],
    };
    let mut journal = Journal::memory().unwrap();
    let trade = "11".repeat(32);
    journal
        .commit(&trade, 0, &serde_json::json!({"sentinel":true}), &[])
        .unwrap();
    let before = journal.load(&trade).unwrap();
    assert!(poll_durable_regtest_maker_inventories(
        &mut journal,
        &assets,
        [&backend, &backend],
        &BTreeMap::new(),
        |_, _| panic!("no authorization")
    )
    .unwrap()
    .is_empty());
    let result = poll_durable_regtest_maker_inventories(
        &mut journal,
        &assets,
        [&backend, &backend],
        &BTreeMap::from([(trade.clone(), policy.clone())]),
        |_, _| panic!("unsigned trade must not reach approval"),
    )
    .unwrap();
    assert_eq!(result.len(), 1);
    assert!(matches!(result[0].result, Err(StageFundingError::State)));
    for invalid in [
        LocalMakerInventoryPolicy {
            clock_uncertainty_seconds: 1,
            ..policy.clone()
        },
        LocalMakerInventoryPolicy {
            settlement: SettlementPolicy {
                first: SettlementChainRisk {
                    max_age: 0,
                    ..policy.settlement.first.clone()
                },
                ..policy.settlement.clone()
            },
            ..policy.clone()
        },
    ] {
        assert!(matches!(
            poll_durable_regtest_maker_inventories(
                &mut journal,
                &assets,
                [&backend, &backend],
                &BTreeMap::from([(trade.clone(), invalid)]),
                |_, _| panic!("invalid policy must not approve")
            ),
            Err(Error::Conflict)
        ));
        assert_eq!(journal.load(&trade).unwrap(), before);
    }
}

#[test]
fn maker_settlement_release_rejects_missing_trade_before_network_or_approval() {
    use purity_swap::{ApprovedAssetLimits, SettlementChainRisk, SettlementPolicy};
    use purity_swap_runtime::{
        resolve_regtest_maker_inventory, RegtestMakerSettlementRequest,
        RegtestSettlementReviewRequest, StageFundingError,
    };
    let e = events();
    let context = &e[0].value()["payload"]["context"];
    let approved_assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement =
        purity_swap::validate_signed_agreement(&e[0], &e[1], &e[2], &approved_assets).unwrap();
    let backend = unavailable_electrum("purity", 1);
    let chain = SettlementChainRisk {
        min_confirmations: 1,
        min_chainwork_delta: 0,
        max_recent_reorg_depth: 0,
        max_age: 30,
    };
    let policy = SettlementPolicy {
        first: chain.clone(),
        second: chain,
        max_clock_uncertainty: 0,
    };
    let market = limits(&e[0]);
    let request = RegtestMakerSettlementRequest {
        order: &e[0],
        limits: &market,
        settlement: RegtestSettlementReviewRequest {
            agreement: &agreement,
            first_outpoint: bitcoin::OutPoint::null(),
            second_outpoint: bitcoin::OutPoint::null(),
            first_backend: &backend,
            second_backend: &backend,
            policy: &policy,
            recent_reorg_depth: [0, 0],
            clock_uncertainty_seconds: 0,
        },
    };
    let dir = tempfile::tempdir().unwrap();
    let mut journal = Journal::create_guarded(
        &dir.path().join("maker.sqlite"),
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&dir.path().join("checkpoint.sqlite"))
            .unwrap(),
    )
    .unwrap();
    accept_order(&mut journal, &e[0], &e[1], &e[2], &market, 1800000001).unwrap();
    let before = journal.load(e[0].id()).unwrap();
    assert!(matches!(
        resolve_regtest_maker_inventory(&request, &mut journal, |_| {
            panic!("missing trade must not request approval")
        }),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(journal.load(e[0].id()).unwrap(), before);
}

#[test]
fn accept_is_atomically_persisted_and_same_take_survives_restart() {
    let e = events();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("maker.db");
    let key = [7u8; 32];
    {
        let mut journal = Journal::open(&path, &key).unwrap();
        let accepted = accept_order(
            &mut journal,
            &e[0],
            &e[1],
            &e[2],
            &limits(&e[0]),
            1800000001,
        )
        .unwrap();
        assert_eq!(accepted, e[2].value().clone());
        let state = journal.load(e[0].id()).unwrap().unwrap().1;
        assert_eq!(state["inventory"]["reserved"], 100000000);
        let pending = journal.pending(e[0].id()).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].payload["event"], accepted);
    }
    let mut journal = Journal::open(&path, &key).unwrap();
    let alternate = alternate_accept(&e, &e[1]);
    assert_eq!(
        accept_order(
            &mut journal,
            &e[0],
            &e[1],
            &alternate,
            &limits(&e[0]),
            1800000002
        )
        .unwrap(),
        e[2].value().clone()
    );
    assert_eq!(journal.load(e[0].id()).unwrap().unwrap().0, 1);
    assert_eq!(journal.pending(e[0].id()).unwrap().len(), 1);
    assert!(accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000250
    )
    .is_err());
    assert!(accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000300
    )
    .is_err());
}

#[test]
fn competing_takes_cannot_reserve_the_same_inventory() {
    let e = events();
    let mut second_take_body = e[1].value().clone();
    second_take_body["nonce"] =
        "00000000000000000000000000000000000000000000000000000000000004fe".into();
    let second_take = resign(second_take_body, 2);
    let second_accept = alternate_accept(&e, &second_take);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("race.db");
    let mut first = Journal::open(&path, &[7; 32]).unwrap();
    let mut second = Journal::open(&path, &[7; 32]).unwrap();
    assert!(accept_order(&mut first, &e[0], &e[1], &e[2], &limits(&e[0]), 1800000001).is_err());
    accept_order(&mut second, &e[0], &e[1], &e[2], &limits(&e[0]), 1800000001).unwrap();
    assert!(accept_order(
        &mut second,
        &e[0],
        &second_take,
        &second_accept,
        &limits(&e[0]),
        1800000001
    )
    .is_err());
    assert_eq!(first.load(e[0].id()).unwrap().unwrap().0, 1);
    assert_eq!(second.pending(e[0].id()).unwrap().len(), 1);
}

#[test]
fn pending_accept_is_rechecked_at_send_and_failure_remains_retryable() {
    let e = events();
    let mut journal = Journal::memory().unwrap();
    accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let mut sent = 0;
    assert!(dispatch_pending_accepts(
        &mut journal,
        &e[0],
        || 1800000250,
        |_, _| {
            sent += 1;
            Ok(())
        }
    )
    .is_err());
    assert_eq!(sent, 0);
    assert_eq!(journal.pending(e[0].id()).unwrap().len(), 1);
    assert!(dispatch_pending_accepts(&mut journal, &e[0], || 1800000002, |_, _| Err(())).is_err());
    assert_eq!(journal.pending(e[0].id()).unwrap().len(), 1);
    assert_eq!(
        dispatch_pending_accepts(
            &mut journal,
            &e[0],
            || 1800000002,
            |event, deadline| {
                assert_eq!(event, e[2].value());
                assert_eq!(deadline, 1800000250);
                sent += 1;
                Ok(())
            }
        )
        .unwrap(),
        1
    );
    assert_eq!(sent, 1);
    assert!(journal.pending(e[0].id()).unwrap().is_empty());
}

#[test]
fn accept_is_not_dispatched_after_original_take_expires() {
    let e = events();
    let mut take_body = e[1].value().clone();
    take_body["expires_at"] = "1800000010".into();
    let short_take = resign(take_body, 2);
    let accept = alternate_accept(&e, &short_take);
    let mut journal = Journal::memory().unwrap();
    accept_order(
        &mut journal,
        &e[0],
        &short_take,
        &accept,
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let mut published = false;
    assert!(dispatch_pending_accepts(
        &mut journal,
        &e[0],
        || 1800000010,
        |_, _| {
            published = true;
            Ok(())
        }
    )
    .is_err());
    assert!(!published);
    assert_eq!(journal.pending(e[0].id()).unwrap().len(), 1);
}

#[test]
fn selected_accept_dispatch_does_not_deliver_other_pending_takers() {
    let mut e = events();
    let mut order = e[0].value().clone();
    order["payload"]["amount"] = "200000000".into();
    e[0] = resign(order, 1);
    let mut take = e[1].value().clone();
    take["payload"]["order_id"] = e[0].id().into();
    e[1] = resign(take, 2);
    e[2] = alternate_accept(&e, &e[1]);
    let mut journal = Journal::memory().unwrap();
    accept_order(
        &mut journal,
        &e[0],
        &e[1],
        &e[2],
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let mut take_body = e[1].value().clone();
    take_body["nonce"] = "aa".repeat(32).into();
    let other_take = resign(take_body, 2);
    let other_accept = alternate_accept(&e, &other_take);
    accept_order(
        &mut journal,
        &e[0],
        &other_take,
        &other_accept,
        &limits(&e[0]),
        1800000001,
    )
    .unwrap();
    let mut delivered = Vec::new();
    assert_eq!(
        purity_swap_runtime::dispatch_pending_accept(
            &mut journal,
            &e[0],
            other_take.id(),
            || 1800000002,
            |event, _| {
                delivered.push(event["event_id"].clone());
                Ok(())
            }
        )
        .unwrap(),
        1
    );
    assert_eq!(delivered, vec![Value::String(other_accept.id().into())]);
    assert!(journal.has_unacked_action(e[0].id(), e[2].id()).unwrap());
    assert!(!journal
        .has_unacked_action(e[0].id(), other_accept.id())
        .unwrap());
}
