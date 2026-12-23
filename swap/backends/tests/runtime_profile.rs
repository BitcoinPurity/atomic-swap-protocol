use bitcoin::{blockdata::constants::genesis_block, Network};
use purity_chain_backends::{
    ElectrumBackend, Error, LookupFailure, RegtestRuntimeProfile, RegtestScriptSource,
};
use serde_json::{json, Value};
use std::net::TcpListener;

fn profile(chain: &str) -> Value {
    json!({
        "profile_version":"1",
        "chain":chain,
        "network":"regtest",
        "runtime_enabled":true,
        "identity":{
            "genesis_hash":genesis_block(Network::Regtest).block_hash().to_string(),
            "anchor_height":"101",
            "anchor_hash":"11".repeat(32)
        },
        "decimals":"8",
        "max_money":"2100000000000000",
        "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"]
    })
}

#[test]
fn runtime_profile_binds_identity_and_canonical_id() {
    for chain in ["bitcoin", "purity"] {
        let raw = serde_json::to_vec(&profile(chain)).unwrap();
        let approved = RegtestRuntimeProfile::parse(&raw).unwrap();
        assert_eq!(approved.chain().as_str(), chain);
        assert_eq!(approved.anchor_height(), 101);
        assert_eq!(approved.anchor_hash(), "11".repeat(32));
        let expected_version = if chain == "bitcoin" { 310100 } else { 290400 };
        assert!(approved
            .validate_node_version(&json!({"version":expected_version}))
            .is_ok());
        assert!(approved
            .validate_node_version(&json!({"version":1}))
            .is_err());
        assert!(approved.validate_node_version(&json!({})).is_err());
        assert_eq!(
            approved.id(),
            purity_wire::digest("Purity/ChainProfile/v1", &profile(chain)).unwrap()
        );
        let backend =
            ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &approved).unwrap();
        assert_eq!(backend.bound_runtime_profile_id(), approved.id());
        assert!(matches!(
            backend.observe_regtest_headers_at("wrong-profile-id", &[]),
            Err(LookupFailure::WrongChain)
        ));
    }
    assert!(RegtestRuntimeProfile::parse(include_bytes!(
        "../../../specs/chain-profiles/bitcoin-vector.json"
    ))
    .is_err());
}

#[test]
fn runtime_profile_rejects_untrusted_or_ambiguous_fields() {
    let good = profile("bitcoin");
    for changed in [
        {
            let mut v = good.clone();
            v["runtime_enabled"] = json!(false);
            v
        },
        {
            let mut v = good.clone();
            v["network"] = json!("main");
            v
        },
        {
            let mut v = good.clone();
            v["chain"] = json!("litecoin");
            v
        },
        {
            let mut v = good.clone();
            v["identity"]["genesis_hash"] = json!("22".repeat(32));
            v
        },
        {
            let mut v = good.clone();
            v["identity"]["anchor_height"] = json!(101);
            v
        },
        {
            let mut v = good.clone();
            v["identity"]["anchor_hash"] = json!("00".repeat(32));
            v
        },
        {
            let mut v = good.clone();
            v["capabilities"] = json!(["bip34", "cltv"]);
            v
        },
        {
            let mut v = good.clone();
            v["unexpected"] = json!(true);
            v
        },
    ] {
        assert!(RegtestRuntimeProfile::parse(&serde_json::to_vec(&changed).unwrap()).is_err());
    }
    let canonical = serde_json::to_string(&good).unwrap();
    let duplicate = format!(
        "{},\"chain\":\"bitcoin\"}}",
        &canonical[..canonical.len() - 1]
    );
    assert!(RegtestRuntimeProfile::parse(duplicate.as_bytes()).is_err());
}

#[test]
fn selected_electrum_endpoint_failure_stays_a_transport_error() {
    let approved =
        RegtestRuntimeProfile::parse(&serde_json::to_vec(&profile("bitcoin")).unwrap()).unwrap();
    let unused = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("tcp://{}", unused.local_addr().unwrap());
    drop(unused);
    let backend = ElectrumBackend::from_runtime_profile(&endpoint, &approved).unwrap();
    assert!(matches!(backend.tip_position(), Err(Error::Transport)));
}
