use bitcoin::{
    absolute::LockTime,
    block::Header,
    blockdata::constants::genesis_block,
    consensus::serialize,
    hashes::{sha256, Hash},
    transaction::Version,
    Amount, Network, OutPoint, ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
};
use purity_chain_backends::{
    BroadcastOutcome, ElectrumBackend, Error, FundingAncestorLocator, FundingInputLocator,
    FundingInputPolicy, LookupFailure, ObservationSource, RegtestRuntimeProfile,
    RegtestScriptSource, TransactionPollState,
};
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
};

#[test]
fn regtest_funding_inputs_are_rechecked_from_dual_electrum_indexes() {
    let genesis = genesis_block(Network::Regtest).header;
    let height = 5_000;
    let root = 4_890;
    let step_height = root + 100;
    let header = move |chain: u32, at: u32| Header {
        time: genesis.time + at,
        nonce: chain * 10_000 + at,
        ..genesis
    };
    let script = |tag: u8| ScriptBuf::from_bytes([vec![0, 20], vec![tag; 20]].concat());
    let transfer = |input: TxIn, tag, amount| Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: vec![input],
        output: vec![TxOut {
            script_pubkey: script(tag),
            value: Amount::from_sat(amount),
        }],
    };
    let coinbase = |tag| {
        transfer(
            TxIn {
                script_sig: bitcoin::script::Builder::new()
                    .push_int(i64::from(root))
                    .push_int(5)
                    .into_script(),
                ..TxIn::default()
            },
            tag,
            50_000,
        )
    };
    let root_tx = coinbase(1);
    let other_root = coinbase(4);
    let spend = |tx: &Transaction, tag, amount| {
        transfer(
            TxIn {
                previous_output: OutPoint::new(tx.compute_txid(), 0),
                ..TxIn::default()
            },
            tag,
            amount,
        )
    };
    let first = spend(&root_tx, 2, 49_000);
    let second = spend(&first, 3, 48_000);
    let candidate = OutPoint::new(second.compute_txid(), 0);
    let mut funding = spend(&second, 5, 47_000);
    funding.input[0].sequence = Sequence::ENABLE_RBF_NO_LOCKTIME;
    let locator = FundingInputLocator {
        outpoint: candidate,
        root_txid: root_tx.compute_txid(),
        root_height: u64::from(root),
        root_vout: 0,
        intended_root_block: header(1, root).block_hash(),
        opposite_root_block: header(2, root).block_hash(),
        steps: [&first, &second]
            .into_iter()
            .map(|tx| FundingAncestorLocator {
                txid: tx.compute_txid(),
                block_hash: header(1, step_height).block_hash(),
                height: u64::from(step_height),
                next_output_vout: 0,
            })
            .collect(),
    };
    let case = std::sync::Arc::new(std::sync::atomic::AtomicU8::new(0));
    let mut servers = Vec::new();
    let mut backends = Vec::new();
    for (network, chain, coinbase) in [("purity", 1, root_tx.clone()), ("bitcoin", 2, other_root)] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("tcp://{}", listener.local_addr().unwrap());
        let profile = RegtestRuntimeProfile::parse(&serde_json::to_vec(&json!({
            "profile_version":"1", "chain":network, "network":"regtest", "runtime_enabled":true,
            "decimals":"8", "max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":header(chain, 1).block_hash(),"genesis_hash":genesis.block_hash()},
        })).unwrap()).unwrap();
        backends.push(ElectrumBackend::from_runtime_profile(&endpoint, &profile).unwrap());
        let case = case.clone();
        let (first, second) = (first.clone(), second.clone());
        servers.push(thread::spawn(move || {
            for connection in listener.incoming().take(if chain == 1 {13} else {11}) {
                let mut connection = connection.unwrap();
                let mut subscriptions = 0;
                for line in BufReader::new(connection.try_clone().unwrap()).lines() {
                    let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
                    let params = &request["params"];
                    let result = match request["method"].as_str().unwrap() {
                        "server.version" => json!(["test Electrum", "1.4"]),
                        "blockchain.headers.subscribe" => {
                            subscriptions += 1;
                            let mut selected = header(chain, height);
                            if chain == 2 && subscriptions == 3 && case.load(std::sync::atomic::Ordering::Relaxed) == 5 {
                                selected.nonce += 1;
                            }
                            json!({"height":height,"hex":hex::encode(serialize(&selected))})
                        }
                        "blockchain.block.header" => {
                            let at = params[0].as_u64().unwrap() as u32;
                            assert!(matches!(at, 1) || at == root);
                            json!(hex::encode(serialize(&header(chain, at))))
                        }
                        "blockchain.block.headers" => {
                            assert_eq!(params, &json!([height - 10, 11]));
                            json!({"count":11,"hex":hex::encode((height - 10..=height).flat_map(|at| serialize(&header(chain, at))).collect::<Vec<_>>())})
                        }
                        "blockchain.transaction.id_from_pos" => {
                            assert_eq!(params, &json!([root, 0, false]));
                            json!(coinbase.compute_txid())
                        }
                        "blockchain.estimatefee" => {
                            assert_eq!(params, &json!([6]));
                            if case.load(std::sync::atomic::Ordering::Relaxed) == 3 {json!(-1)} else {json!(0.00001234)}
                        }
                        "blockchain.transaction.get" => json!(hex::encode(serialize(
                            [&coinbase, &first, &second].into_iter().find(|tx| params[0] == tx.compute_txid().to_string()).unwrap()
                        ))),
                        "blockchain.scripthash.get_history" => {
                            assert_eq!(chain, 1);
                            let hash = |tx: &Transaction| {
                                let mut bytes = sha256::Hash::hash(tx.output[0].script_pubkey.as_bytes()).to_byte_array();
                                bytes.reverse(); hex::encode(bytes)
                            };
                            if params[0] == hash(&coinbase) {
                                let observed_height = if case.load(std::sync::atomic::Ordering::Relaxed) == 2 {0} else {step_height};
                                json!([{"tx_hash":first.compute_txid(), "height":observed_height}])
                            } else {
                                assert_eq!(params[0], hash(&first));
                                json!([{"tx_hash":second.compute_txid(), "height":step_height}])
                            }
                        }
                        "blockchain.scripthash.listunspent" => {
                            assert_eq!(chain, 1);
                            match case.load(std::sync::atomic::Ordering::Relaxed) {
                                1 => json!([]),
                                4 => json!([{"tx_hash":candidate.txid,"tx_pos":candidate.vout,"height":0,"value":48000}]),
                                _ => json!([{"tx_hash":candidate.txid,"tx_pos":candidate.vout,"height":step_height,"value":48000}]),
                            }
                        }
                        method => panic!("unexpected request {method}"),
                    };
                    writeln!(connection, "{}", json!({"id":request["id"],"result":result})).unwrap();
                }
            }
        }));
    }
    let [own, other] = backends.as_slice() else {
        panic!("expected two Electrum sources")
    };
    let own_path = own
        .observe_regtest_header_path(own.bound_runtime_profile_id())
        .unwrap();
    let other_path = other
        .observe_regtest_header_path(other.bound_runtime_profile_id())
        .unwrap();
    assert!(own_path.block_hash_at(u64::from(root)).is_none());
    let policy = FundingInputPolicy {
        intended_path: &own_path,
        opposite_path: &other_path,
        min_root_height: 0,
        min_root_depth: 101,
        now_utc: own_path.tip_observation().observed_at_utc,
        max_age_seconds: 30,
    };
    let recheck = || {
        own.recheck_regtest_funding_inputs(other, &funding, std::slice::from_ref(&locator), &policy)
    };
    let verified = recheck().unwrap();
    assert_eq!(verified.prevouts(), second.output);
    assert_eq!(verified.funding_txid(), funding.compute_txid());
    assert_eq!(verified.recovery_locators(), std::slice::from_ref(&locator));
    assert_eq!(verified.verified_root_depth(), 111);
    for failure in [1, 2, 4, 5] {
        case.store(failure, std::sync::atomic::Ordering::Relaxed);
        assert!(recheck().is_err());
    }
    case.store(0, std::sync::atomic::Ordering::Relaxed);
    for mutation in 0..5 {
        let mut wrong = locator.clone();
        match mutation {
            0 => wrong.root_txid = funding.compute_txid(),
            1 => wrong.opposite_root_block = wrong.intended_root_block,
            2 => wrong.steps[0].height += 1,
            3 => wrong.steps[0].next_output_vout += 1,
            _ => wrong.steps[0].txid = funding.compute_txid(),
        }
        assert!(own
            .recheck_regtest_funding_inputs(other, &funding, &[wrong], &policy)
            .is_err());
    }
    let fee = own.estimate_fee(6, own.bound_runtime_profile_id()).unwrap();
    assert_eq!(fee.tip.tip_hash, own_path.tip_observation().tip_hash);
    assert_eq!(fee.estimate.unwrap().sat_per_kvb, 1234);
    case.store(3, std::sync::atomic::Ordering::Relaxed);
    assert!(own
        .estimate_fee(6, own.bound_runtime_profile_id())
        .unwrap()
        .estimate
        .is_none());
    for server in servers {
        server.join().unwrap();
    }
}

