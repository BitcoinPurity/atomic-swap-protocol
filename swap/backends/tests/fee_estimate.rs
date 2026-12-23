use purity_chain_backends::FeeEstimate;
use serde_json::json;

#[test]
fn core_fee_estimate_is_integer_sats_per_kvb() {
    let exact = FeeEstimate::from_core(6, &json!({"feerate":0.00001234,"blocks":6}))
        .unwrap()
        .unwrap();
    assert_eq!(exact.sat_per_kvb, 1234);
    assert_eq!(exact.blocks, 6);
    assert_eq!(
        FeeEstimate::from_core(6, &json!({"feerate":0.00000001,"blocks":2}))
            .unwrap()
            .unwrap()
            .sat_per_kvb,
        1
    );
    assert_eq!(
        FeeEstimate::from_core(6, &json!({"errors":["Insufficient data"],"blocks":0})).unwrap(),
        None
    );
}

#[test]
fn malformed_or_over_precise_fee_estimates_fail_closed() {
    for value in [
        json!({"feerate":"0.00001","blocks":6}),
        json!({"feerate":-0.00001,"blocks":6}),
        json!({"feerate":0,"blocks":6}),
        json!({"feerate":0.00001,"blocks":0}),
        json!({"feerate":0.00001,"blocks":1009}),
        json!({"feerate":0.000000001,"blocks":6}),
        json!({"feerate":21000001,"blocks":6}),
        json!({"errors":["error"],"feerate":0.00001,"blocks":6}),
        json!({"blocks":6}),
    ] {
        assert!(FeeEstimate::from_core(6, &value).is_err(), "{value}");
    }
}
