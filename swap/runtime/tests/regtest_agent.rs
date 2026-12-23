use bitcoin::{blockdata::constants::genesis_block, Network};
use purity_swap_runtime::{Journal, SqliteCheckpointStore};
use serde_json::{json, Value};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Output},
};

fn profile(chain: &str) -> Value {
    json!({
        "profile_version":"1",
        "chain":chain,
        "network":"regtest",
        "runtime_enabled":true,
        "identity":{
            "genesis_hash":genesis_block(Network::Regtest).block_hash().to_string(),
            "anchor_height":"1",
            "anchor_hash":"11".repeat(32)
        },
        "decimals":"8",
        "max_money":"2100000000000000",
        "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"]
    })
}

fn fixture(dir: &Path) -> (PathBuf, Value) {
    let journal_path = dir.join("journal.sqlite");
    let checkpoint_path = dir.join("checkpoint.sqlite");
    let key_path = dir.join("journal.key");
    fs::write(&key_path, [42u8; 32]).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let journal = Journal::create_guarded(
        &journal_path,
        &[42u8; 32],
        SqliteCheckpointStore::open(&checkpoint_path).unwrap(),
    )
    .unwrap();
    drop(journal);
    let bitcoin_profile_path = dir.join("bitcoin-profile.json");
    let purity_profile_path = dir.join("purity-profile.json");
    fs::write(
        &bitcoin_profile_path,
        serde_json::to_vec(&profile("bitcoin")).unwrap(),
    )
    .unwrap();
    fs::write(
        &purity_profile_path,
        serde_json::to_vec(&profile("purity")).unwrap(),
    )
    .unwrap();
    let bitcoin_id = purity_wire::digest("Purity/ChainProfile/v1", &profile("bitcoin")).unwrap();
    let purity_id = purity_wire::digest("Purity/ChainProfile/v1", &profile("purity")).unwrap();
    let base_asset_profile_path = dir.join("pur-asset.json");
    let quote_asset_profile_path = dir.join("btc-asset.json");
    fs::write(
        &base_asset_profile_path,
        serde_json::to_vec(
            &json!({"asset_version":"1","ticker":"BTC1","chain_profile":purity_id,"decimals":"8"}),
        )
        .unwrap(),
    )
    .unwrap();
    fs::write(
        &quote_asset_profile_path,
        serde_json::to_vec(
            &json!({"asset_version":"1","ticker":"BTC","chain_profile":bitcoin_id,"decimals":"8"}),
        )
        .unwrap(),
    )
    .unwrap();
    let config = json!({
        "config_version":"1",
        "journal_path":journal_path,
        "checkpoint_path":checkpoint_path,
        "journal_key_path":key_path,
        "base_asset_profile_path":base_asset_profile_path,
        "quote_asset_profile_path":quote_asset_profile_path,
        "base_dust_sat":546,
        "quote_dust_sat":546,
        "max_blocks":1,
        "interval_ms":1000,
        "bitcoin":{
            "electrum_url":"tcp://127.0.0.1:1",
            "profile_path":bitcoin_profile_path
        },
        "purity":{
            "electrum_url":"tcp://127.0.0.1:2",
            "profile_path":purity_profile_path
        }
    });
    let config_path = dir.join("agent.json");
    fs::write(&config_path, serde_json::to_vec(&config).unwrap()).unwrap();
    (config_path, config)
}

fn run(path: &Path) -> Output {
    Command::new(env!("CARGO_BIN_EXE_purity_swap_regtest_agent"))
        .args(["--config", path.to_str().unwrap(), "--once"])
        .output()
        .unwrap()
}

#[test]
fn agent_rejects_legacy_core_configuration_before_fencing_the_current_writer() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    for chain in ["bitcoin", "purity"] {
        let cookie = root.path().join(format!("{chain}.cookie"));
        fs::write(&cookie, "fixture:fixture").unwrap();
        config[chain] = json!({"rpc_url":"http://127.0.0.1:1","cookie_path":cookie,
            "profile_path":config[chain]["profile_path"].clone()});
    }
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let result = run(&path);
    assert_eq!(result.status.code(), Some(1));
    assert!(result.stdout.is_empty());
    assert!(writer.recovery_trade_ids().is_ok());
}

#[test]
fn agent_observes_guarded_journal_with_only_two_electrum_endpoints() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    let old_bitcoin = json!({"rpc_url":"http://127.0.0.1:1","cookie_path":root.path().join("unused.cookie"),
        "profile_path":config["bitcoin"]["profile_path"].clone()});
    for (chain, port) in [("bitcoin", 51001), ("purity", 50001)] {
        config[chain] = json!({"electrum_url":format!("tcp://127.0.0.1:{port}"),
            "profile_path":config[chain]["profile_path"].clone()});
    }
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["source"], "electrum");
    assert_eq!(result["watches"], json!([]));
    assert_eq!(result["resolutions"], json!([]));
    assert_eq!(result["funding_checks"], 0);
    assert_eq!(result["peer_funding_checks"], 0);
    assert_eq!(result["funds_authorized"], false);
    let mut watch = config.clone();
    watch["watch_review"] = json!({"trades":[{"trade_id":"11".repeat(32),"policy":{
        "scope":"unfunded","expected_review_count":0,"pause_context":"22".repeat(32),
        "utc_reserve_seconds":0}}]});
    fs::write(&path, serde_json::to_vec(&watch).unwrap()).unwrap();
    let reviewed = run(&path);
    assert!(
        reviewed.status.success(),
        "{}",
        String::from_utf8_lossy(&reviewed.stderr)
    );
    let report: Value = serde_json::from_slice(&reviewed.stdout).unwrap();
    assert_eq!(
        report["watch_reviews"],
        json!([{"trade_id":"11".repeat(32),"status":"review_rejected"}])
    );
    assert_eq!(report["funds_authorized"], false);
    let mut inventory = config.clone();
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":2,"max_recent_reorg_depth":0,"max_age":30});
    inventory["maker_inventory"] = json!({"trades":[{"trade_id":"11".repeat(32),
        "policy":{"settlement":{"first":risk,"second":risk,"max_clock_uncertainty":0},
            "recent_reorg_depth":[0,0],"clock_uncertainty_seconds":0}}]});
    fs::write(&path, serde_json::to_vec(&inventory).unwrap()).unwrap();
    let reviewed = run(&path);
    assert!(
        reviewed.status.success(),
        "{}",
        String::from_utf8_lossy(&reviewed.stderr)
    );
    let report: Value = serde_json::from_slice(&reviewed.stdout).unwrap();
    assert_eq!(
        report["maker_inventory"],
        json!([{"trade_id":"11".repeat(32),"status":"resolution_rejected"}])
    );
    let mut cancel = config.clone();
    cancel["cancel_dispatch"] = json!([{"trade_id":"11".repeat(32),"txid":"22".repeat(32),
        "wtxid":"33".repeat(32),"max_fee_sat":1000}]);
    fs::write(&path, serde_json::to_vec(&cancel).unwrap()).unwrap();
    let reviewed = run(&path);
    assert!(reviewed.status.success());
    let report: Value = serde_json::from_slice(&reviewed.stdout).unwrap();
    assert_eq!(
        report["cancel_dispatches"],
        json!([{"trade_id":"11".repeat(32),"status":"candidate_unavailable"}])
    );
    let cancel_key = root.path().join("cancel.key");
    fs::write(&cancel_key, [8; 32]).unwrap();
    fs::set_permissions(&cancel_key, fs::Permissions::from_mode(0o600)).unwrap();
    let mut prepare_cancel = config.clone();
    prepare_cancel["cancel_preparation"] = json!({
        "trades":[{"trade_id":"11".repeat(32),"input_key_paths":[cancel_key],
            "return_script":"0014".to_owned() + &"22".repeat(20)}],
        "quote_policy":{"target_blocks":2,"max_fee_sat":1000,"min_fee_increment_sat":100,
            "min_net_amount_sat":546,"max_quote_age_seconds":30}
    });
    fs::write(&path, serde_json::to_vec(&prepare_cancel).unwrap()).unwrap();
    let prepared = run(&path);
    assert!(
        prepared.status.success(),
        "{}",
        String::from_utf8_lossy(&prepared.stderr)
    );
    let report: Value = serde_json::from_slice(&prepared.stdout).unwrap();
    assert_eq!(
        report["cancel_preparations"],
        json!([{"trade_id":"11".repeat(32),"status":"funding_unavailable"}])
    );
    assert_eq!(report["cancel_dispatches"], json!([]));
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let mut mixed = config.clone();
    mixed["bitcoin"] = old_bitcoin;
    let mut funded = config;
    funded["funding_preparation"] = json!({"trades":[]});
    inventory["maker_inventory"]["trades"] = json!([]);
    prepare_cancel["cancel_preparation"]["trades"][0]["input_key_paths"] =
        json!([prepare_cancel["journal_key_path"]]);
    for invalid in [mixed, funded, inventory, prepare_cancel] {
        fs::write(&path, serde_json::to_vec(&invalid).unwrap()).unwrap();
        assert!(!run(&path).status.success());
        assert!(writer.recovery_trade_ids().is_ok());
    }
}