#[test]
fn regtest_electrum_reads_tip_window_and_requested_heights_without_syncing_headers() {
    for (chain, salt) in [("bitcoin", 100), ("purity", 200)] {
        assert_indexed_tip_and_reorg(chain, salt);
    }
}

fn assert_indexed_tip_and_reorg(chain: &str, salt: u32) {
    let genesis = genesis_block(Network::Regtest).header;
    let anchor = Header {
        prev_blockhash: genesis.block_hash(),
        time: genesis.time + 1,
        nonce: salt,
        ..genesis
    };
    let profile = RegtestRuntimeProfile::parse(&serde_json::to_vec(&json!({
        "profile_version":"1", "chain":chain, "network":"regtest", "runtime_enabled":true,
        "decimals":"8", "max_money":"2100000000000000",
        "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
        "identity":{"anchor_height":"1","anchor_hash":anchor.block_hash(),"genesis_hash":genesis.block_hash()},
    })).unwrap()).unwrap();
    let height = 5000;
    let recent: Vec<_> = (height - 10..=height)
        .map(|at| Header {
            time: genesis.time + at,
            nonce: salt + at,
            ..genesis
        })
        .collect();
    let birthday = Header {
        time: genesis.time + 17,
        ..genesis
    };
    let tip = recent.last().unwrap();
    let claimed = json!({"height":height,"hex":hex::encode(serialize(tip))});
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("tcp://{}", listener.local_addr().unwrap());
    let mock = [
        (
            "server.version",
            json!(["Atomicswap", ["1.4", "1.7"]]),
            json!(["test Electrum", "1.4"]),
        ),
        ("blockchain.headers.subscribe", json!([]), claimed.clone()),
        (
            "blockchain.block.header",
            json!([1]),
            json!(hex::encode(serialize(&anchor))),
        ),
        (
            "blockchain.block.headers",
            json!([height - 10, 11]),
            json!({"count":11,"hex":hex::encode(recent.iter().flat_map(serialize).collect::<Vec<_>>())}),
        ),
        (
            "blockchain.block.header",
            json!([17]),
            json!(hex::encode(serialize(&birthday))),
        ),
        ("blockchain.headers.subscribe", json!([]), claimed.clone()),
    ];
    let watched = ScriptBuf::from_bytes(vec![0x51]);
    let mut watched_hash = sha256::Hash::hash(watched.as_bytes()).to_byte_array();
    watched_hash.reverse();
    let same_tip = [
        mock[..4].to_vec(),
        vec![
            mock[5].clone(),
            (
                "blockchain.scripthash.get_history",
                json!([hex::encode(watched_hash)]),
                json!([]),
            ),
            mock[5].clone(),
        ],
    ]
    .concat();
    let mut replaced = recent[1..9].to_vec();
    replaced.extend((height - 1..=height + 1).map(|at| Header {
        time: genesis.time + at,
        nonce: salt + height + at,
        ..genesis
    }));
    let new_tip = replaced.last().unwrap().block_hash();
    let replacement =
        json!({"height":height+1,"hex":hex::encode(serialize(replaced.last().unwrap()))});
    let mut reorg = mock[..4].to_vec();
    reorg[1].2 = replacement.clone();
    reorg[3].1 = json!([height + 1 - 10, 11]);
    reorg[3].2["hex"] = hex::encode(replaced.iter().flat_map(serialize).collect::<Vec<_>>()).into();
    reorg.push(("blockchain.headers.subscribe", json!([]), replacement));
    let restarted = [reorg.clone(), vec![same_tip[5].clone(), reorg[4].clone()]].concat();
    let server = thread::spawn(move || {
        for queries in [mock.to_vec(), same_tip, reorg, restarted] {
            let (mut connection, _) = listener.accept().unwrap();
            connection
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut lines = BufReader::new(connection.try_clone().unwrap()).lines();
            for (method, params, result) in queries {
                let request: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
                assert_eq!(request["method"], method);
                assert_eq!(request["params"], params);
                writeln!(
                    connection,
                    "{}",
                    json!({"id":request["id"],"result":result})
                )
                .unwrap();
            }
        }
    });
    let backend = ElectrumBackend::from_runtime_profile(&endpoint, &profile).unwrap();
    let source: &dyn RegtestScriptSource = &backend;
    let path = source
        .observe_regtest_headers_at(profile.id(), &[17])
        .unwrap();
    assert_eq!(path.tip_observation().height, height as u64);
    assert_eq!(
        path.tip_observation().mtp,
        u64::from(genesis.time + height - 5)
    );
    assert_eq!(path.block_hash_at(17), Some(birthday.block_hash()));
    assert_eq!(path.block_hash_at(100), None);
    let scan = source
        .scan_confirmed_script(&watched, 17, 1, Some(&path), profile.id())
        .unwrap();
    assert_eq!(scan.next_height, u64::from(height) + 1);
    assert_eq!(scan.path.block_hash_at(17), Some(birthday.block_hash()));
    assert!(matches!(
        source.scan_confirmed_script(&watched, 17, 1, Some(&path), profile.id()),
        Err(LookupFailure::Stale)
    ));
    let restarted = source
        .scan_confirmed_script(&watched, 17, 1, None, profile.id())
        .unwrap();
    assert_eq!(
        restarted.path.block_hash_at(u64::from(height + 1)),
        Some(new_tip)
    );
    assert_ne!(
        restarted.path.block_hash_at(u64::from(height)),
        path.block_hash_at(u64::from(height))
    );
    assert_eq!(
        restarted.path.block_hash_at(u64::from(height - 2)),
        path.block_hash_at(u64::from(height - 2))
    );
    assert_eq!(restarted.next_height, u64::from(height + 2));
    server.join().unwrap();
}

