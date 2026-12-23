use purity_chain_backends::AccessRequest;
#[test]
fn access_request_deserializer_accepts_only_the_electrum_wire_operations() {
    let hash = "11".repeat(32);
    for request in [
        serde_json::json!({"op":"block","hash":hash}),
        serde_json::json!({"op":"header","hash":hash}),
        serde_json::json!({"op":"mempool_snapshot"}),
        serde_json::json!({"op":"funding_preflight","raw":"00","fee_sat":"1","blocks":"1"}),
        serde_json::json!({"op":"broadcast","raw":"00"}),
        serde_json::json!({"op":"tip","method":"dumpwallet"}),
        serde_json::json!({"op":"sendtoaddress","address":"x"}),
        serde_json::json!({"op":"electrum_fee","blocks":1,"expected_tip_hash":hash}),
        serde_json::json!({"op":"electrum_fee","blocks":"1","expected_tip_hash":hash,"raw":"00"}),
        serde_json::json!({"op":"electrum_script_transaction","script_pubkey":"51","txid":hash,"expected_tip_hash":hash,"raw":"00"}),
    ] {
        assert!(
            serde_json::from_value::<AccessRequest>(request.clone()).is_err(),
            "{request}"
        );
    }
    assert!(serde_json::from_value::<AccessRequest>(
        serde_json::json!({"op":"electrum_script_transaction","script_pubkey":"51",
        "txid":hash,"expected_tip_hash":hash})
    )
    .is_ok());
}

