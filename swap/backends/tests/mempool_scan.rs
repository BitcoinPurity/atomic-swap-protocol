use purity_chain_backends::MempoolSnapshot;
use serde_json::json;

#[test]
fn mempool_snapshot_requires_unique_txids_and_sequence() {
    let txid = "11".repeat(32);
    let parsed = MempoolSnapshot::from_core(&json!({
        "txids":[txid],"mempool_sequence":1
    }))
    .unwrap();
    assert_eq!(parsed.txids.len(), 1);
    assert_eq!(parsed.sequence, 1);
    for bad in [
        json!({"txids":[txid,txid],"mempool_sequence":1}),
        json!({"txids":["00"],"mempool_sequence":1}),
        json!({"txids":[],"mempool_sequence":0}),
        json!({"txids":[],"mempool_sequence":"1"}),
        json!({"txids":"none","mempool_sequence":1}),
    ] {
        assert!(MempoolSnapshot::from_core(&bad).is_err(), "{bad}");
    }
}
