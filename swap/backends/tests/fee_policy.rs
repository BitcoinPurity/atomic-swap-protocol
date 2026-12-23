use purity_chain_backends::FeePolicy;
use serde_json::json;

#[test]
fn fee_policy_extracts_integer_rates_and_preserves_unavailable_estimate() {
    let p = FeePolicy::from_core(
        6,
        &json!({"mempoolminfee":0.00001234,"minrelaytxfee":0.000001}),
        &json!({"feerate":0.00002001,"blocks":4}),
    )
    .unwrap();
    assert_eq!(p.mempool_sat_per_kvb, 1234);
    assert_eq!(p.relay_sat_per_kvb, 100);
    assert_eq!(p.estimate.unwrap().sat_per_kvb, 2001);
    let p = FeePolicy::from_core(
        6,
        &json!({"mempoolminfee":0,"minrelaytxfee":0}),
        &json!({"errors":["Insufficient data"],"blocks":0}),
    )
    .unwrap();
    assert_eq!(p.mempool_sat_per_kvb, 0);
    assert_eq!(p.relay_sat_per_kvb, 0);
    assert!(p.estimate.is_none());
}

#[test]
fn fee_policy_rejects_missing_non_numeric_negative_over_precise_or_overflowing_floors() {
    let estimate = json!({"errors":["Insufficient data"],"blocks":0});
    for field in ["mempoolminfee", "minrelaytxfee"] {
        for v in [
            json!(null),
            json!("0.00001"),
            json!(-0.00001),
            json!(0.000000001),
            json!(21000001),
        ] {
            let mut pool = json!({"mempoolminfee":0.00001,"minrelaytxfee":0.00001});
            pool[field] = v;
            assert!(FeePolicy::from_core(6, &pool, &estimate).is_err());
        }
    }
    assert!(FeePolicy::from_core(6, &json!({}), &estimate).is_err());
    assert!(
        FeePolicy::from_core(0, &json!({"mempoolminfee":0,"minrelaytxfee":0}), &estimate).is_err()
    );
}