#[test]
fn regtest_electrum_access_indexes_transactions_without_rpc_or_block_downloads() {
    use bitcoin::{
        absolute::LockTime,
        block::Header,
        blockdata::constants::genesis_block,
        consensus::serialize,
        hashes::{sha256, Hash},
        script::Builder,
        secp256k1::{Message, PublicKey as SecpPublicKey, Secp256k1, SecretKey},
        sighash::SighashCache,
        transaction::Version,
        Amount, EcdsaSighashType, Network, PublicKey, ScriptBuf, Sequence, Transaction, TxIn,
        TxOut, Witness,
    };
    use serde_json::{json, Value};
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        process::{Command, Stdio},
        thread,
    };

    let genesis_block = genesis_block(Network::Regtest);
    let genesis = genesis_block.header;
    let mut transaction = genesis_block.txdata[0].clone();
    transaction.input[0].script_sig = Builder::new().push_int(5000).push_int(1).into_script();
    let txid = transaction.compute_txid();
    let transaction_hex = hex::encode(serialize(&transaction));
    let mut candidate = transaction.clone();
    candidate.input[0].previous_output = bitcoin::OutPoint::new(txid, 0);
    candidate.input[0].script_sig = bitcoin::ScriptBuf::new();
    candidate.input[0].witness = bitcoin::Witness::from_slice(&[vec![1], vec![2; 33]]);
    let secp = Secp256k1::new();
    let refund_secret = SecretKey::from_slice(&[3; 32]).unwrap();
    let refund_key = PublicKey::new(SecpPublicKey::from_secret_key(&secp, &refund_secret));
    let redeem_secret = SecretKey::from_slice(&[4; 32]).unwrap();
    let redeem_key = PublicKey::new(SecpPublicKey::from_secret_key(&secp, &redeem_secret));
    let preimage = [5; 32];
    let locktime = genesis.time + 4000;
    let htlc = purity_swap::Htlc::new(
        sha256::Hash::hash(&preimage).to_byte_array(),
        redeem_key,
        refund_key,
        locktime,
    )
    .unwrap();
    candidate.output[0].script_pubkey = htlc.script_pubkey();
    let candidate_id = candidate.compute_txid();
    let candidate_wtxid = candidate.compute_wtxid();
    let candidate_hex = hex::encode(serialize(&candidate));
    let fee = 1_000;
    let prevout = &candidate.output[0];
    let mut refund = Transaction {
        version: Version::TWO,
        lock_time: LockTime::from_time(locktime).unwrap(),
        input: vec![TxIn {
            previous_output: bitcoin::OutPoint::new(candidate_id, 0),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(prevout.value.to_sat() - fee),
            script_pubkey: ScriptBuf::new_p2wpkh(&refund_key.wpubkey_hash().unwrap()),
        }],
    };
    let digest = SighashCache::new(&refund)
        .p2wsh_signature_hash(0, &htlc.script(), prevout.value, EcdsaSighashType::All)
        .unwrap();
    let signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
        &Message::from_digest(digest.to_byte_array()),
        &refund_secret,
    ));
    refund.input[0].witness =
        Witness::from_slice(&[signature.to_vec(), Vec::new(), htlc.script().into_bytes()]);
    let refund_id = refund.compute_txid();
    let refund_hex = hex::encode(serialize(&refund));
    let mut redeem = refund.clone();
    redeem.lock_time = LockTime::ZERO;
    redeem.output[0].script_pubkey = ScriptBuf::new_p2wpkh(&redeem_key.wpubkey_hash().unwrap());
    let digest = SighashCache::new(&redeem)
        .p2wsh_signature_hash(0, &htlc.script(), prevout.value, EcdsaSighashType::All)
        .unwrap();
    let signature = bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
        &Message::from_digest(digest.to_byte_array()),
        &redeem_secret,
    ));
    redeem.input[0].witness = Witness::from_slice(&[
        signature.to_vec(),
        preimage.to_vec(),
        vec![1],
        htlc.script().into_bytes(),
    ]);
    let redeem_id = redeem.compute_txid();
    let redeem_hex = hex::encode(serialize(&redeem));
    let mut contract_key = sha256::Hash::hash(prevout.script_pubkey.as_bytes()).to_byte_array();
    contract_key.reverse();
    let contract_key = hex::encode(contract_key);
    let contract_script = hex::encode(prevout.script_pubkey.as_bytes());
    let script = &transaction.output[0].script_pubkey;
    let script_hex = hex::encode(script.as_bytes());
    let mut history_key = sha256::Hash::hash(script.as_bytes()).to_byte_array();
    history_key.reverse();
    let anchor = Header {
        prev_blockhash: genesis.block_hash(),
        time: genesis.time + 1,
        ..genesis
    };
    let tip = Header {
        time: genesis.time + 5000,
        ..genesis
    };
    let root = tempfile::tempdir().unwrap();
    let profile_path = root.path().join("chain.json");
    let profile = serde_json::to_vec(&json!({
        "profile_version":"1", "chain":"bitcoin", "network":"regtest", "runtime_enabled":true,
        "decimals":"8", "max_money":"2100000000000000",
        "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
        "identity":{"anchor_height":"1","anchor_hash":anchor.block_hash(),"genesis_hash":genesis.block_hash()},
    })).unwrap();
    std::fs::write(&profile_path, &profile).unwrap();
    let profile = purity_chain_backends::RegtestRuntimeProfile::parse(&profile).unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut server = Command::new(env!("CARGO_BIN_EXE_purity-chain-access"))
        .env_remove("PURITY_NODE_URL")
        .env_remove("PURITY_NODE_COOKIE")
        .env_remove("PURITY_ACCESS_SIGNET_CHAIN")
        .env(
            "PURITY_ELECTRUM_URL",
            format!("tcp://{}", listener.local_addr().unwrap()),
        )
        .env("PURITY_RUNTIME_PROFILE_PATH", profile_path)
        .env("PURITY_ACCESS_ORIGINS", "http://127.0.0.1:8080")
        .env("PURITY_ACCESS_BIND", "127.0.0.1:0")
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stderr = BufReader::new(server.stderr.take().unwrap());
    let mut line = String::new();
    stderr.read_line(&mut line).unwrap();
    let Some(addr) = line.trim().strip_prefix("chain access listening ") else {
        let _ = server.kill();
        server.wait().unwrap();
        panic!("Electrum access failed to start: {line}");
    };
    let claimed_tip = json!({"height":5000,"hex":hex::encode(serialize(&tip))});
    let open = [
        (
            "server.version",
            json!(["Atomicswap", ["1.4", "1.7"]]),
            json!(["test Electrum", "1.4"]),
        ),
        (
            "blockchain.block.header",
            json!([1]),
            json!(hex::encode(serialize(&anchor))),
        ),
        ("blockchain.headers.subscribe", json!([]), claimed_tip),
    ];
    let headers: Vec<_> = (4990..=5000)
        .flat_map(|height| {
            serialize(&Header {
                time: genesis.time + height,
                ..genesis
            })
        })
        .collect();
    let history_queries = vec![
        open[0].clone(),
        open[2].clone(),
        open[1].clone(),
        (
            "blockchain.block.headers",
            json!([4990, 11]),
            json!({"count":11,"hex":hex::encode(headers)}),
        ),
        open[2].clone(),
        (
            "blockchain.scripthash.get_history",
            json!([hex::encode(history_key)]),
            json!([{"tx_hash":txid,"height":5000}]),
        ),
        (
            "blockchain.transaction.get",
            json!([txid]),
            json!(transaction_hex),
        ),
        open[2].clone(),
    ];
    let unspent = (
        "blockchain.scripthash.listunspent",
        json!([hex::encode(history_key)]),
        json!([{"tx_hash":txid,"tx_pos":0,"height":5000,"value":transaction.output[0].value.to_sat()}]),
    );
    let outpoint_queries = [
        history_queries[..5].to_vec(),
        vec![
            unspent.clone(),
            history_queries[5].clone(),
            history_queries[6].clone(),
            history_queries[5].clone(),
            unspent,
            open[2].clone(),
        ],
    ]
    .concat();
    let expected_broadcast = candidate_hex.clone();
    let expected_refund = refund_hex.clone();
    let expected_redeem = redeem_hex.clone();
    let pending_redeem = redeem_hex.clone();
    let indexed_candidate = candidate_hex.clone();
    let funding_amount = prevout.value.to_sat();
    let peer = thread::spawn(move || {
        let positions_queries = history_queries[..5].to_vec();
        let coinbase_queries = [
            positions_queries.clone(),
            vec![
                (
                    "blockchain.transaction.id_from_pos",
                    json!([5000, 0, false]),
                    json!(txid),
                ),
                history_queries[6].clone(),
                open[2].clone(),
            ],
        ]
        .concat();
        let fee_queries = [
            positions_queries.clone(),
            vec![
                ("blockchain.estimatefee", json!([2]), json!(0.00001)),
                open[2].clone(),
            ],
        ]
        .concat();
        let transaction_queries = [
            positions_queries.clone(),
            vec![
                (
                    "blockchain.transaction.get_merkle",
                    json!([txid, 5000]),
                    json!({"block_height":5000,"pos":0,"merkle":[]}),
                ),
                history_queries[6].clone(),
                open[2].clone(),
            ],
        ]
        .concat();
        let broadcast = [
            open.to_vec(),
            vec![
                open[2].clone(),
                (
                    "blockchain.transaction.broadcast",
                    json!([expected_broadcast]),
                    json!(candidate_id),
                ),
            ],
        ]
        .concat();
        let contract_history = (
            "blockchain.scripthash.get_history",
            json!([contract_key]),
            json!([{"tx_hash":candidate_id,"height":5000}]),
        );
        let contract_unspent = (
            "blockchain.scripthash.listunspent",
            json!([contract_key]),
            json!([{"tx_hash":candidate_id,"tx_pos":0,"height":5000,"value":funding_amount}]),
        );
        let refund_outpoint_queries = [
            positions_queries.clone(),
            vec![
                contract_unspent.clone(),
                contract_history.clone(),
                (
                    "blockchain.transaction.get",
                    json!([candidate_id]),
                    json!(indexed_candidate),
                ),
                contract_history,
                contract_unspent,
                open[2].clone(),
            ],
        ]
        .concat();
        let refund_broadcast = [
            open.to_vec(),
            vec![
                open[2].clone(),
                (
                    "blockchain.transaction.broadcast",
                    json!([expected_refund]),
                    json!(refund_id),
                ),
            ],
        ]
        .concat();
        let redeem_broadcast = [
            open.to_vec(),
            vec![
                open[2].clone(),
                (
                    "blockchain.transaction.broadcast",
                    json!([expected_redeem]),
                    json!(redeem_id),
                ),
            ],
        ]
        .concat();
        let pending_history = (
            "blockchain.scripthash.get_history",
            json!([contract_key]),
            json!([{"tx_hash":candidate_id,"height":5000},{"tx_hash":redeem_id,"height":0}]),
        );
        let pending_tx = (
            "blockchain.transaction.get",
            json!([redeem_id]),
            json!(pending_redeem),
        );
        let pool_queries = [
            positions_queries.clone(),
            vec![
                pending_history.clone(),
                pending_tx.clone(),
                pending_history,
                pending_tx,
                open[2].clone(),
            ],
        ]
        .concat();
        let lookup_queries = [positions_queries.clone(), history_queries[5..].to_vec()].concat();
        for queries in [
            open.to_vec(),
            history_queries,
            outpoint_queries,
            positions_queries.clone(),
            coinbase_queries,
            transaction_queries,
            fee_queries,
            positions_queries,
            broadcast,
            refund_outpoint_queries.clone(),
            refund_broadcast,
            refund_outpoint_queries,
            redeem_broadcast,
            pool_queries,
            lookup_queries,
        ] {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(std::time::Duration::from_secs(5)))
                .unwrap();
            let mut lines = BufReader::new(socket.try_clone().unwrap()).lines();
            for (method, parameters, value) in queries {
                let request: Value = serde_json::from_str(&lines.next().unwrap().unwrap()).unwrap();
                assert_eq!(request["method"], method);
                assert_eq!(request["params"], parameters);
                writeln!(socket, "{}", json!({"id":request["id"],"result":value})).unwrap();
            }
        }
    });
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .unwrap();
    let send = |value: Value| {
        client
            .post(format!("http://{addr}/v1/query"))
            .header("origin", "http://127.0.0.1:8080")
            .json(&value)
            .send()
    };
    let response = send(json!({"op":"tip"}));
    let history_response = send(
        json!({"op":"electrum_script_history", "script_pubkey":script_hex,
        "from_height":"1", "expected_tip_hash":tip.block_hash()}),
    );
    let outpoint_response = send(json!({"op":"electrum_outpoint", "script_pubkey":script_hex,
        "txid":txid,"vout":"0", "expected_tip_hash":tip.block_hash()}));
    let positions_response = send(
        json!({"op":"electrum_positions", "heights":["1","5000"], "expected_tip_hash":tip.block_hash()}),
    );
    let coinbase_response = send(
        json!({"op":"electrum_coinbase", "height":"5000", "expected_tip_hash":tip.block_hash()}),
    );
    let transaction_response = send(
        json!({"op":"electrum_transaction","height":"5000","txid":txid,"expected_tip_hash":tip.block_hash()}),
    );
    let fee_response =
        send(json!({"op":"electrum_fee","blocks":"2","expected_tip_hash":tip.block_hash()}));
    let wrong_witness = send(
        json!({"op":"electrum_funding_broadcast","raw":candidate_hex,
        "txid":candidate_id,"wtxid":transaction.compute_wtxid(),"expected_tip_hash":tip.block_hash()}),
    );
    let broadcast_response = send(
        json!({"op":"electrum_funding_broadcast","raw":candidate_hex,
        "txid":candidate_id,"wtxid":candidate_wtxid,"expected_tip_hash":tip.block_hash()}),
    );
    let wrong_refund = send(json!({"op":"electrum_refund_broadcast","raw":refund_hex,
        "txid":refund_id,"wtxid":candidate_wtxid,"fee_sat":fee.to_string(),"expected_tip_hash":tip.block_hash()}));
    let refund_response = send(json!({"op":"electrum_refund_broadcast","raw":refund_hex,
        "txid":refund_id,"wtxid":refund.compute_wtxid(),"fee_sat":fee.to_string(),"expected_tip_hash":tip.block_hash()}));
    let wrong_branch = send(json!({"op":"electrum_redeem_broadcast","raw":refund_hex,
        "txid":refund_id,"wtxid":refund.compute_wtxid(),"fee_sat":fee.to_string(),"expected_tip_hash":tip.block_hash()}));
    let redeem_response = send(json!({"op":"electrum_redeem_broadcast","raw":redeem_hex,
        "txid":redeem_id,"wtxid":redeem.compute_wtxid(),"fee_sat":fee.to_string(),"expected_tip_hash":tip.block_hash()}));
    let recovery_pool = send(
        json!({"op":"electrum_script_mempool","script_pubkey":contract_script,"expected_tip_hash":tip.block_hash()}),
    );
    let recovery_lookup = send(
        json!({"op":"electrum_script_transaction","script_pubkey":script_hex,
        "txid":txid,"expected_tip_hash":tip.block_hash()}),
    );
    let malformed_lookup = send(
        json!({"op":"electrum_script_transaction","script_pubkey":script_hex,
        "txid":txid,"expected_tip_hash":tip.block_hash(),"raw":transaction_hex}),
    );
    let block = send(json!({"op":"block","hash":tip.block_hash()}));
    server.kill().unwrap();
    server.wait().unwrap();
    let result: Value = response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        result,
        json!({"version":"experimental-1","network":"regtest","profile":profile.id(),
        "result":{"chain":"regtest","source":"electrum","bestblockhash":tip.block_hash(),"blocks":5000}})
    );
    assert_eq!(block.unwrap().status(), reqwest::StatusCode::BAD_REQUEST);
    assert!(wrong_witness.unwrap().status().is_client_error());
    assert!(wrong_refund.unwrap().status().is_client_error());
    assert_eq!(
        malformed_lookup.unwrap().status(),
        reqwest::StatusCode::BAD_REQUEST
    );
    let pool: Value = recovery_pool
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        pool["result"]["format"],
        "regtest-electrum-script-mempool-v1"
    );
    assert_eq!(
        pool["result"]["transactions"],
        json!([{"txid":redeem_id,"wtxid":redeem.compute_wtxid(),
        "tx_hex":redeem_hex,"location":{"status":"mempool"}}])
    );
    let reconciled: Value = recovery_lookup
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        reconciled["result"]["format"],
        "regtest-electrum-script-transaction-v1"
    );
    assert_eq!(reconciled["result"]["transaction"]["txid"], json!(txid));
    assert_eq!(
        reconciled["result"]["transaction"]["location"],
        json!({"status":"confirmed",
        "block_hash":tip.block_hash(),"height":"5000","confirmations":"1"})
    );
    let located: Value = transaction_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        located["result"]["transaction"]["location"],
        json!({"status":"confirmed","block_hash":tip.block_hash(),"height":"5000","confirmations":"1"})
    );
    assert!(wrong_branch.unwrap().status().is_client_error());
    let receipt: Value = redeem_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        receipt["result"],
        json!({"state":"accepted","txid":redeem_id})
    );
    let receipt: Value = refund_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        receipt["result"],
        json!({"state":"accepted","txid":refund_id})
    );
    let fee: Value = fee_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        fee["result"]["estimate"],
        json!({"blocks":"2","sat_per_kvb":"1000"})
    );
    let broadcast: Value = broadcast_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        broadcast["result"],
        json!({"state":"accepted","txid":candidate_id})
    );
    let history: Value = history_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(history["profile"], profile.id());
    assert_eq!(history["result"]["tip"]["hash"], json!(tip.block_hash()));
    assert_eq!(history["result"]["next_height"], "5001");
    assert_eq!(
        history["result"]["transactions"],
        json!([{"txid":txid,"height":"5000",
        "block_hash":tip.block_hash(),"tx_hex":transaction_hex}])
    );
    let outpoint: Value = outpoint_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(outpoint["profile"], profile.id());
    assert_eq!(outpoint["result"]["available"], true);
    assert_eq!(outpoint["result"]["spender"], Value::Null);
    assert_eq!(outpoint["result"]["funding"]["txid"], json!(txid));
    assert_eq!(
        outpoint["result"]["funding"]["location"],
        json!({"status":"confirmed",
        "block_hash":tip.block_hash(),"height":"5000","confirmations":"1"})
    );
    let positions: Value = positions_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        json!({"tip_hash":positions["result"]["tip_hash"],"tip_height":positions["result"]["tip_height"],"positions":positions["result"]["positions"]}),
        json!({"tip_hash":tip.block_hash(),"tip_height":"5000","positions":[
            {"height":"1","block_hash":anchor.block_hash()},
            {"height":"5000","block_hash":tip.block_hash()}
        ]})
    );
    for field in ["hash", "height", "mtp", "block_time", "chainwork"] {
        assert_eq!(
            positions["result"]["tip"][field],
            history["result"]["tip"][field]
        );
    }
    let coinbase: Value = coinbase_response
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(coinbase["result"]["transaction"]["txid"], json!(txid));
    assert_eq!(
        coinbase["result"]["transaction"]["location"],
        json!({"status":"confirmed",
        "block_hash":tip.block_hash(),"height":"5000","confirmations":"1"})
    );
    peer.join().unwrap();
}