#[test]
fn regtest_sdk_reads_outputs_and_spends_from_electrum_without_block_reads() {
    for (chain, anchor_delay) in [("bitcoin", 10), ("purity", 20)] {
        assert_indexed_outputs_and_spends(chain, anchor_delay);
    }
}

fn assert_indexed_outputs_and_spends(chain: &str, anchor_delay: u32) {
    let block = genesis_block(Network::Regtest);
    let genesis = block.header;
    let mut transaction = block.txdata[0].clone();
    transaction.output[0].script_pubkey =
        ScriptBuf::new_p2wsh(&bitcoin::WScriptHash::hash(b"htlc"));
    transaction.output.push(TxOut {
        value: Amount::from_sat(1_234),
        script_pubkey: transaction.output[0].script_pubkey.clone(),
    });
    let transaction = &transaction;
    let txid = transaction.compute_txid();
    let script = &transaction.output[0].script_pubkey;
    let point = OutPoint::new(txid, 0);
    let spender = Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: vec![TxIn {
            previous_output: point,
            witness: Witness::from_slice(&[[1u8]]),
            ..TxIn::default()
        }],
        output: vec![TxOut {
            value: Amount::from_sat(1000),
            script_pubkey: ScriptBuf::new(),
        }],
    };
    let spend_id = spender.compute_txid();
    let mut script_hash = sha256::Hash::hash(script.as_bytes()).to_byte_array();
    script_hash.reverse();
    let anchor = Header {
        prev_blockhash: genesis.block_hash(),
        time: genesis.time + anchor_delay,
        ..genesis
    };
    let expected_hash = anchor.block_hash().to_string();
    let profile = RegtestRuntimeProfile::parse(&serde_json::to_vec(&json!({
        "profile_version": "1", "chain": chain, "network": "regtest",
        "runtime_enabled": true, "decimals": "8", "max_money": "2100000000000000",
        "capabilities": ["bip113", "bip34", "cltv", "p2wpkh", "p2wsh", "sha256"],
        "identity": {"anchor_height":"1", "anchor_hash":expected_hash, "genesis_hash":genesis.block_hash().to_string()},
    })).unwrap()).unwrap();

    let tip = json!({"height":1,"hex":hex::encode(serialize(&anchor))});
    let open = [
        (
            "server.version",
            json!(["Atomicswap", ["1.4", "1.7"]]),
            json!(["test Electrum", "1.4"]),
        ),
        ("blockchain.headers.subscribe", json!([]), tip.clone()),
        (
            "blockchain.block.header",
            json!([1]),
            json!(hex::encode(serialize(&anchor))),
        ),
        (
            "blockchain.block.headers",
            json!([0, 2]),
            json!({"count":2,"hex":hex::encode([serialize(&genesis), serialize(&anchor)].concat())}),
        ),
        ("blockchain.headers.subscribe", json!([]), tip.clone()),
    ];
    let original = (
        "blockchain.transaction.get",
        json!([txid]),
        json!(hex::encode(serialize(transaction))),
    );
    let history = [
        (
            "blockchain.scripthash.get_history",
            json!([hex::encode(script_hash)]),
            json!([{"tx_hash":txid,"height":1},{"tx_hash":spend_id,"height":1}]),
        ),
        original.clone(),
        (
            "blockchain.transaction.get",
            json!([spend_id]),
            json!(hex::encode(serialize(&spender))),
        ),
        ("blockchain.headers.subscribe", json!([]), tip.clone()),
    ];
    let script_scan = [open.to_vec(), history.to_vec()].concat();
    let spender_scan = [open.to_vec(), vec![original.clone()], history.to_vec()].concat();
    let lookup = [
        open.to_vec(),
        vec![history[0].clone(), history[2].clone(), history[3].clone()],
    ]
    .concat();
    let unspent = (
        "blockchain.scripthash.listunspent",
        json!([hex::encode(script_hash)]),
        json!([]),
    );
    let contract = [
        open.to_vec(),
        vec![
            unspent.clone(),
            history[0].clone(),
            history[1].clone(),
            history[2].clone(),
            history[0].clone(),
            unspent,
            history[3].clone(),
        ],
    ]
    .concat();
    let funding_history = (
        history[0].0,
        history[0].1.clone(),
        json!([{"tx_hash":txid,"height":1}]),
    );
    let positive_unspent = (
        "blockchain.scripthash.listunspent",
        json!([hex::encode(script_hash)]),
        json!([{"tx_hash":txid,"tx_pos":0,"height":1,"value":transaction.output[0].value.to_sat()}]),
    );
    let unspent_contract = [
        open.to_vec(),
        vec![
            positive_unspent.clone(),
            funding_history.clone(),
            original,
            funding_history,
            positive_unspent,
            history[3].clone(),
        ],
    ]
    .concat();
    let mut submit = vec![
        open[0].clone(),
        (
            "blockchain.block.header",
            json!([1]),
            json!(hex::encode(serialize(&anchor))),
        ),
        ("blockchain.headers.subscribe", json!([]), tip.clone()),
        ("blockchain.headers.subscribe", json!([]), tip),
    ];
    submit.push((
        "blockchain.transaction.broadcast",
        json!([hex::encode(serialize(&spender))]),
        json!(spend_id),
    ));
    let mut mismatch = submit.clone();
    mismatch.last_mut().unwrap().2 = json!(txid);
    let pending = (
        history[0].0,
        history[0].1.clone(),
        json!([{"tx_hash":txid,"height":1},{"tx_hash":spend_id,"height":0}]),
    );
    let pending_lookup = [
        open.to_vec(),
        vec![
            pending.clone(),
            history[2].clone(),
            pending.clone(),
            history[2].clone(),
            history[3].clone(),
        ],
    ]
    .concat();
    let missing = (history[0].0, history[0].1.clone(), json!([]));
    let missing_lookup = [
        open.to_vec(),
        vec![missing.clone(), missing, history[3].clone()],
    ]
    .concat();
    let pool = [
        open.to_vec(),
        vec![
            pending.clone(),
            history[2].clone(),
            pending.clone(),
            history[2].clone(),
            history[3].clone(),
        ],
    ]
    .concat();
    let mut other_witness = spender.clone();
    other_witness.input[0].witness = Witness::from_slice(&[[2u8]]);
    let mut changed_pool = pool.clone();
    changed_pool.pop();
    changed_pool.last_mut().unwrap().2 = json!(hex::encode(serialize(&other_witness)));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("tcp://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        for products in [
            script_scan,
            spender_scan.clone(),
            spender_scan,
            submit,
            mismatch,
            lookup,
            pending_lookup,
            missing_lookup,
            contract.clone(),
            unspent_contract.clone(),
            unspent_contract.clone(),
            unspent_contract,
            contract,
            pool,
            changed_pool,
        ] {
            let (mut connection, _) = listener.accept().unwrap();
            let mut requests = BufReader::new(connection.try_clone().unwrap()).lines();
            for (method, params, result) in products {
                let request: Value =
                    serde_json::from_str(&requests.next().unwrap().unwrap()).unwrap();
                assert_eq!(request["method"], method);
                assert_eq!(request["params"], params);
                writeln!(
                    connection,
                    "{}",
                    json!({"id":request["id"],"result":result})
                )
                .unwrap();
            }
        }
    });
    let backend = ElectrumBackend::from_runtime_profile(&endpoint, &profile).unwrap();
    let source: &dyn RegtestScriptSource = &backend;
    assert!(matches!(
        source.observe_regtest_header_path("wrong"),
        Err(LookupFailure::WrongChain)
    ));
    let observation = source
        .scan_confirmed_script(script, 1, 128, None, profile.id())
        .unwrap();
    let path = observation.path;
    let tip = path.tip_observation();
    assert_eq!(tip.tip_hash, expected_hash);
    assert_eq!(tip.profile, profile.id());
    assert_eq!(tip.source, ObservationSource::Electrum);
    assert_eq!(tip.mtp, u64::from(anchor.time));
    assert_eq!(path.block_hash_at(0), Some(genesis.block_hash()));
    assert_eq!(path.block_hash_at(1), Some(anchor.block_hash()));
    assert_eq!(observation.next_height, 2);
    assert_eq!(observation.matches.len(), 2);
    assert_eq!(observation.matches[0].outpoint, point);
    assert_eq!(observation.matches[0].inclusion.confirmations, 1);

    let spent = source
        .scan_confirmed_spends(point, 1, 128, Some(&path), profile.id())
        .unwrap();
    assert_eq!(spent.next_height, 2);
    assert_eq!(spent.matches.len(), 1);
    assert_eq!(spent.matches[0].inclusion.txid, spend_id);
    assert_eq!(spent.matches[0].inclusion.block_hash, anchor.block_hash());
    assert_eq!(spent.matches[0].inclusion.confirmations, 1);
    assert_eq!(spent.matches[0].spending.transaction.transaction, spender);
    assert!(source
        .scan_confirmed_spends(OutPoint::new(txid, 1), 1, 128, Some(&path), profile.id())
        .unwrap()
        .matches
        .is_empty());
    assert!(matches!(
        source.scan_confirmed_spends(point, 1, 0, Some(&path), profile.id()),
        Err(LookupFailure::Unavailable)
    ));
    let mut unsigned = spender.clone();
    unsigned.input[0].witness.clear();
    assert!(matches!(
        backend.broadcast_signed(&unsigned, tip, |_, _| panic!(
            "unsigned submission persisted"
        )),
        Err(Error::Response)
    ));
    let persist = |txid, wtxid| {
        assert_eq!(txid, spend_id);
        assert_eq!(wtxid, spender.compute_wtxid());
        Ok(())
    };
    assert!(
        matches!(backend.broadcast_signed(&spender, tip, persist).unwrap(), BroadcastOutcome::Accepted {txid} if txid == spend_id)
    );
    assert!(
        matches!(backend.broadcast_signed(&spender, tip, persist).unwrap(), BroadcastOutcome::Unknown {txid} if txid == spend_id)
    );
    let recovered = backend
        .observe_script_transaction(spend_id, script)
        .unwrap();
    assert!(
        matches!(recovered.state, TransactionPollState::Confirmed {observation, inclusion}
        if inclusion.height == 1 && observation.transaction == spender)
    );
    let pending = backend
        .observe_script_transaction(spend_id, script)
        .unwrap();
    assert!(
        matches!(pending.state, TransactionPollState::Mempool(observation) if observation.transaction == spender)
    );
    let missing = backend
        .observe_script_transaction(spend_id, script)
        .unwrap();
    assert!(matches!(missing.state, TransactionPollState::NotFound));
    let observed = backend.observe_script_outpoint(point, script).unwrap();
    assert_eq!(observed.funding.unwrap().transaction.compute_txid(), txid);
    assert_eq!(observed.spender.unwrap().transaction.transaction, spender);
    assert!(!observed.available);
    let output = &transaction.output[0];
    let witness = transaction.compute_wtxid();
    let (indexed_path, proven) = backend
        .observe_confirmed_htlc_output(point, witness, output, 1, 30)
        .unwrap();
    assert_eq!(proven.outpoint(), point);
    assert_eq!(proven.output(), output);
    assert_eq!(proven.inclusion().block_hash, anchor.block_hash());
    assert_eq!(
        indexed_path.tip_observation().source,
        ObservationSource::Electrum
    );
    assert!(backend
        .observe_confirmed_htlc_output(point, spender.compute_wtxid(), output, 1, 30)
        .is_err());
    assert!(backend
        .observe_confirmed_htlc_output(point, witness, output, 2, 30)
        .is_err());
    assert!(backend
        .observe_confirmed_htlc_output(point, witness, output, 1, 30)
        .is_err());
    let pool = backend.observe_script_mempool(script).unwrap();
    assert_eq!(pool.tip.tip_hash, expected_hash);
    assert_eq!(pool.transactions, vec![spender]);
    assert!(matches!(
        backend.observe_script_mempool(script),
        Err(LookupFailure::Stale)
    ));
    server.join().unwrap();
}

