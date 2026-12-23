use purity_order_protocol::{MarketLimits, OrderView, ViewChange};
use purity_wire::{sign, verify, VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
fn fixtures() -> Vec<VerifiedEvent> {
    let v: Value = serde_json::from_str(include_str!("../../test-vectors/events.json")).unwrap();
    v.as_array()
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
fn limits(order: &VerifiedEvent, base_max: u64) -> MarketLimits {
    let context = &order.value()["payload"]["context"];
    MarketLimits::new(
        context["base_asset_profile"].as_str().unwrap(),
        8,
        base_max,
        context["quote_asset_profile"].as_str().unwrap(),
        8,
        2100000000000000,
    )
    .unwrap()
}
fn update(order: &VerifiedEvent, rev: u64, prev: &str, cancel: bool) -> VerifiedEvent {
    let mut body = order.value().clone();
    let o = body.as_object_mut().unwrap();
    o.remove("event_id");
    o.remove("signature");
    body["message_type"] = if cancel { "CANCEL" } else { "ORDER_UPDATE" }.into();
    body["payload"] = if cancel {
        json!({"order_id":order.id(),"revision":rev.to_string(),"previous_update_id":prev,"reason_code":"USER"})
    } else {
        json!({"order_id":order.id(),"revision":rev.to_string(),"previous_update_id":prev,"remaining_amount":"100000000","reserved_amount":"0","status":"OPEN"})
    };
    let mut key = [0; 32];
    key[31] = 1;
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
#[test]
fn missing_cancel_suppresses_orders_and_conflicts_do_not_choose_a_winner() {
    let f = fixtures();
    let order = &f[0];
    let mut v = OrderView::new(order.clone(), &limits(order, 2100000000000000)).unwrap();
    assert!(v.can_take(1800000001));
    let a = update(order, 1, order.id(), false);
    let b = update(order, 2, a.id(), true);
    assert_eq!(v.apply(&b).unwrap(), ViewChange::MissingPredecessor);
    assert!(!v.can_take(1800000001));
    assert_eq!(v.apply(&a).unwrap(), ViewChange::Applied);
    assert_eq!(v.apply(&b).unwrap(), ViewChange::Applied);
    assert_eq!(v.apply(&b).unwrap(), ViewChange::Duplicate);
    assert!(!v.can_take(1800000001));
    let equiv = update(order, 1, order.id(), true);
    assert_eq!(v.apply(&equiv).unwrap(), ViewChange::Equivocation);
    assert!(!v.can_take(1800000001));
}

fn resign(mut event: Value) -> VerifiedEvent {
    event.as_object_mut().unwrap().remove("event_id");
    event.as_object_mut().unwrap().remove("signature");
    let mut key = [0; 32];
    key[31] = 1;
    sign(
        event,
        &key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120,
        },
    )
    .unwrap()
}

#[test]
fn current_and_legacy_market_bind_their_own_asset_profiles() {
    let current = fixtures().remove(0);
    let current_limits = limits(&current, 2100000000000000);
    assert!(OrderView::new(current.clone(), &current_limits).is_ok());

    let mut legacy = current.value().clone();
    let context = &mut legacy["payload"]["context"];
    context["market"] = "PUR/BTC".into();
    let legacy_id = purity_wire::digest(
        "Purity/AssetProfile/v1",
        &json!({"asset_version":"1","ticker":"PUR","chain_profile":context["base_chain_profile"],"decimals":"8"}),
    ).unwrap();
    context["base_asset_profile"] = legacy_id.into();
    legacy["network_context"] = purity_wire::digest("Purity/NetworkContext/v1", context)
        .unwrap()
        .into();
    let legacy = resign(legacy);
    let legacy_limits = limits(&legacy, 2100000000000000);
    assert!(OrderView::new(legacy.clone(), &legacy_limits).is_ok());
    assert!(OrderView::new(legacy, &current_limits).is_err());

    let mut mixed = current.value().clone();
    mixed["payload"]["context"]["market"] = "PUR/BTC".into();
    mixed["network_context"] =
        purity_wire::digest("Purity/NetworkContext/v1", &mixed["payload"]["context"])
            .unwrap()
            .into();
    assert!(OrderView::new(resign(mixed), &current_limits).is_err());
}

#[test]
fn invalid_control_does_not_poison_revision_history() {
    let order = fixtures().remove(0);
    let valid = update(&order, 1, order.id(), false);
    let mut invalid = valid.value().clone();
    invalid["payload"]["reserved_amount"] = "100000001".into();
    let invalid = resign(invalid);
    let market = limits(&order, 2100000000000000);
    let mut view = OrderView::new(order, &market).unwrap();
    assert!(view.apply(&invalid).is_err());
    assert_eq!(view.apply(&valid).unwrap(), ViewChange::Applied);
    assert!(view.can_take(1800000001));
}

#[test]
fn pending_cancelled_update_suppresses_fills_like_cancel() {
    let order = fixtures().remove(0);
    let first = update(&order, 1, order.id(), false);
    let mut second = update(&order, 2, first.id(), false).value().clone();
    second["payload"]["status"] = "CANCELLED".into();
    let market = limits(&order, 2100000000000000);
    let mut view = OrderView::new(order, &market).unwrap();
    assert_eq!(
        view.apply(&resign(second)).unwrap(),
        ViewChange::MissingPredecessor
    );
    assert!(!view.can_take(1800000001));
}

#[test]
fn pending_filled_update_suppresses_new_takes_until_history_is_complete() {
    let order = fixtures().remove(0);
    let first = update(&order, 1, order.id(), false);
    let mut second = update(&order, 2, first.id(), false).value().clone();
    second["payload"]["status"] = "FILLED".into();
    second["payload"]["remaining_amount"] = "0".into();
    let market = limits(&order, 2100000000000000);
    let mut view = OrderView::new(order, &market).unwrap();
    assert_eq!(
        view.apply(&resign(second)).unwrap(),
        ViewChange::MissingPredecessor
    );
    assert!(!view.can_take(1800000001));
}

#[test]
fn missing_nonterminal_update_pauses_and_resumes_after_history_replay() {
    let order = fixtures().remove(0);
    let first = update(&order, 1, order.id(), false);
    let second = update(&order, 2, first.id(), false);
    let market = limits(&order, 2100000000000000);
    let mut view = OrderView::new(order, &market).unwrap();
    assert_eq!(view.apply(&second).unwrap(), ViewChange::MissingPredecessor);
    assert!(!view.can_take(1800000001));
    assert_eq!(view.apply(&first).unwrap(), ViewChange::Applied);
    assert!(!view.can_take(1800000001));
    assert_eq!(view.apply(&second).unwrap(), ViewChange::Applied);
    assert!(view.can_take(1800000001));
}

#[test]
fn view_rejects_order_beyond_trusted_asset_limit() {
    let order = fixtures().remove(0);
    assert!(OrderView::new(order.clone(), &limits(&order, 99999999)).is_err());
}
