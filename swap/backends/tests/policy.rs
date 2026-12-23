use purity_chain_backends::{
    check_chain, rbf_policy, CoreCapabilities, ElectrumBackend, HistoryMode, RbfPolicy,
    RegtestRuntimeProfile, TipObservation,
};
use serde_json::json;
#[test]
fn network_and_anchor_fail_closed() {
    assert!(check_chain(&json!({"chain":"main"}), "aa", "aa").is_err());
    assert!(check_chain(&json!({"chain":"regtest"}), "aa", "bb").is_err());
    assert!(check_chain(&json!({"chain":"regtest"}), "aa", "aa").is_ok());
}
#[test]
fn false_fullrbf_is_not_optin_proof() {
    assert_eq!(rbf_policy(&json!({"fullrbf":false})), RbfPolicy::Unknown);
    assert_eq!(rbf_policy(&json!({"fullrbf":true})), RbfPolicy::Always);
}
#[test]
fn remote_plaintext_and_url_credentials_are_rejected() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/browser-chain.json")).unwrap();
    let profile =
        RegtestRuntimeProfile::parse(&serde_json::to_vec(&fixture["profile"]).unwrap()).unwrap();
    for endpoint in [
        "tcp://example.com:50001",
        "tcp://user:pass@127.0.0.1:50001",
        "ssl://user:pass@example.com:50002",
        "http://127.0.0.1:18443",
    ] {
        assert!(ElectrumBackend::from_runtime_profile(endpoint, &profile).is_err());
    }
}

#[test]
fn typed_tip_requires_consistent_core_info_and_header() {
    let hash = "11".repeat(32);
    let work = "00".repeat(31) + "01";
    let info = json!({
        "chain":"regtest", "blocks":42, "bestblockhash":hash,
        "mediantime":1000, "chainwork":work
    });
    let header = json!({
        "hash":hash, "height":42, "mediantime":1000,
        "time":1010, "chainwork":work
    });
    let tip = TipObservation::from_core("btc-regtest", &info, &header, 1020).unwrap();
    assert_eq!(tip.profile, "btc-regtest");
    assert_eq!(tip.height, 42);
    assert_eq!(tip.mtp, 1000);
    assert_eq!(tip.block_time, 1010);
    assert_eq!(tip.observed_at_utc, 1020);
    assert_eq!(tip.chainwork, work);
    assert!(tip.is_fresh(1040, 20));
    assert!(!tip.is_fresh(1041, 20));
    assert!(!tip.is_fresh(1019, 20));
    for changed in [
        json!({"hash":"22".repeat(32), "height":42, "mediantime":1000, "time":1010, "chainwork":work}),
        json!({"hash":hash, "height":41, "mediantime":1000, "time":1010, "chainwork":work}),
        json!({"hash":hash, "height":42, "mediantime":999, "time":1010, "chainwork":work}),
        json!({"hash":hash, "height":42, "mediantime":1000, "time":1010, "chainwork":"zz".repeat(32)}),
    ] {
        assert!(TipObservation::from_core("btc-regtest", &info, &changed, 1020).is_err());
    }
    let future_header =
        json!({"hash":hash, "height":42, "mediantime":1000, "time":9000, "chainwork":work});
    assert!(TipObservation::from_core("btc-regtest", &info, &future_header, 1020).is_err());
    assert!(TipObservation::from_core("", &info, &header, 1020).is_err());
    assert!(TipObservation::from_core("btc-regtest", &json!({"chain":"main", "blocks":42, "bestblockhash":hash, "mediantime":1000, "chainwork":work}), &header, 1020).is_err());
}

#[test]
fn capability_probe_does_not_infer_history_or_rbf_from_weak_flags() {
    let info = json!({"chain":"regtest","blocks":42,"pruned":false,
        "bestblockhash":"11".repeat(32),"chainwork":"00".repeat(31)+"01"});
    let mempool = json!({"fullrbf":false});
    let snapshot = json!({"txids":[],"mempool_sequence":7});
    let indexes = json!({"txindex":{"synced":true,"best_block_height":42}});
    let full = CoreCapabilities::from_core(&info, &mempool, Some(&indexes), Some(&snapshot), 1020)
        .unwrap();
    assert_eq!(full.tip_hash.to_string(), "11".repeat(32));
    assert_eq!(full.tip_height, 42);
    assert_eq!(full.observed_at_utc, 1020);
    assert_eq!(full.history, HistoryMode::TxIndex);
    assert_eq!(full.rbf, RbfPolicy::Unknown);
    assert!(full.mempool_query);
    assert!(full.confirmed_script_scan);
    let lagging = json!({"txindex":{"synced":true,"best_block_height":41}});
    assert_eq!(
        CoreCapabilities::from_core(&info, &mempool, Some(&lagging), Some(&snapshot), 1020)
            .unwrap()
            .history,
        HistoryMode::BlockHint
    );
    let pruned = json!({"chain":"regtest","blocks":42,"pruned":true,
        "bestblockhash":"11".repeat(32),"chainwork":"00".repeat(31)+"01"});
    assert_eq!(
        CoreCapabilities::from_core(&pruned, &mempool, Some(&lagging), Some(&snapshot), 1020)
            .unwrap()
            .history,
        HistoryMode::Unknown
    );
    assert!(
        !CoreCapabilities::from_core(&pruned, &mempool, Some(&lagging), Some(&snapshot), 1020)
            .unwrap()
            .confirmed_script_scan
    );
    assert_eq!(
        CoreCapabilities::from_core(&info, &json!({"fullrbf":true}), None, Some(&snapshot), 1020)
            .unwrap()
            .rbf,
        RbfPolicy::Always
    );
    assert!(
        !CoreCapabilities::from_core(&info, &mempool, None, None, 1020)
            .unwrap()
            .mempool_query
    );
    assert!(
        CoreCapabilities::from_core(&info, &mempool, None, Some(&json!({"txids":[]})), 1020)
            .is_err()
    );
    assert!(CoreCapabilities::from_core(&info, &json!({}), None, Some(&snapshot), 1020).is_err());
    let mut no_tip = info;
    no_tip.as_object_mut().unwrap().remove("bestblockhash");
    assert!(CoreCapabilities::from_core(&no_tip, &mempool, None, Some(&snapshot), 1020).is_err());
}