#[test]
fn outpoint_observation_downloads_only_transactions_that_can_spend_it() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    let genesis = genesis_block(Network::Regtest).header;
    let anchor = Header {
        prev_blockhash: genesis.block_hash(),
        time: genesis.time + 10,
        ..genesis
    };
    let profile = RegtestRuntimeProfile::parse(&serde_json::to_vec(&json!({
        "profile_version": "1", "chain": "bitcoin", "network": "regtest",
        "runtime_enabled": true, "decimals": "8", "max_money": "2100000000000000",
        "capabilities": ["bip113", "bip34", "cltv", "p2wpkh", "p2wsh", "sha256"],
        "identity": {"anchor_height":"1", "anchor_hash":anchor.block_hash(), "genesis_hash":genesis.block_hash()},
    })).unwrap()).unwrap();
    let script = ScriptBuf::new_p2wsh(&bitcoin::WScriptHash::hash(b"htlc"));
    let pay = |input: OutPoint, witness: &[u8], outputs: Vec<TxOut>| Transaction {
        version: Version::TWO,
        lock_time: LockTime::ZERO,
        input: vec![TxIn {
            previous_output: input,
            witness: Witness::from_slice(&[witness]),
            ..TxIn::default()
        }],
        output: outputs,
    };
    let to_script = |value| TxOut {
        value: Amount::from_sat(value),
        script_pubkey: script.clone(),
    };
    let foreign = |tag: u32| {
        OutPoint::new(
            bitcoin::Txid::from_byte_array(sha256::Hash::hash(&tag.to_le_bytes()).to_byte_array()),
            0,
        )
    };
    let funding = pay(foreign(0), &[1], vec![to_script(50_000)]);
    let point = OutPoint::new(funding.compute_txid(), 0);
    let dust: Vec<_> = (1..=300)
        .map(|tag| pay(foreign(tag), &[1], vec![to_script(330)]))
        .collect();
    // The spender also pays dust back to the script, so it is listed as unspent.
    let spender = pay(
        point,
        &[2],
        vec![
            TxOut {
                value: Amount::from_sat(40_000),
                script_pubkey: ScriptBuf::new(),
            },
            to_script(330),
        ],
    );
    let sibling_spend = pay(
        OutPoint::new(dust[0].compute_txid(), 0),
        &[3],
        vec![TxOut {
            value: Amount::from_sat(300),
            script_pubkey: ScriptBuf::new(),
        }],
    );
    let transactions: std::collections::HashMap<_, _> = dust
        .iter()
        .chain([&funding, &spender, &sibling_spend])
        .map(|tx| (tx.compute_txid().to_string(), tx.clone()))
        .collect();
    let case = Arc::new(AtomicUsize::new(0));
    let fetched = Arc::new(AtomicUsize::new(0));
    let listed = Arc::new(AtomicUsize::new(0));
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("tcp://{}", listener.local_addr().unwrap());
    {
        let (case, fetched, listed) = (case.clone(), fetched.clone(), listed.clone());
        let (funding, spender, dust, sibling_spend) = (
            funding.clone(),
            spender.clone(),
            dust.clone(),
            sibling_spend.clone(),
        );
        thread::spawn(move || {
            for connection in listener.incoming() {
                let mut connection = connection.unwrap();
                for line in BufReader::new(connection.try_clone().unwrap()).lines() {
                    let Ok(line) = line else { break };
                    let request: Value = serde_json::from_str(&line).unwrap();
                    let params = &request["params"];
                    let unspent = |tx: &Transaction, vout: u32, value: u64| json!({"tx_hash":tx.compute_txid(),"tx_pos":vout,"height":1,"value":value});
                    let mut dust_rows: Vec<_> = dust.iter().map(|tx| unspent(tx, 0, 330)).collect();
                    let mut history: Vec<_> = [&funding]
                        .into_iter()
                        .chain(&dust)
                        .map(|tx| json!({"tx_hash":tx.compute_txid(),"height":1}))
                        .collect();
                    let result = match request["method"].as_str().unwrap() {
                        "server.version" => json!(["test Electrum", "1.4"]),
                        "blockchain.headers.subscribe" => {
                            json!({"height":1,"hex":hex::encode(serialize(&anchor))})
                        }
                        "blockchain.block.header" => json!(hex::encode(serialize(&anchor))),
                        "blockchain.block.headers" => {
                            json!({"count":2,"hex":hex::encode([serialize(&genesis), serialize(&anchor)].concat())})
                        }
                        "blockchain.transaction.get" => {
                            fetched.fetch_add(1, Ordering::Relaxed);
                            json!(hex::encode(serialize(
                                &transactions[params[0].as_str().unwrap()]
                            )))
                        }
                        "blockchain.scripthash.get_history" => match case.load(Ordering::Relaxed) {
                            0 => json!(history),
                            1 => {
                                history.push(json!({"tx_hash":spender.compute_txid(),"height":1}));
                                json!(history)
                            }
                            2 => {
                                history.push(
                                    json!({"tx_hash":sibling_spend.compute_txid(),"height":0}),
                                );
                                json!(history)
                            }
                            _ => json!((0..50_001u32)
                                .map(|tag| json!({"tx_hash":foreign(tag).txid,"height":1}))
                                .collect::<Vec<_>>()),
                        },
                        "blockchain.scripthash.listunspent" => match case.load(Ordering::Relaxed) {
                            0 => {
                                dust_rows.push(unspent(&funding, 0, 50_000));
                                json!(dust_rows)
                            }
                            1 => {
                                dust_rows.push(unspent(&spender, 1, 330));
                                json!(dust_rows)
                            }
                            // A sibling output is spent after the first unspent read.
                            2 => {
                                if listed.fetch_add(1, Ordering::Relaxed) > 0 {
                                    dust_rows.remove(0);
                                }
                                dust_rows.push(unspent(&funding, 0, 50_000));
                                json!(dust_rows)
                            }
                            _ => json!([]),
                        },
                        method => panic!("unexpected request {method}"),
                    };
                    writeln!(
                        connection,
                        "{}",
                        json!({"id":request["id"],"result":result})
                    )
                    .unwrap();
                }
            }
        });
    }
    let backend = ElectrumBackend::from_runtime_profile(&endpoint, &profile).unwrap();

    let unspent = backend.observe_script_outpoint(point, &script).unwrap();
    assert!(unspent.available);
    assert_eq!(unspent.funding.unwrap().transaction, funding);
    assert!(unspent.spender.is_none());
    assert_eq!(fetched.swap(0, Ordering::Relaxed), 1);

    case.store(1, Ordering::Relaxed);
    let spent = backend.observe_script_outpoint(point, &script).unwrap();
    assert!(!spent.available);
    assert_eq!(spent.spender.unwrap().transaction.transaction, spender);

    case.store(2, Ordering::Relaxed);
    assert!(matches!(
        backend.observe_script_outpoint(point, &script),
        Err(LookupFailure::Stale)
    ));

    case.store(3, Ordering::Relaxed);
    assert!(matches!(
        backend.observe_script_outpoint(point, &script),
        Err(LookupFailure::HistoryTooLarge)
    ));
}
