use purity_order_protocol::{prepare_accept, validate_take, Inventory, MarketLimits};
use purity_wire::{digest, sign, verify, VerifiedEvent, VerifyTime};
use serde_json::Value;
fn events() -> Vec<VerifiedEvent> {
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
fn limits(order: &VerifiedEvent, decimals: u32) -> MarketLimits {
    let context = &order.value()["payload"]["context"];
    MarketLimits::new(
        context["base_asset_profile"].as_str().unwrap(),
        decimals,
        2100000000000000,
        context["quote_asset_profile"].as_str().unwrap(),
        8,
        2100000000000000,
    )
    .unwrap()
}
#[test]
fn exact_take_accept_and_reservation_are_idempotent() {
    let e = events();
    let mut inventory = Inventory::new(100000000, 10000000, 1000).unwrap();
    validate_take(&e[0], &e[1], &limits(&e[0], 8)).unwrap();
    prepare_accept(&e[0], &e[1], &e[2], &limits(&e[0], 8), &mut inventory).unwrap();
    assert_eq!(inventory.available(), 0);
    prepare_accept(&e[0], &e[1], &e[2], &limits(&e[0], 8), &mut inventory).unwrap();
    assert_eq!(inventory.available(), 0);
    assert!(validate_take(&e[0], &e[1], &limits(&e[0], 9)).is_err());
}

fn modified_accept(mut body: Value) -> VerifiedEvent {
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    body["payload"]["agreement_id"] =
        digest("Purity/Settlement/v1", &body["payload"]["settlement"])
            .unwrap()
            .into();
    let mut maker_key = [0u8; 32];
    maker_key[31] = 1;
    sign(
        body,
        &maker_key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120,
        },
    )
    .unwrap()
}

fn modified_take(mut body: Value) -> VerifiedEvent {
    body.as_object_mut().unwrap().remove("event_id");
    body.as_object_mut().unwrap().remove("signature");
    let mut taker_key = [0u8; 32];
    taker_key[31] = 2;
    sign(
        body,
        &taker_key,
        &[0; 32],
        VerifyTime {
            now: 1800000001,
            future_tolerance: 120,
        },
    )
    .unwrap()
}

#[test]
fn take_constraints_must_name_both_chains_and_valid_time_ranges() {
    let e = events();
    for change in [
        "duplicate_fee_chain",
        "duplicate_risk_chain",
        "bad_lock_range",
        "bad_deadline_order",
    ] {
        let mut body = e[1].value().clone();
        let constraints = &mut body["payload"]["constraints"];
        match change {
            "duplicate_fee_chain" => {
                constraints["fees"][1]["chain_profile"] =
                    constraints["fees"][0]["chain_profile"].clone()
            }
            "duplicate_risk_chain" => {
                constraints["risk"]["chains"][1]["chain_profile"] =
                    constraints["risk"]["chains"][0]["chain_profile"].clone()
            }
            "bad_lock_range" => constraints["max_lock_gap"] = "599".into(),
            "bad_deadline_order" => constraints["latest_second_funding_utc"] = "1800000399".into(),
            _ => unreachable!(),
        }
        assert!(
            validate_take(&e[0], &modified_take(body), &limits(&e[0], 8)).is_err(),
            "{change}"
        );
    }
}

#[test]
fn accept_cannot_replace_taker_payout_or_redeem_key() {
    let e = events();
    for field in ["payout_script", "redeem_pubkey"] {
        let mut body = e[2].value().clone();
        body["payload"]["settlement"]["first"][field] = if field == "payout_script" {
            "00140000000000000000000000000000000000000000"
        } else {
            "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"
        }
        .into();
        let accept = modified_accept(body);
        let mut inventory = Inventory::new(100000000, 10000000, 1000).unwrap();
        assert!(prepare_accept(&e[0], &e[1], &accept, &limits(&e[0], 8), &mut inventory).is_err());
        assert_eq!(inventory.available(), 100000000);
    }
}

#[test]
fn accept_cannot_change_chain_amount_or_taker_refund_destination() {
    let e = events();
    for (leg, field, value) in [
        ("first", "amount", "100001000"),
        (
            "second",
            "chain_profile",
            "b9468ac184e3a4b567d56d3aa6771400ee2c6bf23ca0d60a171797c8e217f405",
        ),
        (
            "second",
            "refund_script",
            "00140000000000000000000000000000000000000000",
        ),
    ] {
        let mut body = e[2].value().clone();
        body["payload"]["settlement"][leg][field] = value.into();
        let accept = modified_accept(body);
        let mut inventory = Inventory::new(100000000, 10000000, 1000).unwrap();
        assert!(prepare_accept(&e[0], &e[1], &accept, &limits(&e[0], 8), &mut inventory).is_err());
        assert_eq!(inventory.available(), 100000000);
    }
}
