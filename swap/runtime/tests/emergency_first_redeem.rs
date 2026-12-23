use purity_swap_runtime::Journal;
use serde_json::json;

#[test]
fn ordinary_commits_cannot_invent_emergency_first_redeem_authority() {
    let mut journal = Journal::memory().unwrap();
    journal.commit("trade", 0, &json!({}), &[]).unwrap();
    let before = journal.load("trade").unwrap();
    for record in [json!({}), json!({"context":"00","txid":"00"})] {
        let state = json!({"emergency_first_redeem":record});
        assert!(journal.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(journal.load("trade").unwrap(), before);
        assert!(journal.commit("forged", 0, &state, &[]).is_err());
    }
}

#[test]
fn imported_journal_cannot_acquire_forged_emergency_redeem_approval() {
    let mut source = Journal::memory().unwrap();
    source.commit("trade", 0, &json!({}), &[]).unwrap();
    let package = source.export_recovery("trade", &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[7; 32]).unwrap();
    let before = restored.load("trade").unwrap();
    let (revision, mut state) = before.clone().unwrap();
    state["emergency_first_redeem"] = json!({"context":"00","txid":"00"});
    assert!(restored.commit("trade", revision, &state, &[]).is_err());
    assert_eq!(restored.load("trade").unwrap(), before);
    assert!(restored.pending("trade").unwrap().is_empty());
}

#[test]
fn protective_dispatch_never_uses_an_unguarded_or_unbound_import_or_invalid_policy() {
    use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{dispatch_regtest_emergency_first_redeem, StageFundingError};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let profile = "11".repeat(32);
    let runtime = RegtestRuntimeProfile::parse(&serde_json::to_vec(&json!({
        "profile_version":"1","chain":"bitcoin","network":"regtest","runtime_enabled":true,
        "decimals":"8","max_money":"2100000000000000",
        "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
        "identity":{"anchor_height":"1","anchor_hash":profile,
          "genesis_hash":bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).block_hash()}
    })).unwrap()).unwrap();
    let backend = ElectrumBackend::from_runtime_profile(
        &format!("tcp://{}", listener.local_addr().unwrap()),
        &runtime,
    )
    .unwrap();
    let assets = ApprovedAssetLimits {
        base_asset_profile: &profile,
        quote_asset_profile: &profile,
        base_chain_profile: &profile,
        quote_chain_profile: &profile,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let mut original = Journal::memory().unwrap();
    original.commit("trade", 0, &json!({}), &[]).unwrap();
    let package = original.export_recovery("trade", &[7; 32]).unwrap();
    let mut imported = Journal::memory().unwrap();
    imported.import_recovery(&package, &[7; 32]).unwrap();
    for journal in [&mut original, &mut imported] {
        let before = journal.load("trade").unwrap();
        for cap in [0, 2_100_000_000_000_001, 1000] {
            let result = dispatch_regtest_emergency_first_redeem(
                journal,
                "trade",
                &assets,
                &backend,
                cap,
                |_| panic!("approval must not run"),
            );
            if cap == 1000 {
                assert!(matches!(result, Err(StageFundingError::State)));
            } else {
                assert!(matches!(result, Err(StageFundingError::LocalPolicy)));
            }
            assert_eq!(journal.load("trade").unwrap(), before);
            assert!(journal.pending("trade").unwrap().is_empty());
        }
    }
    assert!(matches!(listener.accept(),Err(e) if e.kind()==std::io::ErrorKind::WouldBlock));
}