#[test]
fn chain_access_closes_a_connection_that_never_sends_a_request() {
    use std::{
        io::{BufRead, BufReader, Read},
        net::TcpStream,
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    let root = tempfile::tempdir().unwrap();
    let profile_path = root.path().join("chain.json");
    let genesis = bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).header;
    let anchor = bitcoin::block::Header {
        prev_blockhash: genesis.block_hash(),
        time: genesis.time + 1,
        ..genesis
    };
    std::fs::write(
        &profile_path,
        serde_json::to_vec(&serde_json::json!({
            "profile_version":"1", "chain":"bitcoin", "network":"regtest", "runtime_enabled":true,
            "decimals":"8", "max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":anchor.block_hash(),"genesis_hash":genesis.block_hash()},
        }))
        .unwrap(),
    )
    .unwrap();
    let mut server = Command::new(env!("CARGO_BIN_EXE_purity-chain-access"))
        .env_remove("PURITY_ACCESS_SIGNET_CHAIN")
        .env("PURITY_ELECTRUM_URL", "tcp://127.0.0.1:9")
        .env("PURITY_RUNTIME_PROFILE_PATH", profile_path)
        .env("PURITY_ACCESS_BIND", "127.0.0.1:0")
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(server.stderr.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let address = line
        .trim()
        .strip_prefix("chain access listening ")
        .expect(&line);
    let mut idle = TcpStream::connect(address).unwrap();
    idle.set_read_timeout(Some(Duration::from_secs(15)))
        .unwrap();
    let started = Instant::now();
    let closed = match idle.read(&mut [0u8; 1]) {
        Ok(0) => true,
        Ok(_) => false,
        Err(error) => error.kind() == std::io::ErrorKind::ConnectionReset,
    };
    server.kill().unwrap();
    server.wait().unwrap();
    assert!(closed, "the idle connection stayed open");
    assert!(started.elapsed() < Duration::from_secs(12));
}