#[test]
fn invalid_receipt_creation_config_is_rejected_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    let risk = json!({"min_confirmations":3,"min_chainwork_delta":6,"max_recent_reorg_depth":0,"max_age":30});
    config["relay_outbox"] = json!([{"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],
        "identity_key_path":root.path().join("identity.key"),
        "receipt_proposal":{"policy":{"settlement":{"first":risk,"second":risk,"max_clock_uncertainty":0},
            "recent_reorg_depth":[0,0],"clock_uncertainty_seconds":0},
            "approve":{"receipt_id":"ab".repeat(32),"lifetime_seconds":60}}}]);
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let before = fs::read(config["journal_path"].as_str().unwrap()).unwrap();
    let checkpoint = fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap();
    for receipt_field in ["receipt_proposal", "public_receipt"] {
        for (field, invalid) in [
            ("receipt_id", json!("AB".repeat(32))),
            ("receipt_id", json!("ab".repeat(31))),
            ("lifetime_seconds", json!(0)),
            ("lifetime_seconds", json!(3601)),
        ] {
            let mut bad = config.clone();
            if receipt_field == "public_receipt" {
                let receipt = bad["relay_outbox"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("receipt_proposal")
                    .unwrap();
                bad["relay_outbox"][0][receipt_field] = receipt;
            }
            bad["relay_outbox"][0][receipt_field]["approve"][field] = invalid;
            fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
            let output = run(&path);
            assert_eq!(output.status.code(), Some(1));
            assert!(output.stdout.is_empty());
            assert_eq!(
                String::from_utf8(output.stderr).unwrap().trim(),
                "invalid relay outbox configuration"
            );
            assert!(writer.recovery_trade_ids().is_ok());
            assert_eq!(
                fs::read(config["journal_path"].as_str().unwrap()).unwrap(),
                before
            );
            assert_eq!(
                fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap(),
                checkpoint
            );
        }
    }
}

#[test]
fn core_only_action_grants_cannot_fence_the_current_writer() {
    let root = tempfile::tempdir().unwrap();
    let (path, original) = fixture(root.path());
    let writer = Journal::open_guarded(
        Path::new(original["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(original["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();

    for field in [
        "cpfp_dispatch_policy",
        "cpfp_preparation",
        "cpfp_replacement",
        "funding_dispatch_policy",
        "second_redeem_dispatch_policy",
        "cancel_replacement",
        "refund_replacement",
        "first_redeem_replacement",
        "second_redeem_replacement",
    ] {
        let mut config = original.clone();
        config[field] = json!({"trades":[{"trade_id":"11".repeat(32)}]});
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let result = run(&path);
        assert_eq!(result.status.code(), Some(1), "{field}");
        assert!(result.stdout.is_empty(), "{field}");
        assert_eq!(
            String::from_utf8_lossy(&result.stderr).trim(),
            "invalid agent config: both chains require Electrum",
            "{field}"
        );
        assert!(writer.recovery_trade_ids().is_ok(), "{field}");
    }
}

#[test]
fn continuous_agent_handles_termination_without_waiting_for_the_next_cycle() {
    use std::{
        io::{BufRead, BufReader},
        process::Stdio,
        time::{Duration, Instant},
    };
    for signal in ["-TERM", "-INT"] {
        let dir = tempfile::tempdir().unwrap();
        let (path, mut config) = fixture(dir.path());
        config["interval_ms"] = json!(60_000);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_purity_swap_regtest_agent"))
            .args(["--config", path.to_str().unwrap()])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let mut first = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut first)
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&first).unwrap()["backend_errors"],
            0
        );
        assert!(Command::new("kill")
            .args([signal, &child.id().to_string()])
            .status()
            .unwrap()
            .success());
        let deadline = Instant::now() + Duration::from_secs(5);
        let status = loop {
            if let Some(status) = child.try_wait().unwrap() {
                break status;
            }
            if Instant::now() >= deadline {
                child.kill().unwrap();
                child.wait().unwrap();
                panic!("termination must wake the idle agent");
            }
            std::thread::sleep(Duration::from_millis(10));
        };
        assert!(
            status.success(),
            "{signal} must finish through the agent shutdown path: {status}"
        );
        let journal = Journal::open_guarded(
            dir.path().join("journal.sqlite").as_path(),
            &[42u8; 32],
            SqliteCheckpointStore::open(&dir.path().join("checkpoint.sqlite")).unwrap(),
        )
        .unwrap();
        assert!(journal.recovery_trade_ids().unwrap().is_empty());
    }
}

#[test]
fn guarded_open_storage_diagnostic_preserves_current_writer_and_state() {
    let dir = tempfile::tempdir().unwrap();
    let (path, config) = fixture(dir.path());
    let mut journal = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    journal
        .commit(
            "trade",
            0,
            &json!({"stage":"watching"}),
            &[purity_swap_runtime::Action {
                id: "notice".into(),
                payload: json!({"type":"NOTICE"}),
            }],
        )
        .unwrap();
    let before = journal.load("trade").unwrap();
    fs::write(config["journal_key_path"].as_str().unwrap(), [43; 32]).unwrap();
    let output = run(&path);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "guarded journal cannot be opened: storage\n"
    );
    assert_eq!(journal.load("trade").unwrap(), before);
    assert_eq!(journal.pending("trade").unwrap().len(), 1);
    assert_eq!(
        journal
            .commit("trade", 1, &json!({"stage":"watching"}), &[])
            .unwrap(),
        2
    );
}

#[test]
fn guarded_open_conflict_diagnostic_does_not_take_over_or_change_checkpoint() {
    let dir = tempfile::tempdir().unwrap();
    let (path, config) = fixture(dir.path());
    let connection = rusqlite::Connection::open(config["journal_path"].as_str().unwrap()).unwrap();
    connection
        .execute("UPDATE writer_fence SET epoch=epoch+1 WHERE id=1", [])
        .unwrap();
    let epoch: i64 = connection
        .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
            row.get(0)
        })
        .unwrap();
    let checkpoint = fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap();
    let output = run(&path);
    assert_eq!(output.status.code(), Some(1));
    assert!(output.stdout.is_empty());
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "guarded journal cannot be opened: conflict\n"
    );
    assert_eq!(
        connection
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| row
                .get::<_, i64>(
                0
            ))
            .unwrap(),
        epoch
    );
    assert_eq!(
        fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap(),
        checkpoint
    );
}

