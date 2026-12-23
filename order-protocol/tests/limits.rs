use purity_order_protocol::{validate_take, MarketLimits};
use purity_wire::{verify, VerifiedEvent, VerifyTime};
use serde_json::Value;

fn events() -> Vec<VerifiedEvent> {
    let vectors: Value =
        serde_json::from_str(include_str!("../../test-vectors/events.json")).unwrap();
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

#[test]
fn take_amounts_must_fit_both_trusted_asset_profiles() {
    let e = events();
    let context = &e[0].value()["payload"]["context"];
    let base = context["base_asset_profile"].as_str().unwrap();
    let quote = context["quote_asset_profile"].as_str().unwrap();
    let limits = MarketLimits::new(base, 8, 100000000, quote, 8, 100000).unwrap();
    validate_take(&e[0], &e[1], &limits).unwrap();
    let base_too_small = MarketLimits::new(base, 8, 99999999, quote, 8, 100000).unwrap();
    assert!(validate_take(&e[0], &e[1], &base_too_small).is_err());
    let quote_too_small = MarketLimits::new(base, 8, 100000000, quote, 8, 99999).unwrap();
    assert!(validate_take(&e[0], &e[1], &quote_too_small).is_err());
    let wrong_asset = MarketLimits::new(&"f".repeat(64), 8, 100000000, quote, 8, 100000).unwrap();
    assert!(validate_take(&e[0], &e[1], &wrong_asset).is_err());
}
