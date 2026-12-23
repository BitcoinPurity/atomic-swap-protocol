use bitcoin::{consensus::deserialize, Transaction};
use purity_chain_backends::MempoolAcceptance;
use serde_json::json;

#[test]
fn preflight_result_binds_exact_txid_wtxid_vsize_and_fee() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let raw = vectors["transactions"][0]["raw_hex"].as_str().unwrap();
    let tx: Transaction = deserialize(&hex::decode(raw).unwrap()).unwrap();
    let allowed = json!([{
        "txid":tx.compute_txid().to_string(),
        "wtxid":tx.compute_wtxid().to_string(),
        "allowed":true,
        "vsize":tx.vsize(),
        "fees":{"base":0.00001000,"effective-feerate":0.0001,"effective-includes":[]}
    }]);
    assert_eq!(
        MempoolAcceptance::from_core(&tx, 1000, &allowed).unwrap(),
        MempoolAcceptance::Allowed
    );
    let mut wrong = allowed.clone();
    wrong[0]["txid"] = "00".repeat(32).into();
    assert!(MempoolAcceptance::from_core(&tx, 1000, &wrong).is_err());
    wrong = allowed.clone();
    wrong[0]["wtxid"] = "00".repeat(32).into();
    assert!(MempoolAcceptance::from_core(&tx, 1000, &wrong).is_err());
    wrong = allowed.clone();
    wrong[0]["vsize"] = (tx.vsize() + 1).into();
    assert!(MempoolAcceptance::from_core(&tx, 1000, &wrong).is_err());
    wrong = allowed.clone();
    wrong[0]["fees"]["base"] = 0.00000999.into();
    assert!(MempoolAcceptance::from_core(&tx, 1000, &wrong).is_err());
    let rejected = json!([{
        "txid":tx.compute_txid().to_string(),
        "wtxid":tx.compute_wtxid().to_string(),
        "allowed":false,"reject-reason":"insufficient fee"
    }]);
    assert_eq!(
        MempoolAcceptance::from_core(&tx, 1000, &rejected).unwrap(),
        MempoolAcceptance::Rejected
    );
}