#[test]
fn maker_inventory_authorization_is_independent_bounded_and_per_trade() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":0,
        "max_recent_reorg_depth":0,"max_age":30});
    let policy = json!({"settlement":{"first":risk,"second":risk,"max_clock_uncertainty":0},
        "clock_uncertainty_seconds":0,"recent_reorg_depth":[0,0]});
    let trade = json!({"trade_id":"11".repeat(32),"policy":policy});
    config["maker_inventory"] = json!({"trades":[trade]});
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        cycle["maker_inventory"],
        json!([{"trade_id":"11".repeat(32),"status":"resolution_rejected"}])
    );
    for invalid in [
        json!({"trades":[]}),
        json!({"trades":[trade,trade]}),
        json!({"trades":[{"trade_id":"bad","policy":policy}]}),
    ] {
        config["maker_inventory"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["maker_inventory"] = json!({"trades":[trade]});
    config["maker_inventory"]["trades"][0]["policy"]["settlement"]["first"]["min_confirmations"] =
        0.into();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    config["maker_inventory"] = Value::Null;
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(output.status.success());
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["maker_inventory"], json!([]));
}

#[test]
fn cancel_preparation_requires_separate_private_input_signers_and_owned_return_script() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let key_path = dir.path().join("cancel-input.key");
    let mut key = [0u8; 32];
    key[31] = 10;
    fs::write(&key_path, key).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let pubkey = bitcoin::PublicKey::new(
        bitcoin::secp256k1::SecretKey::from_slice(&key)
            .unwrap()
            .public_key(&bitcoin::secp256k1::Secp256k1::new()),
    );
    let script = bitcoin::ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().unwrap()).to_hex_string();
    let policy = json!({"target_blocks":2,"max_fee_sat":10000,"min_fee_increment_sat":1000,"min_net_amount_sat":546,"max_quote_age_seconds":30});
    let trade =
        json!({"trade_id":"11".repeat(32),"input_key_paths":[key_path],"return_script":script});
    let valid = json!({"quote_policy":policy,"trades":[trade]});
    config["cancel_preparation"] = valid.clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        cycle["cancel_preparations"],
        json!([{"trade_id":"11".repeat(32),"status":"funding_unavailable"}])
    );
    for invalid in [
        json!({"quote_policy":policy,"trades":[]}),
        json!({"quote_policy":policy,"trades":[trade,trade]}),
        json!({"quote_policy":policy,"trades":[{"trade_id":"bad","input_key_paths":[key_path],"return_script":script}]}),
        json!({"quote_policy":policy,"trades":[{"trade_id":"11".repeat(32),"input_key_paths":[],"return_script":script}]}),
        json!({"quote_policy":policy,"trades":[{"trade_id":"11".repeat(32),"input_key_paths":["relative.key"],"return_script":script}]}),
        json!({"quote_policy":policy,"trades":[{"trade_id":"11".repeat(32),"input_key_paths":[config["journal_key_path"]],"return_script":script}]}),
        json!({"quote_policy":policy,"trades":[{"trade_id":"11".repeat(32),"input_key_paths":[key_path],"return_script":"00"}]}),
    ] {
        config["cancel_preparation"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["cancel_preparation"] = valid.clone();
    config["cancel_preparation"]["quote_policy"]["max_quote_age_seconds"] = json!(31);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    config["cancel_preparation"] = valid;
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn bound_journal_secret_source_is_explicit_and_excludes_file_source_before_takeover() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let key_path = dir.path().join("native-second-redeem.key");
    let mut key = [0u8; 32];
    key[31] = 31;
    fs::write(&key_path, key).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":1,
        "mtp_advance":1,"mtp_lag":1,"confirmation_budget":1,
        "observation_budget":1,"reorg_margin":1,"fee_bump_margin":1,
        "max_age":30,"require_mempool":true,"require_replacement":true});
    let valid = json!({"preparation_policy":{"use_bound_local_secret":true,
        "reveal_policy":{"reveal":{"first":risk,"second":risk,
        "latest_reveal":1000,"max_clock_uncertainty":1},"max_first_amount":10000,
        "max_second_amount":10000,"max_redeem_fee_sat":1000,
        "first_fee_budget_sat":1000,"second_fee_budget_sat":1000},
        "quote_policy":{"target_blocks":2,"max_fee_sat":1000,
        "min_net_amount_sat":546,"max_quote_age_seconds":30}},
        "trades":[{"trade_id":"11".repeat(32),"key_path":key_path}]});
    config["second_redeem_preparation"] = valid.clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["second_redeem_preparations"], json!([]));
    let journal_key_path = config["journal_key_path"].as_str().unwrap();
    let journal_key: [u8; 32] = fs::read(journal_key_path).unwrap().try_into().unwrap();
    let mut writer = purity_swap_runtime::Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &journal_key,
        purity_swap_runtime::SqliteCheckpointStore::open(Path::new(
            config["checkpoint_path"].as_str().unwrap(),
        ))
        .unwrap(),
    )
    .unwrap();
    let mut revision = 0;
    for mode in [
        "file_also",
        "false_without_file",
        "unset_without_file",
        "wrong_type",
    ] {
        let mut invalid = valid.clone();
        match mode {
            "file_also" => {
                invalid["trades"][0]["secret_path"] = json!(dir.path().join("unneeded.secret"))
            }
            "false_without_file" => {
                invalid["preparation_policy"]["use_bound_local_secret"] = json!(false)
            }
            "unset_without_file" => {
                invalid["preparation_policy"]
                    .as_object_mut()
                    .unwrap()
                    .remove("use_bound_local_secret");
            }
            _ => invalid["preparation_policy"]["use_bound_local_secret"] = json!("true"),
        }
        config["second_redeem_preparation"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
        revision = writer
            .commit(
                "draft",
                revision,
                &json!({"stage":"draft","check":mode}),
                &[],
            )
            .unwrap();
    }
}

#[test]
fn second_redeem_preparation_has_separate_authorization_and_lazy_secret_source() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let key_path = dir.path().join("second-redeem.key");
    let secret_path = dir.path().join("not-yet-needed.secret");
    let mut key = [0u8; 32];
    key[31] = 31;
    fs::write(&key_path, key).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":1,
        "mtp_advance":1,"mtp_lag":1,"confirmation_budget":1,
        "observation_budget":1,"reorg_margin":1,"fee_bump_margin":1,
        "max_age":30,"require_mempool":true,"require_replacement":true});
    let policy = json!({"reveal_policy":{"reveal":{"first":risk,"second":risk,
        "latest_reveal":1000,"max_clock_uncertainty":1},"max_first_amount":10000,
        "max_second_amount":10000,"max_redeem_fee_sat":1000,
        "first_fee_budget_sat":1000,"second_fee_budget_sat":1000},
        "quote_policy":{"target_blocks":2,"max_fee_sat":1000,
        "min_net_amount_sat":546,"max_quote_age_seconds":30}});
    let valid = json!({"preparation_policy":policy,
        "trades":[{"trade_id":"11".repeat(32),"key_path":key_path,"secret_path":secret_path}]});
    config["second_redeem_preparation"] = valid.clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["second_redeem_preparations"], json!([]));
    assert!(!secret_path.exists());
    for invalid in [
        json!({"preparation_policy":policy,"trades":[]}),
        json!({"preparation_policy":policy,"trades":[valid["trades"][0],valid["trades"][0]]}),
        json!({"preparation_policy":policy,"trades":[{"trade_id":"BAD","key_path":key_path,"secret_path":secret_path}]}),
        json!({"preparation_policy":policy,"trades":[{"trade_id":"11".repeat(32),"key_path":"relative.key","secret_path":secret_path}]}),
        json!({"preparation_policy":policy,"trades":[{"trade_id":"11".repeat(32),"key_path":key_path,"secret_path":"relative.secret"}]}),
        json!({"preparation_policy":policy,"trades":[{"trade_id":"11".repeat(32),"key_path":key_path,"secret_path":key_path}]}),
        json!({"preparation_policy":policy,"trades":[{"trade_id":"11".repeat(32),"key_path":key_path,"secret_path":config["journal_key_path"]}]}),
        json!({"preparation_policy":policy,"trades":[{"trade_id":"11".repeat(32),"key_path":config["journal_key_path"],"secret_path":secret_path}]}),
    ] {
        config["second_redeem_preparation"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["second_redeem_preparation"] = valid.clone();
    config["second_redeem_preparation"]["preparation_policy"]["quote_policy"]
        ["max_quote_age_seconds"] = json!(31);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    config["second_redeem_preparation"] = valid;
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn first_redeem_preparation_requires_an_independent_private_signer_authorization() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let key_path = dir.path().join("first-redeem.key");
    let mut key = [0u8; 32];
    key[31] = 30;
    fs::write(&key_path, key).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let valid = json!({"quote_policy":{"target_blocks":2,"max_fee_sat":1000,
        "min_net_amount_sat":546,"max_quote_age_seconds":30},
        "trades":[{"trade_id":"11".repeat(32),"key_path":key_path}]});
    config["first_redeem_preparation"] = valid.clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["first_redeem_preparations"], json!([]));
    for invalid in [
        json!({"quote_policy":valid["quote_policy"],"trades":[]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[valid["trades"][0],valid["trades"][0]]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[{"trade_id":"bad","key_path":key_path}]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[{"trade_id":"11".repeat(32),"key_path":"relative.key"}]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[{"trade_id":"11".repeat(32),"key_path":config["journal_key_path"]}]}),
    ] {
        config["first_redeem_preparation"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["first_redeem_preparation"] = valid.clone();
    config["first_redeem_preparation"]["quote_policy"]["max_quote_age_seconds"] = json!(31);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    config["first_redeem_preparation"] = valid;
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn guarded_agent_reopens_in_a_new_process_without_printing_key() {
    let dir = tempfile::tempdir().unwrap();
    let (path, _) = fixture(dir.path());
    for _ in 0..2 {
        let output = run(&path);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["trades"], 0);
        assert_eq!(report["safety_pauses"], json!([]));
        assert_eq!(report["cancel_requests_needing_resolution"], json!([]));
        assert_eq!(report["confirmed_cancelled_fundings_for_review"], json!([]));
        assert!(!output.stdout.windows(32).any(|window| window == [42u8; 32]));
    }
}

#[test]
fn agent_requires_explicit_valid_reveal_policy() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":1,
        "mtp_advance":1,"mtp_lag":1,"confirmation_budget":1,"observation_budget":1,
        "reorg_margin":1,"fee_bump_margin":1,"max_age":30,
        "require_mempool":false,"require_replacement":false});
    let policy = json!({"reveal":{"first":risk,"second":risk,"latest_reveal":1000,
        "max_clock_uncertainty":1},"max_first_amount":10000,"max_second_amount":10000,
        "max_redeem_fee_sat":1000,"first_fee_budget_sat":1000,"second_fee_budget_sat":1000});
    let dispatch = json!({"reveal_policy":policy,"trades":[{
        "trade_id":"11".repeat(32),"txid":"22".repeat(32),"wtxid":"33".repeat(32),"max_fee_sat":1000}]});
    config["second_redeem_dispatch"] = dispatch.clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(run(&path).status.success());
    for bad in [json!(null), json!(0), json!(2100000000000001u64)] {
        config["second_redeem_dispatch"] = dispatch.clone();
        config["second_redeem_dispatch"]["reveal_policy"]["max_redeem_fee_sat"] = bad;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
}

#[test]
fn agent_rejects_vector_profiles_and_world_readable_key() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    config["bitcoin"]["profile_path"] = json!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../specs/chain-profiles/bitcoin-vector.json"
    ));
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());

    config["bitcoin"]["profile_path"] = json!(dir.path().join("bitcoin-profile.json"));
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    fs::set_permissions(
        dir.path().join("journal.key"),
        fs::Permissions::from_mode(0o644),
    )
    .unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn funding_queue_grant_is_explicit_bounded_and_does_not_authorize_dispatch() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let public = "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
    let grant = json!({"inputs":[{"outpoint":format!("{}:0","11".repeat(32)),"pubkey":public}],
        "change_pubkey":public,"risk":{"max_own_amount":100000000,"min_root_depth":101,
        "min_first_confirmations":1,"min_first_chainwork_delta":2,"max_fee_sat":1000,
        "max_tip_age_seconds":30,"min_refund_headroom_seconds":300}});
    config["funding_queue"] = json!({"trades":[{"trade_id":"22".repeat(32),"policy":grant}]});
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["funding_queues"], json!([]));
    assert_eq!(cycle["funding_dispatch_configured"], false);
    for invalid in [
        json!([]),
        json!([grant["inputs"][0].clone(), grant["inputs"][0].clone()]),
    ] {
        config["funding_queue"]["trades"][0]["policy"]["inputs"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["funding_queue"]["trades"][0]["policy"] = grant;
    let writer = Journal::open_guarded(
        &dir.path().join("journal.sqlite"),
        &[42; 32],
        SqliteCheckpointStore::open(&dir.path().join("checkpoint.sqlite")).unwrap(),
    )
    .unwrap();
    config["funding_queue"]["trades"][0]["policy"]["risk"]["max_tip_age_seconds"] = json!(31);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    assert!(
        writer.recovery_trade_ids().is_ok(),
        "invalid queue grant must not take over writer"
    );
}

#[test]
fn refund_preparation_requires_per_trade_private_signer_and_valid_policy() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let refund_key = dir.path().join("refund.key");
    let mut key = [0u8; 32];
    key[31] = 12;
    fs::write(&refund_key, key).unwrap();
    fs::set_permissions(&refund_key, fs::Permissions::from_mode(0o600)).unwrap();
    let valid = json!({"quote_policy":{"target_blocks":2,"max_fee_sat":1000,
        "min_fee_increment_sat":1,"min_net_amount_sat":546,"max_quote_age_seconds":30},
        "trades":[{"trade_id":"11".repeat(32),"key_path":refund_key}]});
    config["refund_preparation"] = valid.clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["refund_preparations"], json!([]));
    for invalid in [
        json!({"quote_policy":valid["quote_policy"],"trades":[]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[valid["trades"][0].clone(),valid["trades"][0].clone()]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[{"trade_id":"bad","key_path":refund_key}]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[{"trade_id":"11".repeat(32),"key_path":"relative.key"}]}),
        json!({"quote_policy":valid["quote_policy"],"trades":[{"trade_id":"11".repeat(32),"key_path":config["journal_key_path"]}]}),
    ] {
        config["refund_preparation"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["refund_preparation"] = valid.clone();
    config["refund_preparation"]["quote_policy"]["target_blocks"] = json!(0);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    config["refund_preparation"] = valid;
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    fs::set_permissions(&refund_key, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn agent_rejects_http_chain_sources_and_unknown_config_fields() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    config["bitcoin"]["electrum_url"] = json!("http://127.0.0.1:18443");
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    config["bitcoin"]["electrum_url"] = json!("tcp://127.0.0.1:1");
    config["unexpected"] = json!(true);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn agent_rejects_asset_profile_on_wrong_chain() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    config["base_asset_profile_path"] = config["quote_asset_profile_path"].clone();
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn agent_rejects_relative_secret_path_even_when_current_directory_resolves_it() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    config["journal_key_path"] = json!("journal.key");
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_purity_swap_regtest_agent"))
        .current_dir(dir.path())
        .args(["--config", path.to_str().unwrap(), "--once"])
        .output()
        .unwrap();
    assert!(!output.status.success());
}

#[test]
fn unreleased_inventory_authorization_is_separate_from_settlement_and_signing() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    config["maker_unreleased_inventory"] = json!({"trades":["11".repeat(32)]});
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["maker_inventory"], json!([]));
    assert_eq!(
        cycle["maker_unreleased_inventory"],
        json!([{"trade_id":"11".repeat(32),"status":"resolution_rejected"}])
    );
    for invalid in [
        json!({"trades":[]}),
        json!({"trades":["11".repeat(32),"11".repeat(32)]}),
        json!({"trades":["BAD"]}),
        json!({"trades":["11".repeat(32)],"policy":{}}),
    ] {
        config["maker_unreleased_inventory"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    config["maker_unreleased_inventory"] = Value::Null;
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(output.status.success());
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["maker_unreleased_inventory"], json!([]));
}

#[test]
fn relay_inbox_defaults_to_no_transport_and_validates_local_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    for empty in [Value::Null, json!([])] {
        config["relay_inbox"] = empty;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let result = run(&path);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let cycle: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(cycle["relay_inbox"], json!([]));
    }
    let inbox = json!({"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"key_path":dir.path().join("mailbox.key"),"max_events":64});
    for bad in [
        json!([inbox.clone(), inbox.clone()]),
        json!([{ "trade_id":"bad","relay_urls":["ws://127.0.0.1:1/ws"],"key_path":dir.path().join("mailbox.key"),"max_events":64}]),
        json!([{ "trade_id":"11".repeat(32),"relay_urls":["ws://relay.invalid/ws"],"key_path":dir.path().join("mailbox.key"),"max_events":64}]),
        json!([{ "trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"key_path":"relative.key","max_events":64}]),
        json!([{ "trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"key_path":config["journal_key_path"],"max_events":64}]),
    ] {
        config["relay_inbox"] = bad;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
}

#[test]
fn relay_outbox_defaults_to_no_signing_and_rejects_unbounded_or_shared_key_configuration() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    for empty in [Value::Null, json!([])] {
        config["relay_outbox"] = empty;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let output = run(&path);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(cycle["relay_outbox"], json!([]));
    }
    let entry = json!({"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"identity_key_path":dir.path().join("identity.key")});
    for bad in [
        json!([entry.clone(), entry.clone()]),
        json!(vec![entry.clone(); 5]),
        json!([{ "trade_id":"bad","relay_urls":["ws://127.0.0.1:1/ws"],"identity_key_path":dir.path().join("identity.key")}]),
        json!([{ "trade_id":"11".repeat(32),"relay_urls":["ws://relay.invalid/ws"],"identity_key_path":dir.path().join("identity.key")}]),
        json!([{ "trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"identity_key_path":"relative.key"}]),
        json!([{ "trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"identity_key_path":config["journal_key_path"]}]),
    ] {
        config["relay_outbox"] = bad;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
    let key = dir.path().join("identity.key");
    fs::write(&key, [42u8; 32]).unwrap();
    fs::set_permissions(&key, fs::Permissions::from_mode(0o600)).unwrap();
    config["relay_outbox"] = json!([entry]);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    assert!(!run(&path).status.success());
}

#[test]
fn funding_notice_creation_permission_is_explicit_and_lifetime_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    for ttl in [0, 3601, u64::MAX] {
        config["relay_outbox"] = json!([{"trade_id":"11".repeat(32),
            "relay_urls":["ws://127.0.0.1:1/ws"],
            "identity_key_path":dir.path().join("identity.key"),
            "funding_notice_lifetime_seconds":ttl}]);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let result = run(&path);
        assert!(!result.status.success());
        assert!(
            String::from_utf8_lossy(&result.stderr).contains("invalid relay outbox configuration"),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn ready_creation_permission_has_independent_bounded_lifetime() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    for ttl in [0, 3601, u64::MAX] {
        config["relay_outbox"] = json!([{"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"identity_key_path":dir.path().join("identity.key"),"ready_lifetime_seconds":ttl}]);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let result = run(&path);
        assert!(!result.status.success());
        assert!(
            String::from_utf8_lossy(&result.stderr).contains("invalid relay outbox configuration"),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn abort_creation_permissions_are_separate_bounded_and_reject_malformed_reason_fields() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    for grant in [
        json!({"abort":{"phase":"NEGOTIATED","reason_code":"USER_ABORT","lifetime_seconds":0}}),
        json!({"abort":{"phase":"NEGOTIATED","reason_code":"USER_ABORT","lifetime_seconds":3601}}),
        json!({"abort":{"phase":"bad/phase","reason_code":"USER_ABORT","lifetime_seconds":300}}),
        json!({"abort":{"phase":"NEGOTIATED","reason_code":"","lifetime_seconds":300}}),
        json!({"abort_ack_lifetime_seconds":0}),
        json!({"abort_ack_lifetime_seconds":3601}),
    ] {
        let mut entry = json!({"trade_id":"11".repeat(32),"relay_urls":["ws://127.0.0.1:1/ws"],"identity_key_path":dir.path().join("identity.key")});
        entry
            .as_object_mut()
            .unwrap()
            .extend(grant.as_object().unwrap().clone());
        config["relay_outbox"] = json!([entry]);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let result = run(&path);
        assert!(!result.status.success());
        assert!(
            String::from_utf8_lossy(&result.stderr).contains("invalid relay outbox configuration"),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }
}

#[test]
fn continuous_negotiation_is_opt_in_and_configuration_never_grants_funds() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    for value in [Value::Null, json!([])] {
        config["order_negotiation"] = value;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let out = run(&path);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let cycle: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(cycle["order_negotiations"], json!([]));
        assert_eq!(cycle["ready_preparations"], json!([]));
        assert_eq!(cycle["funding_notice_preparations"], json!([]));
    }
    let item = json!({"order_path":root.path().join("order.json"),"role":"maker","relay_urls":["ws://127.0.0.1:1/ws"],"mailbox_key_path":root.path().join("mailbox.key"),"max_events":64});
    for value in [
        json!(vec![item.clone(); 5]),
        json!([item.clone(), item]),
        json!([{"order_path":"relative.json","role":"taker","intent_id":"11".repeat(32),"relay_urls":["ws://not-local.example/ws"],"mailbox_key_path":"key","max_events":0}]),
    ] {
        config["order_negotiation"] = value;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
    }
}

#[test]
fn continuous_order_grants_reject_role_conflicts_missing_identity_and_invalid_bounds() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    let maker = json!({"order_path":root.path().join("order.json"),"role":"maker","relay_urls":["ws://127.0.0.1:1/ws"],"mailbox_key_path":root.path().join("mailbox.key"),"max_events":64});
    for grant in [
        json!({"take":{"proposal_path":root.path().join("proposal.json"),"lifetime_seconds":300}}),
        json!({"intent_id":"11".repeat(32)}),
        json!({"publish_negotiation":true}),
        json!({"send_ready":true}),
        json!({"ready_lifetime_seconds":300}),
        json!({"identity_key_path":root.path().join("identity.key"),"ready_lifetime_seconds":0}),
        json!({"identity_key_path":root.path().join("identity.key"),"accepts":[]}),
        json!({"role":"taker","intent_id":"11".repeat(32),"identity_key_path":root.path().join("identity.key"),"accepts":[{"take_id":"22".repeat(32),"settlement_template_path":root.path().join("terms.json"),"reservation_deadline":100,"lifetime_seconds":300}]}),
        json!({"role":"taker"}),
        json!({"max_events":65}),
        json!({"relay_urls":["ws://127.0.0.1:1/ws","ws://127.0.0.1:1/ws"]}),
    ] {
        let mut item = maker.clone();
        item.as_object_mut()
            .unwrap()
            .extend(grant.as_object().unwrap().clone());
        config["order_negotiation"] = json!([item]);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        let output = run(&path);
        assert!(!output.status.success());
        assert!(
            String::from_utf8_lossy(&output.stderr)
                .contains("invalid order negotiation configuration"),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

fn selected_order_files(root: &Path, config: &Value) -> Value {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut body = events[0]["event"].clone();
    for field in ["event_id", "signature"] {
        body.as_object_mut().unwrap().remove(field);
    }
    let base: Value = serde_json::from_slice(
        &fs::read(config["base_asset_profile_path"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let quote: Value = serde_json::from_slice(
        &fs::read(config["quote_asset_profile_path"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    body["payload"]["context"]["base_asset_profile"] =
        purity_wire::digest("Purity/AssetProfile/v1", &base)
            .unwrap()
            .into();
    body["payload"]["context"]["quote_asset_profile"] =
        purity_wire::digest("Purity/AssetProfile/v1", &quote)
            .unwrap()
            .into();
    body["payload"]["context"]["base_chain_profile"] = base["chain_profile"].clone();
    body["payload"]["context"]["quote_chain_profile"] = quote["chain_profile"].clone();
    body["network_context"] =
        purity_wire::digest("Purity/NetworkContext/v1", &body["payload"]["context"])
            .unwrap()
            .into();
    let mut identity = [0; 32];
    identity[31] = 1;
    let order = purity_wire::sign(
        body,
        &identity,
        &[0; 32],
        purity_wire::VerifyTime {
            now: 1800000001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    fs::write(
        root.join("order.json"),
        serde_json::to_vec(order.value()).unwrap(),
    )
    .unwrap();
    for (name, key) in [
        ("identity", identity),
        ("mailbox", {
            let mut k = [0; 32];
            k[31] = 21;
            k
        }),
    ] {
        let path = root.join(format!("{name}.key"));
        fs::write(&path, key).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o600)).unwrap();
    }
    json!({"order_path":root.join("order.json"),"role":"maker","relay_urls":["ws://127.0.0.1:1/ws"],"mailbox_key_path":root.join("mailbox.key"),"identity_key_path":root.join("identity.key"),"max_events":64})
}

#[test]
fn invalid_order_keys_are_rejected_before_taking_over_the_active_writer() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    let selection = selected_order_files(root.path(), &config);
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let bad = root.path().join("bad.key");
    let mut k = [0; 32];
    k[31] = 2;
    fs::write(&bad, k).unwrap();
    fs::set_permissions(&bad, fs::Permissions::from_mode(0o600)).unwrap();
    for patch in [
        json!({"identity_key_path":bad}),
        json!({"mailbox_key_path":bad}),
        json!({"identity_key_path":config["journal_key_path"]}),
        json!({"identity_key_path":selection["mailbox_key_path"]}),
    ] {
        let mut entry = selection.clone();
        entry
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        config["order_negotiation"] = json!([entry]);
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
        assert!(
            writer.recovery_trade_ids().is_ok(),
            "invalid configuration must not fence the current agent"
        );
    }
}

#[test]
fn passive_selected_order_does_not_reserve_inventory_or_create_controls() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    let mut selection = selected_order_files(root.path(), &config);
    selection
        .as_object_mut()
        .unwrap()
        .remove("identity_key_path");
    config["order_negotiation"] = json!([selection]);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["ready_preparations"], json!([]));
    assert_eq!(cycle["control_preparations"], json!([]));
    assert!(cycle["order_negotiations"]
        .as_array()
        .unwrap()
        .iter()
        .all(|d| d["operation"] == "receive"));
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let ids = writer.recovery_trade_ids().unwrap();
    for id in ids {
        let s = writer.load(&id).unwrap().unwrap().1;
        assert_ne!(s["kind"], "maker_order_v1");
        assert!(writer.pending(&id).unwrap().is_empty());
    }
}

#[test]
fn electrum_agent_runs_selected_order_negotiation_without_core_configuration() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    for chain in ["purity", "bitcoin"] {
        config[chain] = json!({"electrum_url":"tcp://127.0.0.1:1",
            "profile_path":config[chain]["profile_path"]});
    }
    let selection = selected_order_files(root.path(), &config);
    config["order_negotiation"] = json!([selection]);
    let trade = "11".repeat(32);
    config["maker_cancel_inventory"] = json!({"trades":[{"trade_id":trade,"policy":{
        "cancellation":{"chain":{"min_confirmations":1,"min_chainwork_delta":2,
          "max_recent_reorg_depth":0,"max_age":30},"max_clock_uncertainty":0},
        "recent_reorg_depth":0,"clock_uncertainty_seconds":0}}]});
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["source"], "electrum");
    assert_eq!(cycle["order_negotiations"][0]["operation"], "receive");
    assert_eq!(
        cycle["maker_cancel_inventory"],
        json!([{
            "trade_id":trade,"status":"resolution_rejected"
        }])
    );
    assert_eq!(cycle["funds_authorized"], false);
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    assert!(writer.pending("11".repeat(32).as_str()).unwrap().is_empty());
}

#[test]
fn native_secret_grant_requires_an_uncommitted_hash_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    let mut selection = selected_order_files(root.path(), &config);
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut terms = events[2]["event"]["payload"]["settlement"].clone();
    terms.as_object_mut().unwrap().remove("secret_hash");
    let template = root.path().join("template.json");
    fs::write(&template, serde_json::to_vec(&terms).unwrap()).unwrap();
    selection["accepts"] = json!([{"take_id":"11".repeat(32),"settlement_template_path":template,
        "reservation_deadline":1800000100u64,"lifetime_seconds":300,"generate_secret":true}]);
    config["order_negotiation"] = json!([selection]);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    assert!(writer.recovery_trade_ids().unwrap().iter().all(|id| writer
        .load(id)
        .unwrap()
        .unwrap()
        .1["kind"]
        != "local_swap_secret_v1"));
    terms["secret_hash"] = events[2]["event"]["payload"]["settlement"]["secret_hash"].clone();
    fs::write(template, serde_json::to_vec(&terms).unwrap()).unwrap();
    assert!(!run(&path).status.success());
    assert!(
        writer.recovery_trade_ids().is_ok(),
        "precommitted hash must not fence active writer"
    );
}

#[test]
fn funding_preparation_grant_is_private_bounded_and_independent_before_writer_takeover() {
    let dir = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(dir.path());
    let output = run(&path);
    assert!(output.status.success());
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["funding_preparations"], json!([]));
    let key_path = dir.path().join("funding-input.key");
    let mut bytes = [0; 32];
    bytes[31] = 10;
    fs::write(&key_path, bytes).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let public = bitcoin::PublicKey::new(
        bitcoin::secp256k1::SecretKey::from_slice(&bytes)
            .unwrap()
            .public_key(&bitcoin::secp256k1::Secp256k1::new()),
    )
    .to_string();
    let locator = json!({"outpoint":format!("{}:0", "11".repeat(32)),
        "root_txid":"11".repeat(32), "root_height":1,"root_vout":0,
        "intended_root_block":"22".repeat(32),"opposite_root_block":"33".repeat(32),"steps":[]});
    let policy = json!({"risk":{"max_own_amount":100000000,"min_root_depth":100,
        "min_first_confirmations":1,"min_first_chainwork_delta":1,"max_fee_sat":700,
        "max_tip_age_seconds":30,"min_refund_headroom_seconds":1},
        "quote":{"target_blocks":2,"max_fee_sat":700,"max_quote_age_seconds":30}});
    let trade = json!({"trade_id":"11".repeat(32),"inputs":[{"key_path":key_path,"locator":locator}],
        "change_pubkey":public,"change_key_path":key_path,"policy":policy});
    config["funding_preparation"] = json!({"trades":[trade]});
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let output = run(&path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        cycle["funding_preparations"],
        json!([{"trade_id":"11".repeat(32),"status":"not_ready"}])
    );
    assert_eq!(cycle["funding_queues"], json!([]));
    assert_eq!(cycle["funding_dispatches"], json!([]));
    let mut indexed = config.clone();
    for (chain, port) in [("bitcoin", 51001), ("purity", 50001)] {
        indexed[chain] = json!({"electrum_url":format!("tcp://127.0.0.1:{port}"),
            "profile_path":config[chain]["profile_path"]});
    }
    indexed["funding_queue"] = json!({"trades":[{"trade_id":trade["trade_id"],"policy":{
        "inputs":[{"outpoint":locator["outpoint"],"pubkey":public}],"change_pubkey":public,"risk":policy["risk"]
    }}]});
    indexed["funding_dispatch"] =
        json!([{"trade_id":trade["trade_id"],"txid":"44".repeat(32),"wtxid":"55".repeat(32)}]);
    indexed["refund_preparation"] = json!({"trades":[{"trade_id":trade["trade_id"],"key_path":key_path}],
        "quote_policy":{"target_blocks":2,"max_fee_sat":700,"min_fee_increment_sat":0,"min_net_amount_sat":546,"max_quote_age_seconds":30}});
    indexed["refund_dispatch"] = json!([{"trade_id":trade["trade_id"],"txid":"44".repeat(32),"wtxid":"55".repeat(32),"max_fee_sat":700}]);
    let indexed_path = dir.path().join("electrum-agent.json");
    fs::write(&indexed_path, serde_json::to_vec(&indexed).unwrap()).unwrap();
    let output = run(&indexed_path);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let cycle: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(cycle["source"], "electrum");
    assert_eq!(
        cycle["funding_preparations"],
        json!([{"trade_id":trade["trade_id"],"status":"not_ready"}])
    );
    assert_eq!(cycle["funding_queues"], json!([]));
    assert_eq!(cycle["funding_dispatches"], json!([]));
    assert_eq!(cycle["refund_preparations"], json!([]));
    assert_eq!(cycle["refund_dispatches"], json!([]));
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let approval = indexed["funding_dispatch"][0].clone();
    let valid_indexed = indexed.clone();
    for invalid in [
        json!([]),
        json!([approval, approval]),
        json!([{"trade_id":"66".repeat(32),"txid":approval["txid"],"wtxid":approval["wtxid"]}]),
    ] {
        indexed["funding_dispatch"] = invalid;
        fs::write(&indexed_path, serde_json::to_vec(&indexed).unwrap()).unwrap();
        assert!(!run(&indexed_path).status.success());
        assert!(writer.recovery_trade_ids().is_ok());
    }
    let refund = valid_indexed["refund_dispatch"][0].clone();
    let mut excessive_fee = refund.clone();
    excessive_fee["max_fee_sat"] = 2_100_000_000_000_001_u64.into();
    for invalid in [json!([]), json!([refund, refund]), json!([excessive_fee])] {
        indexed = valid_indexed.clone();
        indexed["refund_dispatch"] = invalid;
        fs::write(&indexed_path, serde_json::to_vec(&indexed).unwrap()).unwrap();
        assert!(!run(&indexed_path).status.success());
        assert!(writer.recovery_trade_ids().is_ok());
    }
    indexed = valid_indexed;
    indexed["refund_preparation"]["trades"][0]["key_path"] = config["journal_key_path"].clone();
    fs::write(&indexed_path, serde_json::to_vec(&indexed).unwrap()).unwrap();
    assert!(!run(&indexed_path).status.success());
    assert!(writer.recovery_trade_ids().is_ok());
    for invalid in [
        json!({"trades":[]}),
        json!({"trades":[trade,trade]}),
        json!({"trades":[{ "trade_id":"bad", "inputs":trade["inputs"],"change_pubkey":public,"policy":policy}]}),
    ] {
        config["funding_preparation"] = invalid;
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success());
        assert!(writer.recovery_trade_ids().is_ok());
    }
    for field in [
        "duplicate_input",
        "bad_change",
        "stale_policy",
        "shared_key",
        "public_key_file",
        "too_many_steps",
    ] {
        let mut grant = trade.clone();
        fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
        match field {
            "duplicate_input" => grant["inputs"] = json!([trade["inputs"][0], trade["inputs"][0]]),
            "bad_change" => grant["change_pubkey"] = "02".repeat(33).into(),
            "stale_policy" => grant["policy"]["risk"]["max_tip_age_seconds"] = 31.into(),
            "shared_key" => grant["inputs"][0]["key_path"] = config["journal_key_path"].clone(),
            "public_key_file" => {
                fs::set_permissions(&key_path, fs::Permissions::from_mode(0o644)).unwrap()
            }
            _ => {
                grant["inputs"][0]["locator"]["steps"] = json!(vec![
                    json!({"txid":"11".repeat(32),"block_hash":"22".repeat(32),"height":1,"next_output_vout":0});
                    129
                ])
            }
        }
        config["funding_preparation"] = json!({"trades":[grant]});
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        assert!(!run(&path).status.success(), "{field}");
        assert!(
            writer.recovery_trade_ids().is_ok(),
            "{field} must not take over writer"
        );
    }
}

#[cfg(not(feature = "regtest-fault-injection"))]
#[test]
fn default_agent_rejects_fault_fields_without_taking_over_the_writer() {
    let root = tempfile::tempdir().unwrap();
    let (path, config) = fixture(root.path());
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let checkpoint = fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap();
    let journal = fs::read(config["journal_path"].as_str().unwrap()).unwrap();
    for field in [
        "public_regtest_secret_fault",
        "public_regtest_inventory_fault",
        "public_regtest_reveal_fault",
        "public_regtest_funding_fault",
    ] {
        let mut bad = config.clone();
        bad[field] = json!({"private_marker_do_not_echo":"sensitive"});
        fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
        let out = run(&path);
        assert_eq!(out.status.code(), Some(1));
        assert!(out.stdout.is_empty());
        assert_eq!(
            String::from_utf8(out.stderr).unwrap().trim(),
            "invalid agent config: both chains require Electrum"
        );
        assert!(writer.recovery_trade_ids().is_ok());
        assert_eq!(
            fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap(),
            checkpoint
        );
        assert_eq!(
            fs::read(config["journal_path"].as_str().unwrap()).unwrap(),
            journal
        );
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn native_secret_scope_is_checked_before_writer_and_local_mode_skips_network() {
    let root = tempfile::tempdir().unwrap();
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let (path, mut config) = fixture(root.path());
    let mut selection = selected_order_files(root.path(), &config);
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let mut terms = events[2]["event"]["payload"]["settlement"].clone();
    terms.as_object_mut().unwrap().remove("secret_hash");
    let template = root.path().join("template.json");
    fs::write(&template, serde_json::to_vec(&terms).unwrap()).unwrap();
    selection["accepts"] = json!([{"take_id":"22".repeat(32),"settlement_template_path":template,
        "reservation_deadline":1800000100u64,"lifetime_seconds":300,"generate_secret":true}]);
    let order: Value =
        serde_json::from_slice(&fs::read(selection["order_path"].as_str().unwrap()).unwrap())
            .unwrap();
    config["order_negotiation"] = json!([selection]);
    config["public_regtest_secret_fault"] = json!({"operation":"prepare","phase":"before_prepare",
        "order_id":order["event_id"],"reference_id":"22".repeat(32),"fault_id":"33".repeat(32),
        "marker_path":root.path().join("marker.json"),"continue_path":root.path().join("continue.json")});
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let checkpoint = fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap();
    for patch in [
        json!({"order_id":"44".repeat(32)}),
        json!({"reference_id":"44".repeat(32)}),
        json!({"phase":"before_decision"}),
        json!({"marker_path":config["checkpoint_path"]}),
    ] {
        let mut bad = config.clone();
        bad["public_regtest_secret_fault"]
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
        let out = run(&path);
        assert_eq!(out.status.code(), Some(1));
        assert!(out.stdout.is_empty());
        assert!(writer.recovery_trade_ids().is_ok());
        assert_eq!(
            fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap(),
            checkpoint
        );
    }
    drop(writer);
    fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
    let out = run(&path);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let cycle: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(
        cycle["order_negotiations"],
        json!([{"order_id":order["event_id"],"operation":"prepare_accept",
        "take_id":"22".repeat(32),"status":"awaiting_take"}])
    );
    assert_eq!(cycle["relay_inbox"], json!([]));
    assert_eq!(cycle["relay_outbox"], json!([]));
    assert!(!root.path().join("marker.json").exists());
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    assert!(
        writer.recovery_trade_ids().unwrap().is_empty(),
        "local mode must not claim a network slot or initialise the inbox"
    );
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn reveal_fault_refuses_extra_authority_before_writer_takeover() {
    let root = tempfile::tempdir().unwrap();
    let (path, mut config) = fixture(root.path());
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":1,"mtp_advance":1,"mtp_lag":1,
        "confirmation_budget":1,"observation_budget":1,"reorg_margin":1,"fee_bump_margin":1,
        "max_age":30,"require_mempool":true,"require_replacement":true});
    config["second_redeem_preparation"] = json!({"preparation_policy":{"use_bound_local_secret":true,
        "reveal_policy":{"reveal":{"first":risk,"second":risk,"latest_reveal":1000,"max_clock_uncertainty":1},
        "max_first_amount":10000,"max_second_amount":10000,"max_redeem_fee_sat":1000,"first_fee_budget_sat":1000,"second_fee_budget_sat":1000},
        "quote_policy":{"target_blocks":2,"max_fee_sat":1000,"min_net_amount_sat":546,"max_quote_age_seconds":30}},
        "trades":[{"trade_id":"11".repeat(32),"key_path":root.path().join("unused-public.key")}]});
    config["public_regtest_reveal_fault"] = json!({"stage":"template","phase":"before_prepare",
        "trade_id":"11".repeat(32),"fault_id":"22".repeat(32),"marker_path":root.path().join("marker"),"continue_path":root.path().join("continue")});
    let writer = Journal::open_guarded(
        Path::new(config["journal_path"].as_str().unwrap()),
        &[42; 32],
        SqliteCheckpointStore::open(Path::new(config["checkpoint_path"].as_str().unwrap()))
            .unwrap(),
    )
    .unwrap();
    let checkpoint = fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap();
    let before = fs::read(config["journal_path"].as_str().unwrap()).unwrap();
    for patch in [
        json!({"trade_id":"33".repeat(32)}),
        json!({"phase":"before_decision"}),
        json!({"marker_path":config["checkpoint_path"]}),
    ] {
        let mut bad = config.clone();
        bad["public_regtest_reveal_fault"]
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
        let out = run(&path);
        assert_eq!(out.status.code(), Some(1));
        assert!(out.stdout.is_empty());
        assert!(writer.recovery_trade_ids().is_ok());
        assert_eq!(
            fs::read(config["checkpoint_path"].as_str().unwrap()).unwrap(),
            checkpoint
        );
        assert_eq!(
            fs::read(config["journal_path"].as_str().unwrap()).unwrap(),
            before
        );
    }
}

#[cfg(feature = "regtest-fault-injection")]
#[test]
fn funding_fault_is_scoped_before_writer_and_never_grants_dispatch() {
    let root = tempfile::tempdir().unwrap();
    fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
    let (path, base) = fixture(root.path());
    let key_path = root.path().join("public-input.key");
    let mut key = [0; 32];
    key[31] = 10;
    fs::write(&key_path, key).unwrap();
    fs::set_permissions(&key_path, fs::Permissions::from_mode(0o600)).unwrap();
    let public = bitcoin::PublicKey::new(
        bitcoin::secp256k1::SecretKey::from_slice(&key)
            .unwrap()
            .public_key(&bitcoin::secp256k1::Secp256k1::new()),
    )
    .to_string();
    let risk = json!({"max_own_amount":100000000,"min_root_depth":100,"min_first_confirmations":1,
        "min_first_chainwork_delta":1,"max_fee_sat":700,"max_tip_age_seconds":30,"min_refund_headroom_seconds":1});
    let trade = "11".repeat(32);
    let prepare = json!({"trades":[{"trade_id":trade,
        "inputs":[{"key_path":key_path,"locator":{"outpoint":format!("{}:0","22".repeat(32)),
            "root_txid":"22".repeat(32),"root_height":1,"root_vout":0,
            "intended_root_block":"33".repeat(32),"opposite_root_block":"44".repeat(32),"steps":[]}}],
        "change_pubkey":public,"change_key_path":key_path,"policy":{"risk":risk,
            "quote":{"target_blocks":2,"max_fee_sat":700,"max_quote_age_seconds":30}}}]});
    let queue = json!({"trades":[{"trade_id":trade,"policy":{"inputs":[{
        "outpoint":format!("{}:0","22".repeat(32)),"pubkey":public}],"change_pubkey":public,"risk":risk}}]});
    for (stage, field, grant) in [
        ("freeze", "funding_preparation", prepare.clone()),
        ("queue", "funding_queue", queue),
        ("before_sign", "funding_preparation", prepare.clone()),
        ("after_sign", "funding_preparation", prepare),
    ] {
        let mut good = base.clone();
        good[field] = grant;
        good["public_regtest_funding_fault"] = json!({"stage":stage,"phase":"before_prepare","trade_id":trade,
            "fault_id":"55".repeat(32),"marker_path":root.path().join("marker"),"continue_path":root.path().join("continue")});
        let writer = Journal::open_guarded(
            Path::new(base["journal_path"].as_str().unwrap()),
            &[42; 32],
            SqliteCheckpointStore::open(Path::new(base["checkpoint_path"].as_str().unwrap()))
                .unwrap(),
        )
        .unwrap();
        let pin = fs::read(base["checkpoint_path"].as_str().unwrap()).unwrap();
        let before = fs::read(base["journal_path"].as_str().unwrap()).unwrap();
        let mut mismatched = good.clone();
        mismatched[field]["trades"][0]["trade_id"] = json!("66".repeat(32));
        let mut swapped = good.clone();
        swapped["public_regtest_funding_fault"]["stage"] =
            json!(if stage == "queue" { "freeze" } else { "queue" });
        let mut dispatch = good.clone();
        dispatch["funding_dispatch"] = json!([{ "trade_id": trade,
            "txid":"77".repeat(32),"wtxid":"88".repeat(32) }]);
        for bad in [mismatched, swapped, dispatch] {
            fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
            let out = run(&path);
            assert_eq!(out.status.code(), Some(1));
            assert!(out.stdout.is_empty());
            assert_eq!(
                String::from_utf8(out.stderr).unwrap().trim(),
                "public funding fault forbids extra grants"
            );
            assert!(writer.recovery_trade_ids().is_ok());
            assert_eq!(
                fs::read(base["checkpoint_path"].as_str().unwrap()).unwrap(),
                pin
            );
            assert_eq!(
                fs::read(base["journal_path"].as_str().unwrap()).unwrap(),
                before
            );
        }
        for patch in [
            json!({"phase":"after_decision"}),
            json!({"marker_path":base["checkpoint_path"]}),
        ] {
            let mut bad = good.clone();
            bad["public_regtest_funding_fault"]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            fs::write(&path, serde_json::to_vec(&bad).unwrap()).unwrap();
            let out = run(&path);
            assert_eq!(out.status.code(), Some(1));
            assert!(out.stdout.is_empty());
            assert_eq!(
                String::from_utf8(out.stderr).unwrap().trim(),
                "invalid public funding fault scope"
            );
            assert!(writer.recovery_trade_ids().is_ok());
            assert_eq!(
                fs::read(base["checkpoint_path"].as_str().unwrap()).unwrap(),
                pin
            );
            assert_eq!(
                fs::read(base["journal_path"].as_str().unwrap()).unwrap(),
                before
            );
        }
        drop(writer);
        fs::write(&path, serde_json::to_vec(&good).unwrap()).unwrap();
        let out = run(&path);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let cycle: Value = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(cycle["funding_dispatch_configured"], false);
        assert_eq!(cycle["funding_dispatches"], json!([]));
        assert_eq!(cycle["relay_inbox"], json!([]));
        assert_eq!(cycle["relay_outbox"], json!([]));
        if field == "funding_preparation" {
            assert_eq!(
                cycle["funding_preparations"],
                json!([{"trade_id":trade,"status":"not_ready"}])
            );
        } else {
            assert_eq!(cycle["funding_preparations"], json!([]));
        }
        assert!(!root.path().join("marker").exists());
    }
}
