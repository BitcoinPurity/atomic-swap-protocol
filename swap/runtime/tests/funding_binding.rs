use bitcoin::{
    absolute,
    blockdata::constants::genesis_block,
    consensus::{deserialize, serialize},
    hashes::Hash,
    pow::Work,
    script::Builder,
    secp256k1::{Secp256k1, SecretKey},
    transaction, Amount, Block, BlockHash, Network, OutPoint, PublicKey, ScriptBuf, Sequence,
    Transaction, TxIn, TxOut, Witness,
};
use purity_chain_backends::test_fixtures::{confirmed_htlc, isolated_input, path as fixture_path};
use purity_chain_backends::{
    check_regtest_funding_inputs, CoreCapabilities, FundingInputPolicy, HistoryMode,
    ObservationSource, RbfPolicy, RegtestHeaderPath, SpendingObservation, TipObservation,
    TransactionLocation, TransactionObservation, UtxoObservation,
};
use purity_swap::{
    evaluate_reveal, sign_funding_cancel, sign_htlc_spend, validate_signed_agreement,
    ApprovedAssetLimits, CancelIntent, CancelSignRequest, ChainEvidence, ChainRisk, RevealPolicy,
};
use purity_swap_runtime::{
    advance_regtest_cancel_refund_recovery, advance_regtest_cancel_refund_recovery_with_reprice,
    advance_regtest_funding_cancel_agent, advance_regtest_funding_cancel_agent_with_reprice,
    advance_regtest_funding_recovery, advance_regtest_participant_recovery,
    advance_regtest_refund_recovery, advance_regtest_refund_recovery_with_reprice,
    begin_regtest_funding_cancel_after_abort, begin_regtest_funding_cancel_after_cutoff,
    bind_first_regtest_funding, bind_second_regtest_funding, dispatch_pending_ready,
    dispatch_recovered_regtest_funding, dispatch_recovered_regtest_second_redeem,
    load_peer_second_funding_outpoint, load_regtest_funding_input_locators,
    load_regtest_observed_secret, load_regtest_second_redeem_preparation,
    mark_regtest_secret_exposure, mark_regtest_secret_exposure_with_backends,
    observe_regtest_redeem_secret, owned_frozen_regtest_htlc_outpoint,
    persist_regtest_second_redeem_preparation, poll_durable_regtest_queued_cancels,
    poll_durable_regtest_queued_second_redeems, poll_durable_regtest_second_redeems,
    queue_first_regtest_funding, queue_first_regtest_funding_with_backends,
    queue_observed_regtest_first_redeem, queue_observed_regtest_first_redeem_replacement,
    queue_observed_regtest_first_redeem_with, queue_observed_regtest_first_redeem_with_backend,
    queue_observed_regtest_refund, queue_observed_regtest_refund_with,
    queue_observed_regtest_refund_with_backend, queue_regtest_funding_cancel,
    queue_regtest_second_redeem, queue_second_regtest_funding,
    queue_second_regtest_funding_with_backends, reconcile_peer_second_regtest_funding,
    reconcile_queued_regtest_funding, reconcile_queued_regtest_refund,
    reconcile_queued_regtest_second_redeem, record_peer_second_funding_notice,
    record_regtest_observed_secret, record_regtest_reveal_dispatch_review,
    resume_regtest_second_redeem, run_regtest_cancel_refund_agent_loop,
    run_regtest_cancel_refund_agent_loop_with_reprice, run_regtest_funding_cancel_agent_loop,
    run_regtest_funding_cancel_agent_loop_with_reprice, run_regtest_funding_cancel_loop,
    run_regtest_funding_reconcile_loop, run_regtest_funding_recovery_loop,
    run_regtest_initiator_recovery_loop, run_regtest_observed_secret_source_loop,
    run_regtest_participant_recovery_loop, run_regtest_redeem_recovery_loop,
    run_regtest_refund_agent_loop, run_regtest_refund_agent_loop_with_reprice,
    run_regtest_refund_recovery_loop, sign_observed_regtest_htlc_spend,
    sign_observed_regtest_htlc_spend_with, stage_first_regtest_funding,
    stage_first_regtest_funding_with_backends, stage_first_regtest_funding_with_signer,
    stage_local_abort, stage_second_regtest_funding, stage_second_regtest_funding_with_backends,
    stage_second_regtest_funding_with_signer, Action, CancelRefundReplacementPolicy,
    ExposureRequest, FirstFundingRequest, Journal, LocalCancelFeePolicy,
    LocalCancelReplacementPolicy, LocalFundingRiskPolicy, LocalRedeemReplacementPolicy,
    LocalRefundReplacementPolicy, LocalRevealDispatchPolicy, ObservedSpendRequest,
    ParticipantRecoveryContext, ParticipantRecoveryStatus, ReadyDispatchStatus,
    RecoveryCancelStatus, RecoverySecondRedeemDispatchStatus, SecondFundingRequest,
    SecondRedeemDispatchRequest, StageFundingError,
};
use purity_swap_runtime::{
    prepare_regtest_funding_with_quote, FundingPreparationRequest, FundingPreparationStatus,
    LocalFundingFeeQuotePolicy, LocalFundingPreparationPolicy,
};
use purity_swap_runtime::{
    queue_regtest_frozen_funding, FundingQueueStatus, LocalFundingQueuePolicy, OwnedFundingInput,
};
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[path = "support/electrum.rs"]
mod electrum_support;

fn authenticated_fixture_package(trade: &str, state: &Value) -> Value {
    use chacha20poly1305::{
        aead::{Aead, Payload},
        KeyInit, XChaCha20Poly1305, XNonce,
    };
    let body = json!({"revision":state["restored_revision"],"state":state,"pending":state["recovery_pending_actions"]});
    let cipher = XChaCha20Poly1305::new((&[9; 32]).into());
    let mut bytes = vec![0; 24];
    let encrypted = cipher
        .encrypt(
            XNonce::from_slice(&[0; 24]),
            Payload {
                msg: &serde_json::to_vec(&body).unwrap(),
                aad: &serde_json::to_vec(&("purity-recovery-1", trade)).unwrap(),
            },
        )
        .unwrap();
    bytes.extend(encrypted);
    json!({"version":"1","trade_id":trade,"ciphertext":hex::encode(bytes)})
}

fn rpc_coin(sats: u64) -> Value {
    serde_json::from_str(&format!("{}.{:08}", sats / 100_000_000, sats % 100_000_000)).unwrap()
}

fn coinbase(height: u64, marker: u8, script: ScriptBuf) -> Transaction {
    let mut tx = genesis_block(Network::Regtest).txdata[0].clone();
    tx.input[0].script_sig = Builder::new()
        .push_int(height as i64)
        .push_slice([marker])
        .into_script();
    tx.output[0].script_pubkey = script;
    tx
}

fn blocks(marker: u8, script: ScriptBuf) -> Vec<Block> {
    let mut result = vec![genesis_block(Network::Regtest)];
    for height in 1..=101 {
        let mut block = Block {
            header: result.last().unwrap().header,
            txdata: vec![coinbase(height, marker, script.clone())],
        };
        block.header.prev_blockhash = result.last().unwrap().block_hash();
        block.header.time += 600;
        block.header.nonce = 0;
        block.header.merkle_root = block.compute_merkle_root().unwrap();
        result.push(block);
    }
    result
}

fn path(blocks: &[Block], profile: &str, now: u64) -> (RegtestHeaderPath, TipObservation) {
    let mut times = blocks
        .iter()
        .rev()
        .take(11)
        .map(|b| b.header.time)
        .collect::<Vec<_>>();
    times.sort_unstable();
    let work = blocks
        .iter()
        .fold(Work::from_be_bytes([0; 32]), |sum, block| {
            sum + block.header.work()
        });
    let tip = TipObservation {
        profile: profile.into(),
        tip_hash: blocks.last().unwrap().block_hash().to_string(),
        height: (blocks.len() - 1) as u64,
        mtp: times[times.len() / 2].into(),
        block_time: blocks.last().unwrap().header.time.into(),
        chainwork: hex::encode(work.to_be_bytes()),
        observed_at_utc: now,
        source: ObservationSource::LocalCoreRpc,
    };
    (
        fixture_path(tip.clone(), blocks.iter().map(|block| block.header)),
        tip,
    )
}

fn watch_plan(
    agreement: &purity_swap::SignedAgreement,
    first_path: &RegtestHeaderPath,
    second_path: &RegtestHeaderPath,
) -> Value {
    let first = agreement.validated().first();
    let second = agreement.validated().second();
    serde_json::json!({
        "agreement_id":agreement.validated().agreement_id(),
        "first":{
            "chain_profile":first.chain_profile,
            "script_pubkey":hex::encode(first.htlc.script_pubkey().as_bytes()),
            "from_height":"0",
            "from_block_hash":first_path.block_hash_at(0).unwrap().to_string(),
        },
        "second":{
            "chain_profile":second.chain_profile,
            "script_pubkey":hex::encode(second.htlc.script_pubkey().as_bytes()),
            "from_height":"0",
            "from_block_hash":second_path.block_hash_at(0).unwrap().to_string(),
        },
    })
}

fn caught_up_cursors(first: &RegtestHeaderPath, second: &RegtestHeaderPath) -> Value {
    let cursor = |path: &RegtestHeaderPath| {
        let tip = path.tip_observation();
        let observed_at_utc = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        serde_json::json!({
            "next_height":(tip.height + 1).to_string(),
            "tip_height":tip.height.to_string(),
            "tip_hash":tip.tip_hash,
            "observed_at_utc":observed_at_utc.to_string(),
        })
    };
    serde_json::json!({"first":cursor(first),"second":cursor(second)})
}

fn local_policy() -> LocalFundingRiskPolicy {
    LocalFundingRiskPolicy {
        max_own_amount: 2_100_000_000_000_000,
        min_root_depth: 101,
        min_first_confirmations: 1,
        min_first_chainwork_delta: 2,
        max_fee_sat: 700,
        max_tip_age_seconds: 30,
        min_refund_headroom_seconds: 300,
    }
}

fn copy_guarded_fixture(
    journal: &std::path::Path,
    checkpoint: &std::path::Path,
    prefix: &std::path::Path,
) -> Journal {
    let journal_copy = prefix.with_extension("wallet.sqlite");
    let checkpoint_copy = prefix.with_extension("checkpoint.sqlite");
    for (original, copy) in [(journal, &journal_copy), (checkpoint, &checkpoint_copy)] {
        rusqlite::Connection::open(original)
            .unwrap()
            .execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
            .unwrap();
    }
    Journal::open_guarded(
        &journal_copy,
        &[9; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint_copy).unwrap(),
    )
    .unwrap()
}

fn frozen_funding_candidate(state: &Value) -> Transaction {
    let mut tx: Transaction =
        deserialize(&hex::decode(state["frozen_funding"]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    for input in &mut tx.input {
        input.witness = Witness::new();
    }
    tx
}

#[test]
fn electrum_swap_and_refund_persist_unknown_and_reconcile_after_reopen() {
    use bitcoin::{block::Header, hashes::sha256};
    use chacha20poly1305::{
        aead::{Aead, Payload},
        KeyInit, XChaCha20Poly1305, XNonce,
    };
    use purity_chain_backends::{
        ElectrumBackend, FundingInputLocator, RegtestRuntimeProfile, RegtestScriptSource,
    };
    use purity_swap_runtime::{
        advance_recovered_regtest_second_redeem_with_quote,
        dispatch_queued_regtest_first_redeem_with_electrum,
        dispatch_queued_regtest_funding_with_electrum,
        dispatch_queued_regtest_refund_with_electrum,
        dispatch_queued_regtest_second_redeem_with_electrum, prepare_local_funding_notice,
        prepare_regtest_first_redeem_with_electrum, record_peer_first_funding_notice,
        record_peer_ready, FundingDispatchStatus, LocalFirstRedeemFeeQuotePolicy,
        LocalRefundFeeQuotePolicy, LocalSecondRedeemPreparationPolicy, RedeemDispatchStatus,
        RefundDispatchStatus, RefundRecoveryStatus, SecondRedeemPreparationStatus,
        SqliteCheckpointStore,
    };
    use std::{
        io::{BufRead, BufReader, Write},
        net::TcpListener,
        sync::{
            atomic::{AtomicBool, AtomicU8, Ordering},
            Arc, Mutex,
        },
        thread,
    };

    let utc = || {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs()
    };
    let anchor = utc() - 2;
    let genesis = genesis_block(Network::Regtest).header;
    let header = move |chain: u32, at: u32| {
        if at == 0 {
            genesis
        } else {
            Header {
                time: anchor as u32 - 200 + at + if at > 105 { 7400 } else { 0 },
                nonce: chain * 1000 + at,
                ..genesis
            }
        }
    };
    let keys = |n: u8| {
        let mut key = [0u8; 32];
        key[31] = n;
        key
    };
    let input_key = keys(10);
    let owner = PublicKey::new(
        SecretKey::from_slice(&input_key)
            .unwrap()
            .public_key(&Secp256k1::new()),
    );
    let owner_script = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().unwrap());
    let mut profiles = Vec::new();
    let mut clients = Vec::new();
    let mut connections = json!({});
    let mut servers = Vec::new();
    let stop = Arc::new(AtomicBool::new(false));
    let visible = Arc::new(AtomicBool::new(false));
    let watch_pending = Arc::new(Mutex::new(None::<Transaction>));
    let refund_phase = Arc::new(AtomicU8::new(0));
    let refund_fee_multiplier = Arc::new(AtomicU8::new(1));
    let second_funding = Arc::new(Mutex::new(None::<Transaction>));
    let first_redeem_phase = Arc::new(AtomicU8::new(0));
    let first_redeem = Arc::new(Mutex::new(None::<Transaction>));
    let first_redeem_replacement = Arc::new(Mutex::new(None::<Transaction>));
    struct CpfpIndex {
        parent: Transaction,
        change_vout: u32,
        child: Option<(Transaction, i64)>,
    }
    let cpfp_index = Arc::new(Mutex::new(None::<CpfpIndex>));
    let cpfp_upload = Arc::new(Mutex::new(None::<Transaction>));
    let second_redeem_phase = Arc::new(AtomicU8::new(0));
    let second_redeem = Arc::new(Mutex::new(None::<Transaction>));
    let second_redeem_replacement = Arc::new(Mutex::new(None::<Transaction>));
    let expected_cancel = Arc::new(Mutex::new(
        None::<(Transaction, Option<std::path::PathBuf>)>,
    ));
    let emergency_upload = Arc::new(Mutex::new(None::<(std::path::PathBuf, bool)>));
    let submitted_cancel = Arc::new(Mutex::new(None::<Transaction>));
    let cancel_height = Arc::new(AtomicU8::new(0));
    let disclosed = Arc::new(Mutex::new(Vec::<String>::new()));
    let tip_height = 105u32;
    let coinbase = |chain| Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            script_sig: Builder::new()
                .push_int(1)
                .push_int(i64::from(chain))
                .into_script(),
            ..TxIn::default()
        }],
        output: vec![TxOut {
            value: Amount::from_sat(500_000_000),
            script_pubkey: owner_script.clone(),
        }],
    };
    let own_root = coinbase(1);
    let directory = tempfile::tempdir().unwrap();
    let journal_path = directory.path().join("wallet.sqlite");
    let checkpoint_path = directory.path().join("checkpoint.sqlite");
    let cpfp_path = directory.path().join("cpfp.sqlite");
    let participant_path = directory.path().join("participant.sqlite");
    let first_reprice_path = directory.path().join("first-reprice.sqlite");
    let initiator_path = directory.path().join("initiator.sqlite");
    let second_reprice_path = directory.path().join("second-reprice.sqlite");
    let checkpoint = || SqliteCheckpointStore::open(&checkpoint_path).unwrap();
    for (network, chain) in [("purity", 1), ("bitcoin", 2)] {
        let raw_profile = json!({"profile_version":"1","chain":network,"network":"regtest","runtime_enabled":true,
            "decimals":"8","max_money":"2100000000000000","capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":header(chain, 1).block_hash(),"genesis_hash":genesis.block_hash()}});
        let profile =
            RegtestRuntimeProfile::parse(&serde_json::to_vec(&raw_profile).unwrap()).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("tcp://{}", listener.local_addr().unwrap());
        let profile_path = directory.path().join(format!("{network}.json"));
        std::fs::write(&profile_path, serde_json::to_vec(&raw_profile).unwrap()).unwrap();
        connections[network] = json!({"electrum_url":endpoint,"profile_path":profile_path});
        clients.push(ElectrumBackend::from_runtime_profile(&endpoint, &profile).unwrap());
        profiles.push(profile);
        let (done, visible, disclosed) = (stop.clone(), visible.clone(), disclosed.clone());
        let watch_pending = watch_pending.clone();
        let refund_phase = refund_phase.clone();
        let refund_fee_multiplier = refund_fee_multiplier.clone();
        let second_funding = second_funding.clone();
        let first_redeem_phase = first_redeem_phase.clone();
        let first_redeem = first_redeem.clone();
        let first_redeem_replacement = first_redeem_replacement.clone();
        let cpfp_index = cpfp_index.clone();
        let cpfp_upload = cpfp_upload.clone();
        let cpfp_path = cpfp_path.clone();
        let second_redeem_phase = second_redeem_phase.clone();
        let second_redeem = second_redeem.clone();
        let second_redeem_replacement = second_redeem_replacement.clone();
        let expected_cancel = expected_cancel.clone();
        let emergency_upload = emergency_upload.clone();
        let submitted_cancel = submitted_cancel.clone();
        let cancel_height = cancel_height.clone();
        let root = coinbase(chain);
        let journal_path = journal_path.clone();
        let participant_path = participant_path.clone();
        let first_reprice_path = first_reprice_path.clone();
        let initiator_path = initiator_path.clone();
        let second_reprice_path = second_reprice_path.clone();
        servers.push(thread::spawn(move || {
            let mut workers = Vec::new();
            while !done.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        stream.set_nonblocking(false).unwrap();
                        let (root, visible, disclosed, journal_path) = (root.clone(), visible.clone(), disclosed.clone(), journal_path.clone());
                        let watch_pending = watch_pending.clone();
                        let refund_phase = refund_phase.clone();
                        let refund_fee_multiplier = refund_fee_multiplier.clone();
                        let second_funding = second_funding.clone();
                        let first_redeem_phase = first_redeem_phase.clone();
                        let first_redeem = first_redeem.clone();
                        let first_redeem_replacement = first_redeem_replacement.clone();
                        let cpfp_index = cpfp_index.clone();
                        let cpfp_upload = cpfp_upload.clone();
                        let cpfp_path = cpfp_path.clone();
                        let second_redeem_phase = second_redeem_phase.clone();
                        let second_redeem = second_redeem.clone();
                        let second_redeem_replacement = second_redeem_replacement.clone();
                        let expected_cancel = expected_cancel.clone();
                        let emergency_upload = emergency_upload.clone();
                        let submitted_cancel = submitted_cancel.clone();
                        let cancel_height = cancel_height.clone();
                        let participant_path = participant_path.clone();
                        let first_reprice_path = first_reprice_path.clone();
                        let initiator_path = initiator_path.clone();
                        let second_reprice_path = second_reprice_path.clone();
                        workers.push(thread::spawn(move || {
                            let root_txid = root.compute_txid();
                            let script_hash = |script: &bitcoin::Script| {
                                let mut hash = sha256::Hash::hash(script.as_bytes()).to_byte_array();
                                hash.reverse();
                                hex::encode(hash)
                            };
                            for line in BufReader::new(stream.try_clone().unwrap()).lines() {
                                let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
                                let params = &request["params"];
                                let phase = refund_phase.load(Ordering::Acquire);
                                let redeem_phase = if chain == 1 {first_redeem_phase.load(Ordering::Acquire)}
                                    else {second_redeem_phase.load(Ordering::Acquire)};
                                let tip_height = if phase >= 2 && chain == 1 {120} else {tip_height};
                                let pending = watch_pending.lock().unwrap().clone();
                                let cpfp = cpfp_index.lock().unwrap();
                                let cpfp_script = cpfp.as_ref().filter(|_| chain == 1).is_some_and(|index| {
                                    params[0] == script_hash(&index.parent.output[index.change_vout as usize].script_pubkey)
                                });
                                let result = match request["method"].as_str().unwrap() {
                                    "server.version" => json!(["test Electrum","1.4"]),
                                    "blockchain.headers.subscribe" => json!({"height":tip_height,"hex":hex::encode(serialize(&header(chain,tip_height)))}),
                                    "blockchain.block.header" => {
                                        let height = params[0].as_u64().unwrap();
                                        assert!(height <= 1 || height == 100 || (phase >= 2 && height == 105)
                                            || (matches!(redeem_phase, 3 | 6) && height == 104));
                                        json!(hex::encode(serialize(&header(chain, height as u32))))
                                    }
                                    "blockchain.block.headers" => {
                                        let start = params[0].as_u64().unwrap() as u32;
                                        assert!(start == tip_height-10 || (phase==3 && start==107)
                                            || ((matches!(redeem_phase, 3 | 6) || cpfp.is_some()) && start == 93));
                                        assert_eq!(params[1],11);
                                        json!({"count":11,"hex":hex::encode((start..start+11).flat_map(|at|serialize(&header(chain,at))).collect::<Vec<_>>())})
                                    }
                                    "blockchain.transaction.id_from_pos" => {
                                        assert_eq!(params,&json!([1,0,false]));
                                        json!(root_txid)
                                    }
                                    "blockchain.transaction.get" if params[0] == root_txid.to_string() => json!(hex::encode(serialize(&root))),
                                    "blockchain.transaction.get" if pending.as_ref().is_some_and(|tx| params[0] == tx.compute_txid().to_string()) => {
                                        json!(hex::encode(serialize(pending.as_ref().unwrap())))
                                    }
                                    "blockchain.transaction.get" if chain == 1 && cpfp.as_ref().and_then(|index| index.child.as_ref())
                                        .is_some_and(|(tx, _)| params[0] == tx.compute_txid().to_string()) => {
                                        json!(hex::encode(serialize(&cpfp.as_ref().unwrap().child.as_ref().unwrap().0)))
                                    }
                                    "blockchain.transaction.get" if chain == 2 => {
                                        let second = second_funding.lock().unwrap();
                                        let redemption = second_redeem.lock().unwrap();
                                        let replacement = second_redeem_replacement.lock().unwrap();
                                        let tx = second.as_ref().into_iter().chain(redemption.as_ref()).chain(replacement.as_ref())
                                            .find(|tx| params[0] == tx.compute_txid().to_string()).unwrap();
                                        json!(hex::encode(serialize(tx)))
                                    }
                                    "blockchain.transaction.get" => {
                                        let cancel_raw = submitted_cancel.lock().unwrap().as_ref()
                                            .filter(|tx| params[0] == tx.compute_txid().to_string())
                                            .map(|tx| hex::encode(serialize(tx)));
                                        let redeem_raw = first_redeem.lock().unwrap().as_ref()
                                            .filter(|tx| params[0] == tx.compute_txid().to_string())
                                            .map(|tx| hex::encode(serialize(tx)));
                                        let replacement_raw = first_redeem_replacement.lock().unwrap().as_ref()
                                            .filter(|tx| params[0] == tx.compute_txid().to_string())
                                            .map(|tx| hex::encode(serialize(tx)));
                                        if let Some(raw) = cancel_raw.or(redeem_raw).or(replacement_raw) {
                                            json!(raw)
                                        } else {
                                            let items = disclosed.lock().unwrap();
                                            let raw = items.iter().find(|raw| {
                                                let tx: Transaction = deserialize(&hex::decode(raw).unwrap()).unwrap();
                                                params[0] == tx.compute_txid().to_string()
                                            }).unwrap();
                                            json!(raw)
                                        }
                                    }
                                    "blockchain.scripthash.listunspent" if cpfp_script => {
                                        let index = cpfp.as_ref().unwrap();
                                        if index.child.is_some() { json!([]) } else {
                                            json!([{"tx_hash":index.parent.compute_txid(),"tx_pos":index.change_vout,
                                                "value":index.parent.output[index.change_vout as usize].value.to_sat(),
                                                "height":if phase==0 {0} else {100}}])
                                        }
                                    }
                                    "blockchain.scripthash.listunspent" => {
                                        if params[0] == script_hash(&root.output[0].script_pubkey) {
                                            if chain == 1 && submitted_cancel.lock().unwrap().is_some() {
                                                json!([])
                                            } else {
                                                json!([{"tx_hash":root_txid,"tx_pos":0,"value":root.output[0].value.to_sat(),"height":1}])
                                            }
                                        } else if chain == 2 {
                                            let second = second_funding.lock().unwrap();
                                            match second.as_ref().filter(|tx| redeem_phase < 2 && params[0] == script_hash(&tx.output[0].script_pubkey)) {
                                                Some(tx) => json!([{"tx_hash":tx.compute_txid(),"tx_pos":0,
                                                    "value":tx.output[0].value.to_sat(),"height":100}]),
                                                None => json!([]),
                                            }
                                        } else if (1..3).contains(&phase) && chain==1 && redeem_phase < 2 {
                                            let items=disclosed.lock().unwrap();
                                            let tx: Transaction=deserialize(&hex::decode(&items[0]).unwrap()).unwrap();
                                            if params[0] == script_hash(&tx.output[0].script_pubkey) {
                                                json!([{"tx_hash":tx.compute_txid(),"tx_pos":0,"value":tx.output[0].value.to_sat(),"height":100}])
                                            } else {json!([])}
                                        } else {json!([])}
                                    }
                                    "blockchain.scripthash.get_history" if cpfp_script => {
                                        let index = cpfp.as_ref().unwrap();
                                        let mut history = vec![json!({"tx_hash":root_txid,"height":1}),
                                            json!({"tx_hash":index.parent.compute_txid(),"height":if phase==0 {0} else {100}})];
                                        if let Some((tx, height)) = &index.child {
                                            history.push(json!({"tx_hash":tx.compute_txid(),"height":height}));
                                        }
                                        json!(history)
                                    }
                                    "blockchain.scripthash.get_history" if params[0] == script_hash(&root.output[0].script_pubkey) => {
                                        let mut rows = vec![json!({"tx_hash":root_txid,"height":1})];
                                        if let Some(tx) = submitted_cancel.lock().unwrap().as_ref().filter(|_| chain == 1) {
                                            rows.push(json!({"tx_hash":tx.compute_txid(),"height":cancel_height.load(Ordering::Acquire)}));
                                        }
                                        json!(rows)
                                    }
                                    "blockchain.scripthash.get_history" if pending.as_ref().is_some_and(|tx| params[0] == script_hash(&tx.output[0].script_pubkey)) => {
                                        json!([{"tx_hash":pending.as_ref().unwrap().compute_txid(),"height":0}])
                                    }
                                    "blockchain.scripthash.get_history" if chain==1 && visible.load(Ordering::Acquire) => {
                                        let items = disclosed.lock().unwrap();
                                        let tx: Transaction = deserialize(&hex::decode(&items[0]).unwrap()).unwrap();
                                        if params[0] != script_hash(&tx.output[0].script_pubkey) {json!([])} else {
                                            let mut history = vec![json!({"tx_hash":tx.compute_txid(),"height":if phase==0 {0} else {100}})];
                                            if redeem_phase >= 2 {
                                                let redeem = if redeem_phase >= 5 {
                                                    first_redeem_replacement.lock().unwrap()
                                                } else {
                                                    first_redeem.lock().unwrap()
                                                };
                                                history.push(json!({"tx_hash":redeem.as_ref().unwrap().compute_txid(),
                                                    "height":if redeem_phase == 2 || redeem_phase == 5 {0} else {104}}));
                                            }
                                            if phase == 3 || phase == 4 {
                                                let index = if phase == 3 { items.len() - 1 } else { items.iter().position(|raw| *raw != items[0]).unwrap() };
                                                let refund: Transaction = deserialize(&hex::decode(&items[index]).unwrap()).unwrap();
                                                history.push(json!({"tx_hash":refund.compute_txid(),"height":if phase == 3 {118} else {0}}));
                                            }
                                            json!(history)
                                        }
                                    }
                                    "blockchain.scripthash.get_history" if chain == 2 => {
                                        let second = second_funding.lock().unwrap();
                                        match second.as_ref().filter(|tx| params[0] == script_hash(&tx.output[0].script_pubkey)) {
                                            Some(tx) => {
                                                let mut history = vec![json!({"tx_hash":tx.compute_txid(),"height":100})];
                                                if redeem_phase >= 2 {
                                                    let redeem = if redeem_phase >= 5 {
                                                        second_redeem_replacement.lock().unwrap()
                                                    } else {
                                                        second_redeem.lock().unwrap()
                                                    };
                                                    history.push(json!({"tx_hash":redeem.as_ref().unwrap().compute_txid(),
                                                        "height":if matches!(redeem_phase, 2 | 5) {0} else {104}}));
                                                }
                                                json!(history)
                                            }
                                            None => json!([]),
                                        }
                                    }
                                    "blockchain.scripthash.get_history" => json!([]),
                                    "blockchain.estimatefee" => json!(0.00001 * f64::from(refund_fee_multiplier.load(Ordering::Acquire))),
                                    "blockchain.transaction.broadcast" => {
                                        let raw = params[0].as_str().unwrap();
                                        let tx: Transaction = deserialize(&hex::decode(raw).unwrap()).unwrap();
                                        let read_state = |path: &std::path::Path, key: &[u8;32]| {
                                            let read = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
                                            let (row, revision, encrypted, name):(String,u64,String,String) = read.query_row("SELECT id,revision,state,name FROM trades", [],
                                                |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).unwrap();
                                            let open = |sealed: String, aad: Vec<u8>| {
                                                let sealed = hex::decode(sealed).unwrap();
                                                XChaCha20Poly1305::new(key.into()).decrypt(XNonce::from_slice(&sealed[..24]), Payload {
                                                    msg:&sealed[24..], aad:&aad,
                                                }).unwrap()
                                            };
                                            let trade: String = serde_json::from_slice(&open(name, serde_json::to_vec(&("trade-name",row)).unwrap())).unwrap();
                                            let clear = open(encrypted, serde_json::to_vec(&("state",trade,revision)).unwrap());
                                            serde_json::from_slice::<Value>(&clear).unwrap()
                                        };
                                        if let Some((expected, recovery_path)) = expected_cancel.lock().unwrap().as_ref() {
                                            assert_eq!(chain, 1);
                                            assert_eq!(&tx, expected);
                                            if let Some(path) = recovery_path {
                                                let state = read_state(path, &[6;32]);
                                                let attempt = state["electrum_cancel_replacement_dispatches"].as_array()
                                                    .and_then(|attempts| attempts.last()).unwrap_or(&state["electrum_cancel_dispatch"]);
                                                assert_eq!(state["recovery_only"], true);
                                                assert_eq!(attempt["state"], "unknown");
                                                assert_eq!(attempt["txid"], json!(tx.compute_txid()));
                                                assert_eq!(attempt["wtxid"], json!(tx.compute_wtxid()));
                                            }
                                            assert!(submitted_cancel.lock().unwrap().replace(tx.clone()).is_none_or(|old| old == tx));
                                            stream.write_all(format!("{}\n",json!({"id":request["id"],"result":null})).as_bytes()).unwrap();
                                            continue;
                                        }
                                        if let Some((path, seen)) = emergency_upload.lock().unwrap().as_mut() {
                                            assert_eq!(chain, 1);
                                            let state = read_state(path, &[14;32]);
                                            let (attempt, candidate) = if state["queued_first_redeem"]["txid"] == json!(tx.compute_txid()) {
                                                (&state["electrum_emergency_first_redeem_dispatch"], &state["queued_first_redeem"])
                                            } else {
                                                (&state["electrum_emergency_refund_dispatches"][0], &state["emergency_refunds"][0])
                                            };
                                            assert_eq!(state["recovery_only"], true);
                                            assert_eq!(candidate["raw_hex"], raw);
                                            assert_eq!(attempt["state"], "unknown");
                                            assert_eq!(attempt["txid"], json!(tx.compute_txid()));
                                            assert_eq!(attempt["wtxid"], json!(tx.compute_wtxid()));
                                            *seen = true;
                                            break;
                                        }
                                        let cpfp_dispatch = cpfp.is_some() && chain == 1;
                                        let wallet = if cpfp_dispatch { &cpfp_path } else { match (chain, redeem_phase) {
                                            (1, 1) => &participant_path,
                                            (1, 2) => &first_reprice_path,
                                            (1, _) => &journal_path,
                                            (2, 1) => &initiator_path,
                                            (2, 2) => &second_reprice_path,
                                            _ => panic!("unexpected Bitcoin Core upload")
                                        }};
                                        let state = read_state(wallet, &[9;32]);
                                        let (attempt,candidate) = if cpfp_dispatch {
                                            (&state["electrum_cpfp_dispatches"][0], &state["funding_cpfp_attempts"][1])
                                        } else if chain == 2 && redeem_phase == 2 {
                                            let attempt = &state["electrum_second_redeem_replacement_dispatches"][0];
                                            assert_eq!(attempt["opposite_tip_hash"], header(1,105).block_hash().to_string());
                                            // A re-sent upload carries one review per approval.
                                            assert!(!state["reveal_dispatch_reviews"].as_array().unwrap().is_empty());
                                            (attempt, &state["second_redeem_replacements"][0])
                                        } else if chain == 2 {
                                            assert_eq!(state["electrum_second_redeem_dispatch"]["opposite_tip_hash"],
                                                header(1,105).block_hash().to_string());
                                            assert!(!state["reveal_dispatch_reviews"].as_array().unwrap().is_empty());
                                            (&state["electrum_second_redeem_dispatch"], &state["queued_second_redeem"])
                                        } else if redeem_phase == 1 {
                                            (&state["electrum_first_redeem_dispatch"], &state["queued_first_redeem"])
                                        } else if redeem_phase == 2 {
                                            (&state["electrum_first_redeem_replacement_dispatches"][0], &state["first_redeem_replacements"][0])
                                        } else if phase==0 {
                                            (&state["electrum_funding_dispatch"], &state["frozen_funding"])
                                        } else {
                                            let rows = state["refund_attempts"].as_array().unwrap();
                                            if rows.len() == 1 {
                                                (&state["electrum_refund_dispatch"], &rows[0])
                                            } else {
                                                (&state["electrum_refund_replacement_dispatches"][0], rows.last().unwrap())
                                            }
                                        };
                                        assert_eq!(attempt["state"], "unknown");
                                        assert_eq!(attempt["wtxid"],tx.compute_wtxid().to_string());
                                        assert_eq!(candidate["raw_hex"],raw);
                                        if cpfp_dispatch {
                                            assert!(cpfp_upload.lock().unwrap().replace(tx.clone()).is_none_or(|old| old == tx));
                                        } else if chain == 2 && redeem_phase == 2 {
                                            assert!(second_redeem_replacement.lock().unwrap().replace(tx.clone()).is_none_or(|old| old == tx));
                                        } else if chain == 2 {
                                            assert!(second_redeem.lock().unwrap().replace(tx.clone()).is_none_or(|old| old == tx));
                                        } else if redeem_phase == 1 {
                                            assert!(first_redeem.lock().unwrap().replace(tx.clone()).is_none_or(|old| old == tx));
                                        } else if redeem_phase == 2 {
                                            assert!(first_redeem_replacement.lock().unwrap().replace(tx.clone()).is_none_or(|old| old == tx));
                                        } else {
                                            disclosed.lock().unwrap().push(raw.into());
                                            if phase == 2 && state["refund_attempts"].as_array().unwrap().len() == 1 {
                                                stream.write_all(format!("{}\n",json!({"id":request["id"],"result":tx.compute_txid()})).as_bytes()).unwrap();
                                                continue;
                                            }
                                        }
                                        break;
                                    }
                                    other => panic!("unexpected Electrum method {other}"),
                                };
                                stream.write_all(format!("{}\n",json!({"id":request["id"],"result":result})).as_bytes()).unwrap();
                            }
                        }));
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(1)),
                    Err(error) => panic!("Electrum listener stopped: {error}"),
                }
            }
            for worker in workers { worker.join().unwrap(); }
        }));
    }

    let fixtures: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let old_context = &fixtures[0]["event"]["payload"]["context"];
    let digest = |tag, value: &Value| purity_wire::digest(tag, value).unwrap();
    let [purity_profile, bitcoin_profile] = profiles.as_slice() else {
        panic!("expected two profiles")
    };
    let base = digest(
        "Purity/AssetProfile/v1",
        &json!({"asset_version":"1","ticker":"BTC1","chain_profile":purity_profile.id(),"decimals":"8"}),
    );
    let quote = digest(
        "Purity/AssetProfile/v1",
        &json!({"asset_version":"1","ticker":"BTC","chain_profile":bitcoin_profile.id(),"decimals":"8"}),
    );
    let replacements = [
        ("base_asset_profile", base.as_str()),
        ("quote_asset_profile", quote.as_str()),
        ("base_chain_profile", purity_profile.id()),
        ("quote_chain_profile", bitcoin_profile.id()),
    ];
    let converted = |index: usize| {
        let mut encoded = fixtures[index]["event"].to_string();
        for (field, value) in replacements {
            encoded = encoded.replace(old_context[field].as_str().unwrap(), value);
        }
        let mut body: Value = serde_json::from_str(&encoded).unwrap();
        shift_fixture_timestamps(&mut body, anchor);
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body
    };
    let context = converted(0)["payload"]["context"].clone();
    let context_id = digest("Purity/NetworkContext/v1", &context);
    let sign = |mut value: Value, key| {
        value["network_context"] = json!(context_id);
        purity_wire::sign(
            value,
            &keys(key),
            &[0; 32],
            purity_wire::VerifyTime {
                now: utc(),
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = sign(converted(0), 1);
    let mut take = converted(1);
    take["payload"]["order_id"] = json!(order.id());
    let take = sign(take, 2);
    let mut accept = converted(2);
    let material = [order.id(), take.id(), accept["nonce"].as_str().unwrap()]
        .into_iter()
        .flat_map(|id| hex::decode(id).unwrap())
        .collect::<Vec<_>>();
    let trade = hex::encode(purity_wire::tagged("Purity/Trade/v1", &material));
    for (key, value) in [
        ("order_id", order.id()),
        ("take_id", take.id()),
        ("trade_id", trade.as_str()),
    ] {
        accept["payload"][key] = json!(value);
        accept["payload"]["settlement"][key] = json!(value);
    }
    let agreement_id = digest("Purity/Settlement/v1", &accept["payload"]["settlement"]);
    accept["payload"]["agreement_id"] = json!(agreement_id);
    let accept = sign(accept, 1);
    let ready = |index, key| {
        let mut ready = converted(index);
        ready["payload"]["trade_id"] = json!(trade);
        ready["payload"]["agreement_id"] = json!(agreement_id);
        for row in ready["payload"]["observation_start"]
            .as_array_mut()
            .unwrap()
        {
            row["height"] = json!("1");
            row["block_hash"] = json!(header(
                if row["chain_profile"] == purity_profile.id() {
                    1
                } else {
                    2
                },
                1
            )
            .block_hash());
        }
        sign(ready, key)
    };
    let (local, peer) = (ready(6, 1), ready(7, 2));
    let limits = ApprovedAssetLimits {
        base_asset_profile: &base,
        quote_asset_profile: &quote,
        base_chain_profile: purity_profile.id(),
        quote_chain_profile: bitcoin_profile.id(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let [own, opposite] = clients.as_slice() else {
        panic!("expected two clients")
    };
    let first = own
        .observe_regtest_headers_at(purity_profile.id(), &[0])
        .unwrap();
    let second = opposite
        .observe_regtest_headers_at(bitcoin_profile.id(), &[0])
        .unwrap();
    let mut journal = Journal::create_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    journal.commit(&trade,0,&json!({"ready_sent":true,"ready_event_id":local.id(),"ready_event":local.value(),
        "watch_installed":true,"watch_plan":watch_plan(&agreement,&first,&second),"watch_cursors":caught_up_cursors(&first,&second),
        "signed_agreement_transcript":signed_transcript(&order,&take,&accept,utc()),"recovery_only":false}),
        &[Action{id:local.id().into(),payload:json!({"type":"READY","event":local.value()})}]).unwrap();
    record_peer_ready(&mut journal, &agreement, &peer, utc()).unwrap();
    let queued_before = json!(journal.pending(&trade).unwrap());
    let cycle = purity_swap_runtime::poll_durable_regtest_recovery_cycle(
        &mut journal,
        &limits,
        [own, opposite],
        128,
    )
    .unwrap();
    assert_eq!(cycle.observations.watches.len(), 1);
    assert!(matches!(
        &cycle.observations.watches[0].status,
        purity_swap_runtime::RecoveryWatchStatus::Watch(Ok(watch))
            if watch.first.caught_up && watch.second.caught_up
    ));
    assert!(disclosed.lock().unwrap().is_empty());
    assert_eq!(json!(journal.pending(&trade).unwrap()), queued_before);
    let point = OutPoint::new(own_root.compute_txid(), 0);
    let locator = FundingInputLocator {
        outpoint: point,
        root_txid: point.txid,
        root_height: 1,
        root_vout: 0,
        intended_root_block: header(1, 1).block_hash(),
        opposite_root_block: header(2, 1).block_hash(),
        steps: vec![],
    };
    let risk = local_policy();
    let wrong_profile_listener = TcpListener::bind("127.0.0.1:0").unwrap();
    wrong_profile_listener.set_nonblocking(true).unwrap();
    let other_profile = electrum_support::electrum_profile("purity", &"22".repeat(32));
    let wrong_profile = ElectrumBackend::from_runtime_profile(
        &format!("tcp://{}", wrong_profile_listener.local_addr().unwrap()),
        &other_profile,
    )
    .unwrap();
    let mut draft = Journal::memory().unwrap();
    draft
        .commit(
            &trade,
            0,
            &json!({
                "signed_agreement_transcript":signed_transcript(&order,&take,&accept,utc()),
            }),
            &[],
        )
        .unwrap();
    assert!(matches!(
        purity_swap_runtime::prepare_local_ready_with_backends(
            &mut draft,
            &limits,
            &trade,
            &keys(1),
            [&wrong_profile, &wrong_profile],
            60,
        ),
        Err(purity_swap_runtime::WatchError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(draft.load(&trade).unwrap().unwrap().0, 1);
    assert!(draft.pending(&trade).unwrap().is_empty());
    let ready = purity_swap_runtime::prepare_local_ready_with_backends(
        &mut draft,
        &limits,
        &trade,
        &keys(1),
        [own, opposite],
        60,
    )
    .unwrap();
    assert_eq!(ready.value()["payload"]["agreement_id"], agreement_id);
    assert_eq!(draft.pending(&trade).unwrap()[0].id, ready.id());
    let (revision, ready_state) = journal.load(&trade).unwrap().unwrap();
    assert!(matches!(
        purity_swap_runtime::poll_confirmed_regtest_watch(
            &mut journal,
            revision,
            &agreement,
            purity_swap_runtime::WatchLeg::First,
            &wrong_profile,
            128,
        ),
        Err(purity_swap_runtime::WatchError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(journal.load(&trade).unwrap(), Some((revision, ready_state)));
    let (revision, mut paused) = journal.load(&trade).unwrap().unwrap();
    paused["watch_reorg_pending"] = json!({"first":true,"second":false});
    journal.commit(&trade, revision, &paused, &[]).unwrap();
    assert!(matches!(
        purity_swap_runtime::review_unfunded_regtest_watch(
            &mut journal,
            &agreement,
            &wrong_profile,
            &wrong_profile,
            |_| panic!("wrong Electrum profile must not reach watch approval"),
        ),
        Err(purity_swap_runtime::WatchError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    let mut pending = own_root.clone();
    pending.output[0].script_pubkey = agreement.validated().first().htlc.script_pubkey();
    let review = purity_swap_runtime::review_unfunded_regtest_watch(
        &mut journal,
        &agreement,
        own,
        opposite,
        |_| {
            *watch_pending.lock().unwrap() = Some(pending);
            true
        },
    );
    *watch_pending.lock().unwrap() = None;
    assert!(matches!(
        review,
        Err(purity_swap_runtime::WatchError::Stale)
    ));
    let (_, stayed_paused) = journal.load(&trade).unwrap().unwrap();
    assert_eq!(stayed_paused["watch_reorg_pending"]["first"], true);
    assert!(stayed_paused.get("watch_risk_reviews").is_none());
    for approved in [false, true] {
        assert_eq!(
            purity_swap_runtime::review_unfunded_regtest_watch(
                &mut journal,
                &agreement,
                own,
                opposite,
                |evidence| {
                    assert_eq!(evidence.first_tip.source, ObservationSource::Electrum);
                    assert_eq!(evidence.second_tip.source, ObservationSource::Electrum);
                    approved
                },
            )
            .unwrap(),
            approved
        );
        let (_, state) = journal.load(&trade).unwrap().unwrap();
        assert_eq!(state["watch_reorg_pending"]["first"], !approved);
        if approved {
            let evidence = &state["watch_risk_reviews"][0];
            assert_eq!(evidence["first"]["electrum_script_mempool_empty"], true);
            assert_eq!(evidence["second"]["electrum_script_mempool_empty"], true);
            assert!(evidence["first"].get("mempool_sequence").is_none());
        }
    }
    let preparation = FundingPreparationRequest {
        locators: std::slice::from_ref(&locator),
        input_pubkeys: &[owner],
        change_pubkey: owner,
        policy: LocalFundingPreparationPolicy {
            risk,
            quote: LocalFundingFeeQuotePolicy {
                target_blocks: 2,
                max_fee_sat: 700,
                max_quote_age_seconds: 30,
            },
        },
    };
    let before = journal.load(&trade).unwrap();
    assert!(matches!(
        prepare_regtest_funding_with_quote(
            &mut journal,
            &agreement,
            (&wrong_profile, &wrong_profile),
            preparation,
            |_, _, _| panic!("wrong Electrum profile must not reach signing"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(journal.load(&trade).unwrap(), before);
    let mut fixed_first = copy_guarded_fixture(
        &journal_path,
        &checkpoint_path,
        &directory.path().join("fixed-first-funding"),
    );
    let prepared = prepare_regtest_funding_with_quote(
        &mut journal,
        &agreement,
        (own, opposite),
        preparation,
        |intent, request, index| {
            Ok(purity_swap::sign_funding(intent, request, &[input_key], &input_key)?[index])
        },
    )
    .unwrap();
    let FundingPreparationStatus::Frozen { txid } = prepared else {
        panic!("expected frozen funding")
    };
    let quoted_state = journal.load(&trade).unwrap().unwrap().1;
    let fixed = frozen_funding_candidate(&quoted_state);
    let observe = || {
        (0..5)
            .find_map(|_| {
                let first = own
                    .observe_regtest_headers_at(purity_profile.id(), &[0, 1])
                    .unwrap();
                let second = opposite
                    .observe_regtest_headers_at(bitcoin_profile.id(), &[0, 1])
                    .unwrap();
                let inputs = own
                    .recheck_regtest_funding_inputs(
                        opposite,
                        &fixed,
                        preparation.locators,
                        &FundingInputPolicy {
                            intended_path: &first,
                            opposite_path: &second,
                            min_root_height: 0,
                            min_root_depth: 101,
                            now_utc: utc(),
                            max_age_seconds: 30,
                        },
                    )
                    .unwrap();
                [first.tip_observation(), second.tip_observation()]
                    .iter()
                    .all(|tip| tip.observed_at_utc == inputs.checked_at_utc())
                    .then_some((first, second, inputs))
            })
            .expect("same-second input and tip snapshots")
    };
    let (first_path, second_path, inputs) = observe();
    let funding_ready = agreement.validate_ready_pair(&local, &peer, utc()).unwrap();
    let request = FirstFundingRequest {
        agreement: &agreement,
        ready: &funding_ready,
        inputs: &inputs,
        funding: &fixed,
        owned_change: &owner_script,
        local_identity: local.author(),
        now_utc: inputs.checked_at_utc(),
        current_intended: &first_path,
        current_opposite: &second_path,
        required_root_depth: 101,
        local_fee_cap: 700,
        local_policy: &risk,
        first_capabilities: own.funding_capabilities(&first_path).unwrap(),
        second_capabilities: opposite.funding_capabilities(&second_path).unwrap(),
    };
    let (revision, state_before) = fixed_first.load(&trade).unwrap().unwrap();
    assert!(matches!(
        stage_first_regtest_funding_with_backends(
            &mut fixed_first,
            revision,
            request,
            opposite,
            own,
            &[input_key],
            &input_key,
        ),
        Err(StageFundingError::Backend),
    ));
    assert_eq!(
        fixed_first.load(&trade).unwrap(),
        Some((revision, state_before))
    );
    assert_eq!(
        stage_first_regtest_funding_with_backends(
            &mut fixed_first,
            revision,
            request,
            own,
            opposite,
            &[input_key],
            &input_key,
        )
        .unwrap(),
        txid,
    );
    let (revision, state) = fixed_first.load(&trade).unwrap().unwrap();
    assert_eq!(state["frozen_funding"], quoted_state["frozen_funding"]);
    assert!(matches!(
        queue_first_regtest_funding_with_backends(
            &mut fixed_first,
            revision,
            request,
            own,
            opposite
        ),
        Err(StageFundingError::State),
    ));
    thread::sleep(Duration::from_millis(1050));
    let (first_path, second_path, inputs) = observe();
    assert_eq!(
        queue_first_regtest_funding_with_backends(
            &mut fixed_first,
            revision,
            FirstFundingRequest {
                inputs: &inputs,
                current_intended: &first_path,
                current_opposite: &second_path,
                now_utc: inputs.checked_at_utc(),
                ..request
            },
            own,
            opposite,
        )
        .unwrap(),
        txid
    );
    assert!(disclosed.lock().unwrap().is_empty());
    drop(fixed_first);
    let queue = LocalFundingQueuePolicy {
        inputs: vec![OwnedFundingInput {
            outpoint: point,
            pubkey: owner,
        }],
        change_pubkey: owner,
        risk,
    };
    let before = journal.load(&trade).unwrap();
    assert!(matches!(
        queue_regtest_frozen_funding(
            &mut journal,
            &agreement,
            (&wrong_profile, &wrong_profile),
            &queue
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(journal.load(&trade).unwrap(), before);
    assert_eq!(
        queue_regtest_frozen_funding(&mut journal, &agreement, (own, opposite), &queue).unwrap(),
        FundingQueueStatus::Queued { txid }
    );
    let cancel_source_path = directory.path().join("cancel-source.sqlite");
    let cancel_source_checkpoint_path = directory.path().join("cancel-source-checkpoint.sqlite");
    for (source, copy) in [
        (&journal_path, &cancel_source_path),
        (&checkpoint_path, &cancel_source_checkpoint_path),
    ] {
        rusqlite::Connection::open(source)
            .unwrap()
            .execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
            .unwrap();
    }
    let mut cancel_source = Journal::open_guarded(
        &cancel_source_path,
        &[9; 32],
        SqliteCheckpointStore::open(&cancel_source_checkpoint_path).unwrap(),
    )
    .unwrap();
    let mut abort = converted(9);
    abort["payload"]["agreement_id"] = json!(agreement_id);
    abort["payload"]["trade_id"] = json!(trade);
    abort["created_at"] = json!((utc() - 1).to_string());
    abort["expires_at"] = json!((utc() + 300).to_string());
    stage_local_abort(&mut cancel_source, &agreement, &sign(abort, 1), utc()).unwrap();
    let cancel_recovery_path = directory.path().join("cancel-recovery.sqlite");
    let cancel_recovery_checkpoint = directory.path().join("cancel-recovery-checkpoint.sqlite");
    let mut cancel_recovery = Journal::create_guarded(
        &cancel_recovery_path,
        &[6; 32],
        SqliteCheckpointStore::open(&cancel_recovery_checkpoint).unwrap(),
    )
    .unwrap();
    let backup = cancel_source.export_recovery(&trade, &[7; 32]).unwrap();
    cancel_recovery.import_recovery(&backup, &[7; 32]).unwrap();
    let cancel_revision = cancel_recovery.load(&trade).unwrap().unwrap().0;
    let cancel_policy = LocalCancelFeePolicy {
        fee_sat: 1000,
        max_fee_sat: 1200,
        min_fee_increment_sat: 100,
    };
    assert!(matches!(
        purity_swap_runtime::prepare_regtest_emergency_funding_cancel(
            &cancel_recovery,
            &trade,
            &limits,
            &wrong_profile,
            owner_script.clone(),
            cancel_policy,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    let cancel_review = purity_swap_runtime::prepare_regtest_emergency_funding_cancel(
        &cancel_recovery,
        &trade,
        &limits,
        own,
        owner_script.clone(),
        cancel_policy,
    )
    .unwrap();
    assert_eq!(cancel_review.body()["chain"]["source"], "electrum");
    assert_eq!(cancel_review.body()["chain"]["status"]["state"], "unspent");
    assert!(purity_swap_runtime::stage_regtest_emergency_funding_cancel(
        &mut cancel_recovery,
        &trade,
        &limits,
        own,
        &cancel_review,
        |_| false,
        |_, _| panic!("refused cancellation reached signer"),
    )
    .unwrap()
    .is_none());
    assert_eq!(
        cancel_recovery.load(&trade).unwrap().unwrap().0,
        cancel_revision
    );
    let cancel_txid = purity_swap_runtime::stage_regtest_emergency_funding_cancel(
        &mut cancel_recovery,
        &trade,
        &limits,
        own,
        &cancel_review,
        |_| true,
        |intent, request| sign_funding_cancel(intent, request, &[input_key]),
    )
    .unwrap()
    .unwrap();
    let (staged_revision, staged_state) = cancel_recovery.load(&trade).unwrap().unwrap();
    assert_eq!(staged_state["funding_cancel"]["txid"], json!(cancel_txid));
    assert_eq!(staged_state["recovery_only"], true);
    let staged_backup = cancel_recovery.export_recovery(&trade, &[7; 32]).unwrap();
    let dispatch_policy = purity_swap_runtime::EmergencyFundingCancelDispatchPolicy {
        max_fee_sat: cancel_policy.max_fee_sat,
        min_fee_increment_sat: cancel_policy.min_fee_increment_sat,
    };
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_funding_cancel(
            &mut cancel_recovery,
            &trade,
            &limits,
            own,
            dispatch_policy,
            |review| {
                assert_eq!(review["txid"], json!(cancel_txid));
                false
            },
        )
        .unwrap(),
        purity_swap_runtime::EmergencyFundingCancelDispatch::NotApproved
    ));
    assert_eq!(
        cancel_recovery.load(&trade).unwrap().unwrap().0,
        staged_revision
    );
    let signed_emergency: Transaction = deserialize(
        &hex::decode(staged_state["funding_cancel"]["raw_hex"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let emergency_wtxid = signed_emergency.compute_wtxid();
    *expected_cancel.lock().unwrap() = Some((signed_emergency, Some(cancel_recovery_path.clone())));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_funding_cancel(
            &mut cancel_recovery, &trade, &limits, own, dispatch_policy, |review| {
                assert_eq!(review["wtxid"], json!(emergency_wtxid));
                true
            },
        )
        .unwrap(),
        purity_swap_runtime::EmergencyFundingCancelDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid }
        } if txid == cancel_txid
    ));
    drop(cancel_recovery);
    let mut cancel_recovery = Journal::open_guarded(
        &cancel_recovery_path,
        &[6; 32],
        SqliteCheckpointStore::open(&cancel_recovery_checkpoint).unwrap(),
    )
    .unwrap();
    let (_, submitted) = cancel_recovery.load(&trade).unwrap().unwrap();
    assert_eq!(submitted["electrum_cancel_dispatch"]["state"], "unknown");
    assert_eq!(
        submitted["electrum_cancel_dispatch"]["wtxid"],
        json!(emergency_wtxid)
    );
    assert!(cancel_recovery.pending(&trade).unwrap().is_empty());
    let observed = purity_swap_runtime::dispatch_regtest_emergency_funding_cancel(
        &mut cancel_recovery,
        &trade,
        &limits,
        own,
        dispatch_policy,
        |_| panic!("observed candidate cannot be uploaded again"),
    )
    .unwrap();
    assert!(
        matches!(observed, purity_swap_runtime::EmergencyFundingCancelDispatch::Observed { status }
        if status["status"]["state"] == "cancel_mempool" && status["status"]["txid"] == json!(cancel_txid))
    );
    let original_emergency = submitted_cancel.lock().unwrap().take().unwrap();
    assert_eq!(original_emergency.compute_txid(), cancel_txid);
    expected_cancel.lock().unwrap().take();
    assert!(disclosed.lock().unwrap().is_empty());
    let cancel_replacement_policy = LocalCancelFeePolicy {
        fee_sat: 1150,
        ..cancel_policy
    };
    // The unknown upload left no cancel in the mempool: after a new approval
    // the identical transaction is sent again and its marker is unchanged.
    *expected_cancel.lock().unwrap() = Some((
        original_emergency.clone(),
        Some(cancel_recovery_path.clone()),
    ));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_funding_cancel(
            &mut cancel_recovery, &trade, &limits, own, dispatch_policy,
            |review| {
                assert_eq!(review["wtxid"], json!(emergency_wtxid));
                true
            },
        )
        .unwrap(),
        purity_swap_runtime::EmergencyFundingCancelDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid }
        } if txid == cancel_txid
    ));
    assert_eq!(
        submitted_cancel.lock().unwrap().take().unwrap(),
        original_emergency
    );
    expected_cancel.lock().unwrap().take();
    assert_eq!(
        cancel_recovery.load(&trade).unwrap().unwrap().1["electrum_cancel_dispatch"],
        submitted["electrum_cancel_dispatch"]
    );
    assert!(matches!(
        purity_swap_runtime::prepare_regtest_emergency_funding_cancel_with_replacement(
            &cancel_recovery,
            &trade,
            &limits,
            own,
            cancel_replacement_policy,
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    let unsubmitted_path = directory.path().join("cancel-recovery-unsubmitted.sqlite");
    let mut cancel_recovery = Journal::create_guarded(
        &unsubmitted_path,
        &[6; 32],
        SqliteCheckpointStore::open(
            &directory
                .path()
                .join("cancel-recovery-unsubmitted-checkpoint.sqlite"),
        )
        .unwrap(),
    )
    .unwrap();
    cancel_recovery
        .import_recovery(&staged_backup, &[7; 32])
        .unwrap();
    let replacement_review =
        purity_swap_runtime::prepare_regtest_emergency_funding_cancel_with_replacement(
            &cancel_recovery,
            &trade,
            &limits,
            own,
            cancel_replacement_policy,
        )
        .unwrap();
    assert_eq!(replacement_review.body()["chain"]["source"], "electrum");
    assert_eq!(
        replacement_review.body()["chain"]["status"]["state"],
        "unspent"
    );
    assert_eq!(
        replacement_review.body()["replacement"]["previous_txid"],
        json!(cancel_txid)
    );
    let replacement_txid =
        purity_swap_runtime::stage_regtest_emergency_funding_cancel_with_replacement(
            &mut cancel_recovery,
            &trade,
            &limits,
            own,
            &replacement_review,
            |_| true,
            |intent, request| sign_funding_cancel(intent, request, &[input_key]),
        )
        .unwrap()
        .unwrap();
    let replacement_state = cancel_recovery.load(&trade).unwrap().unwrap().1;
    assert_eq!(
        replacement_state["funding_cancel"]["txid"],
        json!(cancel_txid)
    );
    let replacement = &replacement_state["funding_cancel_replacements"][0];
    assert_eq!(replacement["txid"], json!(replacement_txid));
    *submitted_cancel.lock().unwrap() = Some(original_emergency);
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_funding_cancel_with_replacement(
            &mut cancel_recovery,
            &trade,
            &limits,
            own,
            dispatch_policy,
            |_| panic!("older candidate in the mempool must stop the replacement"),
        )
        .unwrap(),
        purity_swap_runtime::EmergencyFundingCancelDispatch::Observed { status }
            if status["status"]["state"] == "cancel_mempool" && status["status"]["txid"] == json!(cancel_txid)
    ));
    submitted_cancel.lock().unwrap().take();
    let replacement_tx: Transaction =
        deserialize(&hex::decode(replacement["raw_hex"].as_str().unwrap()).unwrap()).unwrap();
    *expected_cancel.lock().unwrap() =
        Some((replacement_tx.clone(), Some(unsubmitted_path.clone())));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_funding_cancel_with_replacement(
            &mut cancel_recovery,
            &trade,
            &limits,
            own,
            dispatch_policy,
            |candidate| candidate["txid"] == json!(replacement_txid),
        )
        .unwrap(),
        purity_swap_runtime::EmergencyFundingCancelDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid }
        } if txid == replacement_txid
    ));
    assert_eq!(
        submitted_cancel
            .lock()
            .unwrap()
            .take()
            .unwrap()
            .compute_txid(),
        replacement_txid
    );
    expected_cancel.lock().unwrap().take();
    assert_eq!(
        cancel_recovery.load(&trade).unwrap().unwrap().1["electrum_cancel_replacement_dispatches"]
            [0]["state"],
        "unknown"
    );
    let unknown_replacement = cancel_recovery.load(&trade).unwrap().unwrap().1
        ["electrum_cancel_replacement_dispatches"]
        .clone();
    *expected_cancel.lock().unwrap() = Some((replacement_tx.clone(), Some(unsubmitted_path)));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_funding_cancel_with_replacement(
            &mut cancel_recovery, &trade, &limits, own, dispatch_policy,
            |candidate| candidate["txid"] == json!(replacement_txid),
        )
        .unwrap(),
        purity_swap_runtime::EmergencyFundingCancelDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid }
        } if txid == replacement_txid
    ));
    assert_eq!(
        submitted_cancel.lock().unwrap().take().unwrap(),
        replacement_tx
    );
    expected_cancel.lock().unwrap().take();
    assert_eq!(
        cancel_recovery.load(&trade).unwrap().unwrap().1["electrum_cancel_replacement_dispatches"],
        unknown_replacement
    );
    let quote = purity_swap_runtime::LocalCancelFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: cancel_policy.max_fee_sat,
        min_fee_increment_sat: cancel_policy.min_fee_increment_sat,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    };
    let before = cancel_source.load(&trade).unwrap();
    assert!(matches!(
        purity_swap_runtime::advance_recovered_regtest_cancel_with_quote(
            &mut cancel_source,
            &agreement,
            &wrong_profile,
            owner_script.clone(),
            quote,
            |_, _| panic!("only Electrum can authorize cancellation preparation"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(cancel_source.load(&trade).unwrap(), before);
    let request = purity_swap_runtime::advance_recovered_regtest_cancel_with_quote(
        &mut cancel_source,
        &agreement,
        own,
        owner_script.clone(),
        quote,
        |_, _| panic!("persist the abort before invoking the signer"),
    )
    .unwrap();
    assert_eq!(
        request,
        purity_swap_runtime::FundingCancelAgentStatus::CancelRequested
    );
    let paused = cancel_source.load(&trade).unwrap().unwrap();
    assert!(matches!(
        purity_swap_runtime::queue_regtest_funding_cancel_with_signer(
            &mut cancel_source,
            &agreement,
            paused.0,
            &wrong_profile,
            owner_script.clone(),
            cancel_policy,
            |_, _| panic!("fixed-fee signing must use Electrum"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(cancel_source.load(&trade).unwrap(), Some(paused));
    let prepared = purity_swap_runtime::advance_recovered_regtest_cancel_with_quote(
        &mut cancel_source,
        &agreement,
        own,
        owner_script.clone(),
        quote,
        |intent, request| sign_funding_cancel(intent, request, &[input_key]),
    )
    .unwrap();
    let purity_swap_runtime::FundingCancelAgentStatus::Queued(cancel_txid) = prepared else {
        panic!("ordinary cancellation did not queue after durable pause");
    };
    let (queued_revision, queued_state) = cancel_source.load(&trade).unwrap().unwrap();
    assert_eq!(queued_state["funding_cancel"]["txid"], json!(cancel_txid));
    assert!(matches!(
        advance_regtest_funding_recovery(&mut cancel_source, &agreement, own).unwrap(),
        purity_swap_runtime::FundingRecoveryStatus::Cancel(
            purity_swap_runtime::FundingCancelDispatchStatus::CancelNotFound
        )
    ));
    let candidates =
        poll_durable_regtest_queued_cancels(&mut cancel_source, &limits, [own, opposite]).unwrap();
    assert!(matches!(
        candidates.as_slice(),
        [purity_swap_runtime::RecoveryCancelOutcome {
            trade_id,
            status: RecoveryCancelStatus::Dispatched(Ok(
                purity_swap_runtime::FundingCancelDispatchStatus::CancelNotFound
            )),
        }] if trade_id == &trade
    ));
    let result = advance_regtest_funding_cancel_agent_with_reprice(
        &mut cancel_source,
        &agreement,
        own,
        LocalCancelReplacementPolicy {
            max_fee_sat: quote.max_fee_sat,
            min_fee_increment_sat: quote.min_fee_increment_sat,
        },
        |_, _| panic!("saved candidate must not sign again"),
        |_, revision, previous| {
            assert_eq!(revision, queued_revision);
            assert_eq!(
                previous.fee_sat.to_string(),
                queued_state["funding_cancel"]["fee_sat"]
            );
            Ok(None)
        },
    )
    .unwrap();
    assert!(matches!(
        result,
        purity_swap_runtime::FundingCancelAgentStatus::Recovery(
            purity_swap_runtime::FundingRecoveryStatus::Cancel(
                purity_swap_runtime::FundingCancelDispatchStatus::CancelNotFound
            )
        )
    ));
    assert_eq!(
        cancel_source.load(&trade).unwrap(),
        Some((queued_revision, queued_state.clone()))
    );
    assert!(submitted_cancel.lock().unwrap().is_none());
    assert!(cancel_source
        .pending(&trade)
        .unwrap()
        .iter()
        .any(|action| action.payload["type"] == "BROADCAST_CANCEL"
            && action.payload["txid"] == json!(cancel_txid)));
    let repriced_path = directory.path().join("repriced-cancel.sqlite");
    let repriced_checkpoint = directory.path().join("repriced-cancel-checkpoint.sqlite");
    for (source, copy) in [
        (&cancel_source_path, &repriced_path),
        (&cancel_source_checkpoint_path, &repriced_checkpoint),
    ] {
        rusqlite::Connection::open(source)
            .unwrap()
            .execute("VACUUM INTO ?1", [copy.to_str().unwrap()])
            .unwrap();
    }
    let mut repriced = Journal::open_guarded(
        &repriced_path,
        &[9; 32],
        SqliteCheckpointStore::open(&repriced_checkpoint).unwrap(),
    )
    .unwrap();
    use purity_swap_runtime::{
        FundingCancelAgentStatus, FundingCancelDispatchStatus, FundingRecoveryStatus,
    };
    let reprice = |journal: &mut Journal, sign: bool| {
        purity_swap_runtime::reprice_recovered_regtest_cancel_with_quote(
            journal,
            &agreement,
            own,
            owner_script.clone(),
            quote,
            |intent, request| {
                assert!(sign, "unavailable or insufficient quote must not sign");
                sign_funding_cancel(intent, request, &[input_key])
            },
        )
        .unwrap()
    };
    assert_eq!(
        reprice(&mut repriced, false),
        FundingCancelAgentStatus::Recovery(FundingRecoveryStatus::Cancel(
            FundingCancelDispatchStatus::CancelNotFound
        ))
    );
    refund_fee_multiplier.store(4, Ordering::Release);
    let FundingCancelAgentStatus::Queued(repriced_txid) = reprice(&mut repriced, true) else {
        panic!("higher eligible fee must queue one successor");
    };
    refund_fee_multiplier.store(1, Ordering::Release);
    assert_ne!(repriced_txid, cancel_txid);
    let (_, repriced_state) = repriced.load(&trade).unwrap().unwrap();
    assert_eq!(
        repriced_state["funding_cancel"],
        queued_state["funding_cancel"]
    );
    let latest = &repriced_state["funding_cancel_replacements"][0];
    assert_eq!(latest["previous_txid"], json!(cancel_txid));
    assert_eq!(latest["txid"], json!(repriced_txid));
    let repriced_signed: Transaction =
        deserialize(&hex::decode(latest["raw_hex"].as_str().unwrap()).unwrap()).unwrap();
    let repriced_wtxid = repriced_signed.compute_wtxid();
    let signed_cancel: Transaction = deserialize(
        &hex::decode(queued_state["funding_cancel"]["raw_hex"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    *submitted_cancel.lock().unwrap() = Some(signed_cancel.clone());
    assert_eq!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut repriced,
            &agreement,
            own,
            |_| panic!("an earlier candidate is already in the mempool"),
        )
        .unwrap(),
        FundingCancelDispatchStatus::CancelInMempool
    );
    assert_eq!(
        reprice(&mut repriced, false),
        FundingCancelAgentStatus::Recovery(FundingRecoveryStatus::Cancel(
            FundingCancelDispatchStatus::CancelInMempool
        ))
    );
    submitted_cancel.lock().unwrap().take();
    *expected_cancel.lock().unwrap() = Some((repriced_signed.clone(), None));
    assert_eq!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut repriced,
            &agreement,
            own,
            |review| {
                assert_eq!((review.txid, review.wtxid), (repriced_txid, repriced_wtxid));
                true
            },
        )
        .unwrap(),
        FundingCancelDispatchStatus::BroadcastUnknown
    );
    drop(repriced);
    let mut repriced = Journal::open_guarded(
        &repriced_path,
        &[9; 32],
        SqliteCheckpointStore::open(&repriced_checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(
        repriced.load(&trade).unwrap().unwrap().1["electrum_cancel_replacement_dispatches"][0]
            ["wtxid"],
        json!(repriced_wtxid)
    );
    assert_eq!(
        submitted_cancel
            .lock()
            .unwrap()
            .take()
            .unwrap()
            .compute_txid(),
        repriced_txid
    );
    expected_cancel.lock().unwrap().take();
    assert_eq!(
        reprice(&mut repriced, false),
        FundingCancelAgentStatus::Recovery(FundingRecoveryStatus::Cancel(
            FundingCancelDispatchStatus::CancelNotFound
        ))
    );
    // An unknown upload that left no cancel in the mempool is sent again,
    // byte for byte, after a new approval.
    *expected_cancel.lock().unwrap() = Some((repriced_signed.clone(), None));
    assert_eq!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut repriced,
            &agreement,
            own,
            |review| {
                assert_eq!((review.txid, review.wtxid), (repriced_txid, repriced_wtxid));
                true
            },
        )
        .unwrap(),
        FundingCancelDispatchStatus::BroadcastUnknown
    );
    assert_eq!(
        submitted_cancel.lock().unwrap().take().unwrap(),
        repriced_signed
    );
    expected_cancel.lock().unwrap().take();
    assert!(matches!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut cancel_source,
            &agreement,
            own,
            |review| {
                assert_eq!(review.txid, cancel_txid);
                false
            },
        )
        .unwrap(),
        purity_swap_runtime::FundingCancelDispatchStatus::LocalPolicyRejected
    ));
    assert_eq!(
        cancel_source.load(&trade).unwrap().unwrap().0,
        queued_revision
    );
    assert!(submitted_cancel.lock().unwrap().is_none());
    let cancel_wtxid = signed_cancel.compute_wtxid();
    *expected_cancel.lock().unwrap() = Some((signed_cancel, None));
    assert_eq!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut cancel_source,
            &agreement,
            own,
            |review| {
                assert_eq!((review.txid, review.wtxid), (cancel_txid, cancel_wtxid));
                assert_eq!(
                    review.fee_sat.to_string(),
                    queued_state["funding_cancel"]["fee_sat"]
                );
                true
            },
        )
        .unwrap(),
        purity_swap_runtime::FundingCancelDispatchStatus::BroadcastUnknown
    );
    drop(cancel_source);
    let mut cancel_source = Journal::open_guarded(
        &cancel_source_path,
        &[9; 32],
        SqliteCheckpointStore::open(&cancel_source_checkpoint_path).unwrap(),
    )
    .unwrap();
    let (_, cold_state) = cancel_source.load(&trade).unwrap().unwrap();
    assert_eq!(cold_state["electrum_cancel_dispatch"]["state"], "unknown");
    assert_eq!(
        cold_state["electrum_cancel_dispatch"]["wtxid"],
        json!(cancel_wtxid)
    );
    assert_eq!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut cancel_source,
            &agreement,
            own,
            |_| panic!("pending cancel must only be observed"),
        )
        .unwrap(),
        purity_swap_runtime::FundingCancelDispatchStatus::CancelInMempool
    );
    let submitted = submitted_cancel.lock().unwrap().take().unwrap();
    assert_eq!(submitted.compute_txid(), cancel_txid);
    expected_cancel.lock().unwrap().take();
    *expected_cancel.lock().unwrap() = Some((submitted.clone(), None));
    assert_eq!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            &mut cancel_source,
            &agreement,
            own,
            |review| {
                assert_eq!((review.txid, review.wtxid), (cancel_txid, cancel_wtxid));
                true
            },
        )
        .unwrap(),
        purity_swap_runtime::FundingCancelDispatchStatus::BroadcastUnknown
    );
    assert_eq!(submitted_cancel.lock().unwrap().take().unwrap(), submitted);
    expected_cancel.lock().unwrap().take();
    cancel_height.store(104, Ordering::Release);
    *submitted_cancel.lock().unwrap() = Some(submitted);
    let observe_cancellation = |journal: &mut Journal| {
        purity_swap_runtime::dispatch_queued_regtest_funding_cancel_with_electrum(
            journal,
            &agreement,
            own,
            |_| panic!("confirmed or moved cancel must only be observed"),
        )
        .unwrap()
    };
    assert_eq!(
        observe_cancellation(&mut cancel_source),
        purity_swap_runtime::FundingCancelDispatchStatus::CancelConfirmed
    );
    let block = header(1, 104).block_hash();
    assert_eq!(
        cancel_source.load(&trade).unwrap().unwrap().1["funding_cancel_confirmed_blocks"]
            [cancel_txid.to_string()],
        json!(block)
    );
    let market = purity_order_protocol::MarketLimits::new(
        limits.base_asset_profile,
        8,
        limits.base_max_money,
        limits.quote_asset_profile,
        8,
        limits.quote_max_money,
    )
    .unwrap();
    purity_swap_runtime::accept_order(&mut cancel_source, &order, &take, &accept, &market, utc())
        .unwrap();
    let cancellation_policy = purity_swap::CancellationPolicy {
        chain: purity_swap::SettlementChainRisk {
            min_confirmations: 1,
            min_chainwork_delta: 2,
            max_recent_reorg_depth: 0,
            max_age: 30,
        },
        max_clock_uncertainty: 0,
    };
    let cancellation = purity_swap_runtime::RegtestMakerCancellationRequest {
        agreement: &agreement,
        order: &order,
        limits: &market,
        backend: own,
        policy: &cancellation_policy,
        recent_reorg_depth: 0,
        clock_uncertainty_seconds: 0,
    };
    let reserved = cancel_source.load(order.id()).unwrap();
    let cancel_history = cancel_source.load(&trade).unwrap();
    let wrong_service = ElectrumBackend::from_runtime_profile(
        &format!("tcp://{}", wrong_profile_listener.local_addr().unwrap()),
        bitcoin_profile,
    )
    .unwrap();
    assert!(matches!(
        purity_swap_runtime::resolve_cancelled_regtest_maker_inventory(
            &purity_swap_runtime::RegtestMakerCancellationRequest {
                backend: &wrong_service,
                ..cancellation
            },
            &mut cancel_source,
            |_| panic!("wrong Electrum profile must not authorize inventory release"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(matches!(
        wrong_profile_listener.accept(),
        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock
    ));
    assert_eq!(cancel_source.load(&trade).unwrap(), cancel_history);
    assert!(
        purity_swap_runtime::resolve_cancelled_regtest_maker_inventory(
            &cancellation,
            &mut cancel_source,
            |review| {
                assert_eq!(
                    hex::encode(review.evidence.cancel_txid),
                    cancel_txid.to_string()
                );
                false
            },
        )
        .unwrap()
        .is_none()
    );
    assert_eq!(cancel_source.load(order.id()).unwrap(), reserved);
    let released = purity_swap_runtime::resolve_cancelled_regtest_maker_inventory(
        &cancellation,
        &mut cancel_source,
        |_| true,
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        released.resolution,
        purity_order_protocol::Resolution::CancelConfirmed
    );
    assert!(!released.already_recorded);
    submitted_cancel.lock().unwrap().take();
    assert_eq!(
        observe_cancellation(&mut cancel_source),
        purity_swap_runtime::FundingCancelDispatchStatus::ReorgPending
    );
    let (_, paused) = cancel_source.load(&trade).unwrap().unwrap();
    assert_eq!(paused["watch_reorg_pending"]["first"], true);
    assert_eq!(
        paused["funding_cancel_confirmed_blocks"][cancel_txid.to_string()],
        json!(block)
    );
    cancel_height.store(0, Ordering::Release);
    let funding_snapshot = journal.load(&trade).unwrap();
    let reviews = purity_swap_runtime::poll_durable_regtest_queued_fundings(
        &mut journal,
        &limits,
        Some(queue.risk),
    )
    .unwrap();
    assert!(reviews.iter().any(|review| review.trade_id == trade
        && matches!(
            review.status,
            purity_swap_runtime::RecoveryFundingDispatchStatus::NeedsFundingReview
        )));
    assert_eq!(journal.load(&trade).unwrap(), funding_snapshot);
    let mut imported = Journal::memory().unwrap();
    imported
        .import_recovery(
            &journal.export_recovery(&trade, &[42; 32]).unwrap(),
            &[42; 32],
        )
        .unwrap();
    assert_eq!(
        dispatch_recovered_regtest_funding(
            &mut imported,
            &agreement,
            (own, opposite),
            &queue,
            |_| panic!("isolated funding must not reach approval")
        )
        .unwrap(),
        FundingDispatchStatus::NoPending
    );
    assert!(imported.pending(&trade).unwrap().is_empty());
    assert_eq!(
        dispatch_recovered_regtest_funding(
            &mut journal,
            &agreement,
            (own, opposite),
            &queue,
            |review| {
                assert_eq!(review.txid, txid);
                assert!(review.fee_sat > 0);
                false
            }
        )
        .unwrap(),
        FundingDispatchStatus::LocalPolicyRejected
    );
    assert!(journal
        .load(&trade)
        .unwrap()
        .unwrap()
        .1
        .get("electrum_funding_dispatch")
        .is_none());
    let state = journal.load(&trade).unwrap().unwrap().1;
    let signed: Transaction =
        deserialize(&hex::decode(state["frozen_funding"]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    drop(journal);
    use std::os::unix::fs::PermissionsExt;
    let key_path = directory.path().join("journal.key");
    std::fs::write(&key_path, [9; 32]).unwrap();
    std::fs::set_permissions(&key_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    let base_path = directory.path().join("base.json");
    let quote_path = directory.path().join("quote.json");
    for (path, ticker, profile) in [
        (&base_path, "BTC1", purity_profile),
        (&quote_path, "BTC", bitcoin_profile),
    ] {
        std::fs::write(path, serde_json::to_vec(&json!({"asset_version":"1","ticker":ticker,"chain_profile":profile.id(),"decimals":"8"})).unwrap()).unwrap();
    }
    let config_path = directory.path().join("agent.json");
    let mut config = json!({"config_version":"1","journal_path":journal_path,"checkpoint_path":checkpoint_path,
        "journal_key_path":key_path,"base_asset_profile_path":base_path,"quote_asset_profile_path":quote_path,"base_dust_sat":546,"quote_dust_sat":546,
        "max_blocks":128,"interval_ms":1000,"bitcoin":connections["bitcoin"],"purity":connections["purity"],
        "funding_queue":{"trades":[{"trade_id":trade,"policy":{"inputs":[{"outpoint":point,"pubkey":owner}],"change_pubkey":owner,"risk":{
            "max_own_amount":risk.max_own_amount,"min_root_depth":risk.min_root_depth,"min_first_confirmations":risk.min_first_confirmations,
            "min_first_chainwork_delta":risk.min_first_chainwork_delta,"max_fee_sat":risk.max_fee_sat,"max_tip_age_seconds":risk.max_tip_age_seconds,
            "min_refund_headroom_seconds":risk.min_refund_headroom_seconds}}}]}});
    let run_agent = |config: &Value| {
        std::fs::write(&config_path, serde_json::to_vec(config).unwrap()).unwrap();
        let result = std::process::Command::new(env!("CARGO_BIN_EXE_purity_swap_regtest_agent"))
            .args(["--config", config_path.to_str().unwrap(), "--once"])
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };
    let review = run_agent(&config);
    assert_eq!(
        review["funding_candidates"],
        json!([{"trade_id":trade,"txid":txid,"wtxid":signed.compute_wtxid(),"queued":true,"submission":null}])
    );
    assert!(disclosed.lock().unwrap().is_empty());
    config["funding_dispatch"] = json!([{"trade_id":trade,"txid":txid,"wtxid":"11".repeat(32)}]);
    assert_eq!(
        run_agent(&config)["funding_dispatches"][0]["status"],
        "local_policy_rejected"
    );
    assert!(disclosed.lock().unwrap().is_empty());
    config["funding_dispatch"][0]["wtxid"] = json!(signed.compute_wtxid());
    let first_attempt = run_agent(&config);
    assert_eq!(
        first_attempt["funding_dispatches"][0]["status"],
        "broadcast_unknown"
    );
    assert_eq!(
        first_attempt["funding_candidates"][0]["submission"],
        "unknown"
    );
    assert_eq!(disclosed.lock().unwrap().len(), 1);
    // The unknown upload is not visible, so the approved dispatch re-sends
    // the identical transaction.
    assert_eq!(
        run_agent(&config)["funding_dispatches"][0]["status"],
        "broadcast_unknown"
    );
    let resent = disclosed.lock().unwrap().clone();
    assert_eq!(resent.len(), 2);
    assert_eq!(resent[0], resent[1]);
    let mut journal = Journal::open_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    for (indexed, status, uploads) in [
        (false, FundingDispatchStatus::BroadcastUnknown, 3),
        (true, FundingDispatchStatus::InMempool, 3),
    ] {
        visible.store(indexed, Ordering::Release);
        assert_eq!(
            dispatch_queued_regtest_funding_with_electrum(
                &mut journal,
                &agreement,
                (own, opposite),
                &queue,
                |_| {
                    assert!(!indexed, "a visible funding must only be observed");
                    true
                }
            )
            .unwrap(),
            status
        );
        assert_eq!(disclosed.lock().unwrap().len(), uploads);
        assert!(disclosed
            .lock()
            .unwrap()
            .iter()
            .all(|raw| *raw == resent[0]));
    }
    let package = journal.export_recovery(&trade, &[13; 32]).unwrap();
    let mut recovered = Journal::memory().unwrap();
    recovered.import_recovery(&package, &[13; 32]).unwrap();
    let recovered_state = recovered.load(&trade).unwrap().unwrap().1;
    assert_eq!(recovered_state["recovery_only"], true);
    assert_eq!(
        recovered_state["electrum_funding_dispatch"]["state"],
        "unknown"
    );
    assert_eq!(
        recovered_state["electrum_funding_dispatch"]["wtxid"],
        signed.compute_wtxid().to_string()
    );
    assert_eq!(
        dispatch_queued_regtest_funding_with_electrum(
            &mut recovered,
            &agreement,
            (own, opposite),
            &queue,
            |_| panic!("backup must remain read only")
        )
        .unwrap(),
        FundingDispatchStatus::NoPending
    );
    assert_eq!(disclosed.lock().unwrap().len(), 3);

    drop(journal);
    let cpfp_checkpoint = directory.path().join("cpfp-checkpoint.sqlite");
    std::fs::copy(&journal_path, &cpfp_path).unwrap();
    std::fs::copy(&checkpoint_path, &cpfp_checkpoint).unwrap();
    let open_cpfp = || {
        Journal::open_guarded(
            &cpfp_path,
            &[9; 32],
            SqliteCheckpointStore::open(&cpfp_checkpoint).unwrap(),
        )
        .unwrap()
    };
    let mut cpfp = open_cpfp();
    let change_vout = signed
        .output
        .iter()
        .position(|output| output.script_pubkey == owner_script)
        .unwrap() as u32;
    *cpfp_index.lock().unwrap() = Some(CpfpIndex {
        parent: signed.clone(),
        change_vout,
        child: None,
    });
    let child_policy = purity_swap_runtime::LocalCpfpFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 5_000,
        min_net_amount: 546,
        min_fee_increment_sat: 500,
        max_quote_age_seconds: 30,
    };
    let stored_child = |journal: &Journal, status| {
        let purity_swap_runtime::FundingCpfpPreparationStatus::Queued(txid) = status else {
            panic!("expected a signed owned-change child, got {status:?}");
        };
        let state = journal.load(&trade).unwrap().unwrap().1;
        let child = state["funding_cpfp_attempts"]
            .as_array()
            .unwrap()
            .last()
            .unwrap();
        assert_eq!(child["txid"], json!(txid));
        deserialize::<Transaction>(&hex::decode(child["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap()
    };
    refund_fee_multiplier.store(4, Ordering::Release);
    let status = purity_swap_runtime::advance_recovered_regtest_cpfp_with_quote(
        &mut cpfp,
        &agreement,
        own,
        &owner,
        child_policy,
        |intent, request| purity_swap::sign_cpfp(intent, request, &input_key),
    )
    .unwrap();
    let older = stored_child(&cpfp, status);
    cpfp_index.lock().unwrap().as_mut().unwrap().child = Some((older.clone(), 0));
    refund_fee_multiplier.store(9, Ordering::Release);
    let status = purity_swap_runtime::reprice_recovered_regtest_cpfp_with_quote(
        &mut cpfp,
        &agreement,
        own,
        &owner,
        child_policy,
        |intent, request| purity_swap::sign_cpfp(intent, request, &input_key),
    )
    .unwrap();
    let latest = stored_child(&cpfp, status);
    assert!(latest.output[0].value < older.output[0].value);
    refund_fee_multiplier.store(1, Ordering::Release);
    use purity_swap_runtime::FundingCpfpDispatchStatus as CpfpDispatch;
    let dispatch_policy = purity_swap_runtime::LocalCpfpDispatchPolicy {
        max_fee_sat: 5_000,
        min_fee_increment_sat: 500,
    };
    let latest_fee =
        signed.output[change_vout as usize].value.to_sat() - latest.output[0].value.to_sat();
    let fee_step = older.output[0].value.to_sat() - latest.output[0].value.to_sat();
    for policy in [
        purity_swap_runtime::LocalCpfpDispatchPolicy {
            max_fee_sat: latest_fee - 1,
            ..dispatch_policy
        },
        purity_swap_runtime::LocalCpfpDispatchPolicy {
            min_fee_increment_sat: fee_step + 1,
            ..dispatch_policy
        },
    ] {
        assert_eq!(
            purity_swap_runtime::dispatch_queued_regtest_funding_cpfp_with_electrum(
                &mut cpfp,
                &agreement,
                own,
                policy,
                |_| panic!("a local fee policy rejection must precede approval"),
            )
            .unwrap(),
            CpfpDispatch::LocalPolicyRejected
        );
    }
    assert!(cpfp_upload.lock().unwrap().is_none());
    let observed_only = purity_swap_runtime::poll_durable_regtest_queued_cpfps(
        &mut cpfp,
        &limits,
        [own, opposite],
        Some(dispatch_policy),
    )
    .unwrap();
    assert!(matches!(
        observed_only[0].status,
        purity_swap_runtime::RecoveryCpfpDispatchStatus::Dispatched(Ok(
            CpfpDispatch::LocalPolicyRejected
        ))
    ));
    let dispatch = |journal: &mut Journal, approved| {
        purity_swap_runtime::dispatch_queued_regtest_funding_cpfp_with_electrum(
            journal,
            &agreement,
            own,
            dispatch_policy,
            |review| {
                assert_eq!(
                    (review.txid, review.wtxid),
                    (latest.compute_txid(), latest.compute_wtxid())
                );
                assert_eq!(review.tip_hash, header(1, 105).block_hash());
                approved
            },
        )
        .unwrap()
    };
    assert_eq!(
        dispatch(&mut cpfp, false),
        CpfpDispatch::LocalPolicyRejected
    );
    assert!(cpfp_upload.lock().unwrap().is_none());
    assert!(matches!(
        purity_swap_runtime::dispatch_queued_regtest_funding_cpfp_with_electrum(
            &mut cpfp,
            &agreement,
            own,
            dispatch_policy,
            |_| {
                cpfp_index.lock().unwrap().as_mut().unwrap().child = None;
                true
            },
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(cpfp_upload.lock().unwrap().is_none());
    cpfp_index.lock().unwrap().as_mut().unwrap().child = Some((older.clone(), 0));
    assert_eq!(dispatch(&mut cpfp, true), CpfpDispatch::BroadcastUnknown);
    assert!(cpfp_upload.lock().unwrap().as_ref() == Some(&latest));
    drop(cpfp);
    let mut cpfp = open_cpfp();
    // An unknown upload asks for approval again and then re-sends the
    // identical child.
    assert_eq!(
        dispatch(&mut cpfp, false),
        CpfpDispatch::LocalPolicyRejected
    );
    assert!(cpfp_upload.lock().unwrap().take().as_ref() == Some(&latest));
    assert_eq!(dispatch(&mut cpfp, true), CpfpDispatch::BroadcastUnknown);
    assert!(cpfp_upload.lock().unwrap().as_ref() == Some(&latest));
    cpfp_index.lock().unwrap().as_mut().unwrap().child = None;
    use purity_swap_runtime::FundingCpfpObservationStatus as CpfpStatus;
    let poll_cpfp = |journal: &mut Journal| {
        purity_swap_runtime::reconcile_queued_regtest_funding_cpfp(journal, &agreement, own)
            .unwrap()
    };
    assert_eq!(poll_cpfp(&mut cpfp), CpfpStatus::NotFound);
    cpfp_index.lock().unwrap().as_mut().unwrap().child = Some((older, 0));
    let batch =
        purity_swap_runtime::poll_durable_regtest_cpfps(&mut cpfp, &limits, [own, opposite])
            .unwrap();
    assert!(matches!(
        batch[0].status,
        purity_swap_runtime::RecoveryCpfpStatus::Observed(Ok(CpfpStatus::OlderInMempool))
    ));
    cpfp_index.lock().unwrap().as_mut().unwrap().child = Some((latest.clone(), 0));
    assert_eq!(poll_cpfp(&mut cpfp), CpfpStatus::InMempool);
    let before = cpfp.load(&trade).unwrap();
    assert!(matches!(
        purity_swap_runtime::reconcile_queued_regtest_funding_cpfp(
            &mut cpfp,
            &agreement,
            &wrong_profile
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert!(cpfp.load(&trade).unwrap() == before);
    refund_phase.store(1, Ordering::Release);
    cpfp_index.lock().unwrap().as_mut().unwrap().child = Some((latest.clone(), 104));
    assert_eq!(poll_cpfp(&mut cpfp), CpfpStatus::Confirmed);
    let before = cpfp.load(&trade).unwrap().unwrap().1;
    assert_eq!(
        before["funding_confirmation"]["block_hash"],
        header(1, 100).block_hash().to_string()
    );
    assert_eq!(
        before["funding_cpfp_confirmed_blocks"][latest.compute_txid().to_string()],
        header(1, 104).block_hash().to_string()
    );
    let mut restored = Journal::memory().unwrap();
    restored
        .import_recovery(&cpfp.export_recovery(&trade, &[13; 32]).unwrap(), &[13; 32])
        .unwrap();
    cpfp_index.lock().unwrap().as_mut().unwrap().child = Some((latest, 0));
    let mut cycles = 0;
    purity_swap_runtime::run_durable_regtest_observation_loop(
        &mut restored,
        &limits,
        [own, opposite],
        128,
        Duration::from_millis(1),
        |cycle| {
            cycles += 1;
            assert!(matches!(
                cycle.cpfps[0].status,
                purity_swap_runtime::RecoveryCpfpStatus::Observed(Ok(CpfpStatus::ReorgPending))
            ));
            true
        },
    )
    .unwrap();
    assert_eq!(cycles, 1);
    let restored_state = restored.load(&trade).unwrap().unwrap().1;
    assert_eq!(
        restored_state["funding_cpfp_confirmed_blocks"],
        before["funding_cpfp_confirmed_blocks"]
    );
    assert_eq!(restored_state["watch_reorg_pending"]["first"], true);
    assert_eq!(
        restored_state["electrum_cpfp_dispatches"][0]["state"],
        "unknown"
    );
    assert!(restored.pending(&trade).unwrap().is_empty());
    *cpfp_index.lock().unwrap() = None;
    assert_eq!(disclosed.lock().unwrap().len(), 3);
    let mut journal = Journal::open_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    assert_eq!(
        reconcile_queued_regtest_funding(&mut journal, &agreement, own).unwrap(),
        FundingDispatchStatus::Confirmed
    );
    let assert_wrong_profile_funding_poll_rejected = |original: &Journal,
                                                      confirmation: &str,
                                                      leg: &str,
                                                      poll: &dyn Fn(
        &mut Journal,
    ) -> Result<
        FundingDispatchStatus,
        StageFundingError,
    >| {
        let package = original.export_recovery(&trade, &[13; 32]).unwrap();
        let mut copy = Journal::memory().unwrap();
        copy.import_recovery(&package, &[13; 32]).unwrap();
        let (_, before) = copy.load(&trade).unwrap().unwrap();
        assert!(before[confirmation].is_object());
        assert!(matches!(poll(&mut copy), Err(StageFundingError::Backend)));
        assert!(
            matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock),
            "funding reconciliation reached a retired RPC source for {confirmation}"
        );
        let (_, after) = copy.load(&trade).unwrap().unwrap();
        assert_eq!(after[confirmation], before[confirmation]);
        assert_eq!(after["watch_reorg_pending"][leg], true);
    };
    assert_wrong_profile_funding_poll_rejected(
        &journal,
        "funding_confirmation",
        "first",
        &|copy| reconcile_queued_regtest_funding(copy, &agreement, &wrong_profile),
    );
    let package = journal.export_recovery(&trade, &[13; 32]).unwrap();
    let mut monitor = Journal::memory().unwrap();
    monitor.import_recovery(&package, &[13; 32]).unwrap();
    let before = monitor.load(&trade).unwrap();
    let mut polls = 0;
    assert!(matches!(
        purity_swap_runtime::run_regtest_funding_reconcile_loop(
            &mut monitor,
            &agreement,
            &wrong_profile,
            Duration::from_millis(1),
            |_| {
                polls += 1;
                true
            },
        ),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(polls, 0);
    assert!(monitor.load(&trade).unwrap() == before);
    let unavailable =
        ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &profiles[0]).unwrap();
    assert!(matches!(
        purity_swap_runtime::run_regtest_funding_reconcile_loop(
            &mut monitor,
            &agreement,
            &unavailable,
            Duration::from_millis(1),
            |result| {
                assert!(matches!(result, Err(StageFundingError::Backend)));
                polls += 1;
                polls == 2
            },
        ),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(polls, 2);
    let (_, latest) = monitor.load(&trade).unwrap().unwrap();
    assert_eq!(latest["watch_reorg_pending"]["first"], true);
    assert_eq!(
        purity_swap_runtime::run_regtest_funding_reconcile_loop(
            &mut journal,
            &agreement,
            own,
            Duration::from_millis(1),
            |result| {
                assert!(matches!(result, Ok(FundingDispatchStatus::Confirmed)));
                true
            },
        )
        .unwrap(),
        FundingDispatchStatus::Confirmed
    );
    let (revision, mut paused) = journal.load(&trade).unwrap().unwrap();
    paused["watch_reorg_pending"]["first"] = true.into();
    // The fixture reveals the funding at an existing height without advancing the tip.
    paused["watch_cursors"]["first"]["next_height"] = "100".into();
    journal.commit(&trade, revision, &paused, &[]).unwrap();
    assert!(purity_swap_runtime::review_first_funded_regtest_watch(
        &mut journal,
        &agreement,
        own,
        opposite,
        1,
        |evidence| {
            assert_eq!(evidence.funding_outpoint, OutPoint::new(txid, 0));
            assert_eq!(evidence.funding_block, header(1, 100).block_hash());
            true
        },
    )
    .unwrap());
    let (_, reviewed) = journal.load(&trade).unwrap().unwrap();
    assert_eq!(reviewed["watch_reorg_pending"]["first"], false);
    assert_eq!(
        reviewed["watch_risk_reviews"][1]["kind"],
        "first-funded-watch-v1"
    );
    let notice =
        prepare_local_funding_notice(&mut journal, &limits, &trade, &keys(1), 60, utc()).unwrap();
    let participant_checkpoint = directory.path().join("participant-checkpoint.sqlite");
    let mut participant = Journal::create_guarded(
        &participant_path,
        &[9; 32],
        SqliteCheckpointStore::open(&participant_checkpoint).unwrap(),
    )
    .unwrap();
    participant.commit(&trade,0,&json!({"ready_sent":true,"ready_event_id":peer.id(),"ready_event":peer.value(),
        "watch_installed":true,"watch_plan":watch_plan(&agreement,&first,&second),"watch_cursors":caught_up_cursors(&first,&second),
        "signed_agreement_transcript":signed_transcript(&order,&take,&accept,utc()),"recovery_only":false}),
        &[Action{id:peer.id().into(),payload:json!({"type":"READY","event":peer.value()})}]).unwrap();
    record_peer_first_funding_notice(&mut participant, &agreement, &notice, utc()).unwrap();
    assert_eq!(
        purity_swap_runtime::reconcile_peer_first_regtest_funding(
            &mut participant,
            &agreement,
            own
        )
        .unwrap(),
        FundingDispatchStatus::Confirmed
    );
    assert_wrong_profile_funding_poll_rejected(
        &participant,
        "peer_first_funding_confirmation",
        "first",
        &|copy| {
            purity_swap_runtime::reconcile_peer_first_regtest_funding(
                copy,
                &agreement,
                &wrong_profile,
            )
        },
    );
    assert_wrong_profile_funding_poll_rejected(
        &participant,
        "peer_first_funding_confirmation",
        "first",
        &|copy| {
            let outcomes = purity_swap_runtime::poll_durable_regtest_peer_fundings(
                copy,
                &limits,
                [&wrong_profile, &wrong_profile],
            )
            .unwrap();
            match outcomes.into_iter().next().unwrap().status {
                purity_swap_runtime::RecoveryPeerFundingStatus::Observed(status) => status,
                other => panic!("unexpected batch funding observation {other:?}"),
            }
        },
    );
    let (revision, mut paused) = participant.load(&trade).unwrap().unwrap();
    paused["watch_reorg_pending"] = json!({"first":true,"second":false});
    paused["watch_cursors"]["first"]["next_height"] = "100".into();
    participant.commit(&trade, revision, &paused, &[]).unwrap();
    assert!(
        purity_swap_runtime::review_participant_first_funded_regtest_watch(
            &mut participant,
            &agreement,
            own,
            opposite,
            1,
            |evidence| {
                assert_eq!(evidence.funding_outpoint, OutPoint::new(txid, 0));
                true
            },
        )
        .unwrap()
    );
    let root = coinbase(2).compute_txid();
    let participant_input = OutPoint::new(root, 0);
    let locator = FundingInputLocator {
        outpoint: participant_input,
        root_txid: root,
        root_height: 1,
        root_vout: 0,
        intended_root_block: header(2, 1).block_hash(),
        opposite_root_block: header(1, 1).block_hash(),
        steps: vec![],
    };
    let mut fixed_second = copy_guarded_fixture(
        &participant_path,
        &participant_checkpoint,
        &directory.path().join("fixed-second-funding"),
    );
    assert!(matches!(
        prepare_regtest_funding_with_quote(
            &mut participant,
            &agreement,
            (own, opposite),
            FundingPreparationRequest {
                locators: std::slice::from_ref(&locator),
                input_pubkeys: &[owner],
                change_pubkey: owner,
                policy: LocalFundingPreparationPolicy {
                    risk,
                    quote: LocalFundingFeeQuotePolicy {
                        target_blocks: 2,
                        max_fee_sat: 700,
                        max_quote_age_seconds: 30,
                    },
                },
            },
            |intent, request, index| {
                Ok(purity_swap::sign_funding(intent, request, &[input_key], &input_key)?[index])
            },
        )
        .unwrap(),
        FundingPreparationStatus::Frozen { .. },
    ));
    let quoted_state = participant.load(&trade).unwrap().unwrap().1;
    let fixed = frozen_funding_candidate(&quoted_state);
    let first_leg = agreement.validated().first();
    let observe = || {
        (0..5)
            .find_map(|_| {
                let (observed, output) = own
                    .observe_confirmed_htlc_output(
                        OutPoint::new(txid, 0),
                        None,
                        &TxOut {
                            value: Amount::from_sat(first_leg.amount),
                            script_pubkey: first_leg.htlc.script_pubkey(),
                        },
                        1,
                        30,
                    )
                    .unwrap();
                let first = own
                    .observe_regtest_headers_at(
                        purity_profile.id(),
                        &[0, 1, output.inclusion().height],
                    )
                    .unwrap();
                assert!(first
                    .tip_observation()
                    .same_chain_state(observed.tip_observation()));
                let second = opposite
                    .observe_regtest_headers_at(bitcoin_profile.id(), &[0, 1])
                    .unwrap();
                let inputs = opposite
                    .recheck_regtest_funding_inputs(
                        own,
                        &fixed,
                        std::slice::from_ref(&locator),
                        &FundingInputPolicy {
                            intended_path: &second,
                            opposite_path: &first,
                            min_root_height: 0,
                            min_root_depth: 101,
                            now_utc: utc(),
                            max_age_seconds: 30,
                        },
                    )
                    .unwrap();
                [
                    first.tip_observation().observed_at_utc,
                    second.tip_observation().observed_at_utc,
                    output.checked_at_utc(),
                ]
                .into_iter()
                .all(|time| time == inputs.checked_at_utc())
                .then_some((first, second, output, inputs))
            })
            .expect("same-second first funding, inputs and tip snapshots")
    };
    let (first_path, second_path, first_output, inputs) = observe();
    let request = SecondFundingRequest {
        agreement: &agreement,
        ready: &funding_ready,
        first_notice: &notice,
        first_output: &first_output,
        inputs: &inputs,
        funding: &fixed,
        owned_change: &owner_script,
        local_identity: peer.author(),
        now_utc: inputs.checked_at_utc(),
        current_first: &first_path,
        current_second: &second_path,
        required_root_depth: 101,
        min_first_confirmations: 1,
        local_fee_cap: 700,
        local_policy: &risk,
        first_capabilities: own.funding_capabilities(&first_path).unwrap(),
        second_capabilities: opposite.funding_capabilities(&second_path).unwrap(),
    };
    let (revision, before) = fixed_second.load(&trade).unwrap().unwrap();
    assert!(matches!(
        stage_second_regtest_funding_with_backends(
            &mut fixed_second,
            revision,
            request,
            opposite,
            own,
            &[input_key],
            &input_key
        ),
        Err(StageFundingError::Backend),
    ));
    assert_eq!(fixed_second.load(&trade).unwrap(), Some((revision, before)));
    let fixed_id = stage_second_regtest_funding_with_backends(
        &mut fixed_second,
        revision,
        request,
        own,
        opposite,
        &[input_key],
        &input_key,
    )
    .unwrap();
    let (revision, state) = fixed_second.load(&trade).unwrap().unwrap();
    assert_eq!(state["frozen_funding"], quoted_state["frozen_funding"]);
    thread::sleep(Duration::from_millis(1050));
    let (first_path, second_path, first_output, inputs) = observe();
    assert_eq!(
        queue_second_regtest_funding_with_backends(
            &mut fixed_second,
            revision,
            SecondFundingRequest {
                inputs: &inputs,
                first_output: &first_output,
                current_first: &first_path,
                current_second: &second_path,
                now_utc: inputs.checked_at_utc(),
                ..request
            },
            own,
            opposite,
        )
        .unwrap(),
        fixed_id
    );
    assert!(second_funding.lock().unwrap().is_none());
    drop(fixed_second);
    let participant_queue = LocalFundingQueuePolicy {
        inputs: vec![OwnedFundingInput {
            outpoint: participant_input,
            pubkey: owner,
        }],
        ..queue.clone()
    };
    assert!(matches!(
        queue_regtest_frozen_funding(
            &mut participant,
            &agreement,
            (own, opposite),
            &participant_queue
        )
        .unwrap(),
        FundingQueueStatus::Queued { .. },
    ));
    let redeem_policy = LocalFirstRedeemFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 700,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    };
    assert!(matches!(
        prepare_regtest_first_redeem_with_electrum(
            &mut participant,
            &agreement,
            own,
            redeem_policy,
            |_, _, _| panic!("no observed public preimage"),
        )
        .unwrap(),
        ParticipantRecoveryStatus::Watching
    ));
    let (_, state) = participant.load(&trade).unwrap().unwrap();
    let second_tx: Transaction =
        deserialize(&hex::decode(state["frozen_funding"]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let second_point = owned_frozen_regtest_htlc_outpoint(&participant, &agreement).unwrap();
    let leg = agreement.validated().second();
    *second_funding.lock().unwrap() = Some(second_tx);
    let expected = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    opposite
        .observe_confirmed_htlc_output(second_point, None, &expected, 1, 30)
        .unwrap();
    assert_eq!(
        reconcile_queued_regtest_funding(&mut participant, &agreement, opposite).unwrap(),
        FundingDispatchStatus::Confirmed
    );
    let (revision, mut paused) = participant.load(&trade).unwrap().unwrap();
    paused["watch_reorg_pending"] = json!({"first":true,"second":true});
    paused["watch_cursors"]["second"]["next_height"] = "100".into();
    participant.commit(&trade, revision, &paused, &[]).unwrap();
    assert!(
        purity_swap_runtime::review_participant_both_funded_regtest_watch(
            &mut participant,
            &agreement,
            own,
            opposite,
            1,
            |evidence| {
                assert_eq!(evidence.first_outpoint, OutPoint::new(txid, 0));
                assert_eq!(evidence.second_outpoint, second_point);
                true
            },
        )
        .unwrap()
    );
    let second_notice =
        prepare_local_funding_notice(&mut participant, &limits, &trade, &keys(2), 60, utc())
            .unwrap();
    let (revision, _) = participant.load(&trade).unwrap().unwrap();
    drop(journal);
    let initiator_checkpoint = directory.path().join("initiator-checkpoint.sqlite");
    std::fs::copy(&journal_path, &initiator_path).unwrap();
    std::fs::copy(&checkpoint_path, &initiator_checkpoint).unwrap();
    let open_initiator = || {
        Journal::open_guarded(
            &initiator_path,
            &[9; 32],
            SqliteCheckpointStore::open(&initiator_checkpoint).unwrap(),
        )
        .unwrap()
    };
    let mut initiator = open_initiator();
    let mut journal = Journal::open_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    record_peer_second_funding_notice(&mut initiator, &agreement, &second_notice, utc()).unwrap();
    assert_eq!(
        reconcile_peer_second_regtest_funding(&mut initiator, &agreement, opposite).unwrap(),
        FundingDispatchStatus::Confirmed
    );
    assert_wrong_profile_funding_poll_rejected(
        &initiator,
        "peer_second_funding_confirmation",
        "second",
        &|copy| reconcile_peer_second_regtest_funding(copy, &agreement, &wrong_profile),
    );
    let (pause_revision, mut paused) = initiator.load(&trade).unwrap().unwrap();
    paused["watch_reorg_pending"]["second"] = true.into();
    paused["watch_cursors"]["second"]["next_height"] = "100".into();
    initiator
        .commit(&trade, pause_revision, &paused, &[])
        .unwrap();
    let review_context =
        purity_swap_runtime::load_watch_review_context(&initiator, &trade).unwrap();
    let chain_risk = ChainRisk {
        min_confirmations: 1,
        min_chainwork_delta: 2,
        mtp_advance: 10,
        mtp_lag: 10,
        confirmation_budget: 60,
        observation_budget: 60,
        reorg_margin: 60,
        fee_bump_margin: 60,
        max_age: 30,
        require_mempool: false,
        require_replacement: false,
    };
    let reveal_policy = json!({
        "reveal": RevealPolicy {
                first: chain_risk.clone(),
                second: chain_risk,
                latest_reveal: agreement.validated().latest_reveal_utc(),
                max_clock_uncertainty: 2,
            },
        "max_first_amount": agreement.validated().first().amount,
        "max_second_amount": leg.amount, "max_redeem_fee_sat": 700,
        "first_fee_budget_sat": 700, "second_fee_budget_sat": 700,
    });
    let preparation_policy = json!({
        "reveal_policy":reveal_policy, "quote_policy":{
            "target_blocks":redeem_policy.target_blocks, "max_fee_sat":redeem_policy.max_fee_sat,
            "min_net_amount_sat":redeem_policy.min_net_amount_sat,
            "max_quote_age_seconds":redeem_policy.max_quote_age_seconds,
        },
    });
    let policy: LocalSecondRedeemPreparationPolicy =
        serde_json::from_value(preparation_policy.clone()).unwrap();
    let mut initiator_config = config.clone();
    initiator_config["journal_path"] = json!(initiator_path);
    initiator_config["checkpoint_path"] = json!(initiator_checkpoint);
    let permissions = initiator_config.as_object_mut().unwrap();
    permissions.remove("funding_dispatch");
    permissions.remove("funding_queue");
    let signer_path = directory.path().join("initiator-redeem.key");
    let secret_path = directory.path().join("initiator-preimage.key");
    for (path, bytes) in [(&signer_path, keys(11)), (&secret_path, [7; 32])] {
        std::fs::write(path, bytes).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
    }
    initiator_config["second_redeem_preparation"] = json!({"preparation_policy":preparation_policy,
        "trades":[{"trade_id":trade,"key_path":signer_path,"secret_path":secret_path}]});
    drop(initiator);
    initiator_config["watch_review"] = json!({"trades":[{"trade_id":trade,"policy":{
        "scope":"both_funded_initiator","expected_review_count":review_context.review_count,
        "pause_context":review_context.pause_context,"utc_reserve_seconds":1}}]});
    let reviewed = run_agent(&initiator_config);
    assert_eq!(
        reviewed["watch_reviews"][0]["status"], "cleared",
        "{reviewed}"
    );
    assert_eq!(reviewed["second_redeem_candidates"], json!([]));
    let mut reopened = open_initiator();
    let before_wrong_profile = reopened.load(&trade).unwrap();
    let rejected = advance_recovered_regtest_second_redeem_with_quote(
        &mut reopened,
        &agreement,
        [&wrong_profile, &wrong_profile],
        &policy,
        &[7; 32],
        |_, _, _| panic!("wrong Electrum profile must not reach the signer"),
    );
    assert!(
        matches!(
            wrong_profile_listener.accept(),
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock
        ),
        "second-leg recovery reached a wrong Electrum endpoint"
    );
    assert!(matches!(rejected, Err(StageFundingError::Backend)));
    assert_eq!(reopened.load(&trade).unwrap(), before_wrong_profile);
    let mut direct_exposure = copy_guarded_fixture(
        &initiator_path,
        &initiator_checkpoint,
        &directory.path().join("fixed-exposure"),
    );
    drop(reopened);
    let preparation = run_agent(&initiator_config);
    assert_eq!(
        preparation["watch_reviews"][0]["status"],
        "already_reviewed"
    );
    let second_id: bitcoin::Txid = preparation["second_redeem_candidates"][0]["txid"]
        .as_str()
        .unwrap_or_else(|| {
            panic!(
                "expected an Initiator candidate: {}",
                preparation["second_redeem_preparations"]
            )
        })
        .parse()
        .unwrap();
    assert_eq!(
        preparation["second_redeem_preparations"][0]["status"],
        json!({"queued":second_id})
    );
    assert!(second_redeem.lock().unwrap().is_none());
    let mut initiator = open_initiator();
    let (_, prepared) = initiator.load(&trade).unwrap().unwrap();
    let mut evidence: purity_swap::RevealEvidence =
        serde_json::from_value(prepared["exposure_record"]["risk_evidence"].clone()).unwrap();
    let mut unsigned: Transaction = deserialize(
        &hex::decode(
            prepared["queued_second_redeem"]["raw_hex"]
                .as_str()
                .unwrap(),
        )
        .unwrap(),
    )
    .unwrap();
    unsigned.input[0].witness = Witness::new();
    let confirmed = |backend: &ElectrumBackend, leg: &purity_swap::ValidatedLeg, point| {
        let (observed, output) = backend
            .observe_confirmed_htlc_output(
                point,
                None,
                &TxOut {
                    value: Amount::from_sat(leg.amount),
                    script_pubkey: leg.htlc.script_pubkey(),
                },
                1,
                30,
            )
            .unwrap();
        let path = backend
            .observe_regtest_headers_at(&leg.chain_profile, &[0, output.inclusion().height])
            .unwrap();
        assert!(path
            .tip_observation()
            .same_chain_state(observed.tip_observation()));
        (path, output)
    };
    let (first_path, first_output) =
        confirmed(own, agreement.validated().first(), OutPoint::new(txid, 0));
    let (second_path, second_output) = confirmed(opposite, leg, second_point);
    evidence.first.observed_utc = first_output.checked_at_utc();
    evidence.second.observed_utc = second_output.checked_at_utc();
    let now = utc();
    let evidence = evaluate_reveal(
        &evidence.policy,
        &evidence.first,
        &evidence.second,
        now,
        now,
    )
    .unwrap();
    let (exposure_revision, before) = direct_exposure.load(&trade).unwrap().unwrap();
    let request = ExposureRequest {
        agreement: &agreement,
        first_output: &first_output,
        second_output: &second_output,
        current_first: &first_path,
        current_second: &second_path,
        first_capabilities: own.funding_capabilities(&first_path).unwrap(),
        second_capabilities: opposite.funding_capabilities(&second_path).unwrap(),
        evidence: &evidence,
        unsigned_redeem: &unsigned,
        secret: &[7; 32],
    };
    assert!(matches!(
        mark_regtest_secret_exposure_with_backends(
            &mut direct_exposure,
            exposure_revision,
            request,
            opposite,
            own
        ),
        Err(StageFundingError::Backend),
    ));
    assert_eq!(
        direct_exposure.load(&trade).unwrap(),
        Some((exposure_revision, before))
    );
    assert_eq!(
        mark_regtest_secret_exposure_with_backends(
            &mut direct_exposure,
            exposure_revision,
            request,
            own,
            opposite
        )
        .unwrap(),
        exposure_revision + 1
    );
    let (_, exposure) = direct_exposure.load(&trade).unwrap().unwrap();
    assert_eq!(
        exposure["exposure_record"]["redeem_txid"],
        second_id.to_string()
    );
    assert!(exposure.get("queued_second_redeem").is_none());
    assert!(second_redeem.lock().unwrap().is_none());
    drop(direct_exposure);
    assert_eq!(
        advance_recovered_regtest_second_redeem_with_quote(
            &mut initiator,
            &agreement,
            [own, opposite],
            &policy,
            &[7; 32],
            |_, _, _| panic!("must retain the original second redeem"),
        )
        .unwrap(),
        SecondRedeemPreparationStatus::AlreadyQueued(second_id)
    );
    let before_review = initiator.load(&trade).unwrap();
    let reviews = poll_durable_regtest_queued_second_redeems(
        &mut initiator,
        &limits,
        [&wrong_profile, &wrong_profile],
        Some(&policy.reveal_policy),
    )
    .unwrap();
    assert!(matches!(
        reviews[0].status,
        RecoverySecondRedeemDispatchStatus::NeedsRedeemReview
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(initiator.load(&trade).unwrap(), before_review);
    let mut imported = Journal::memory().unwrap();
    imported
        .import_recovery(
            &initiator.export_recovery(&trade, &[42; 32]).unwrap(),
            &[42; 32],
        )
        .unwrap();
    assert_eq!(
        dispatch_recovered_regtest_second_redeem(
            &mut imported,
            &agreement,
            [own, opposite],
            &policy.reveal_policy,
            |_| panic!("isolated redemption must not reach approval")
        )
        .unwrap(),
        RedeemDispatchStatus::NoPending
    );
    assert!(imported.pending(&trade).unwrap().is_empty());
    assert!(matches!(
        run_regtest_initiator_recovery_loop(
            &mut imported,
            &agreement,
            [own, opposite],
            Some(&policy.reveal_policy),
            Duration::from_millis(1),
            |_| panic!("recovery-only journal must not approve disclosure"),
            |_| panic!("recovery-only journal must not poll"),
        ),
        Err(StageFundingError::State)
    ));
    assert!(matches!(
        run_regtest_redeem_recovery_loop(
            &mut imported,
            &agreement,
            opposite,
            Duration::from_millis(1),
            |_| panic!("recovery-only journal must not poll"),
        ),
        Err(StageFundingError::State)
    ));
    assert!(matches!(
        run_regtest_initiator_recovery_loop(
            &mut initiator,
            &agreement,
            [own, opposite],
            None,
            Duration::ZERO,
            |_| panic!("zero interval must not reach approval"),
            |_| panic!("zero interval must not poll"),
        ),
        Err(StageFundingError::State)
    ));
    assert_eq!(
        run_regtest_initiator_recovery_loop(
            &mut initiator,
            &agreement,
            [own, opposite],
            None,
            Duration::from_millis(1),
            |_| panic!("observation-only recovery cannot approve disclosure"),
            |_| true,
        )
        .unwrap(),
        RedeemDispatchStatus::NotFound
    );
    assert_eq!(
        run_regtest_initiator_recovery_loop(
            &mut initiator,
            &agreement,
            [own, opposite],
            Some(&policy.reveal_policy),
            Duration::from_millis(1),
            |review| {
                assert_eq!(review.txid, second_id);
                false
            },
            |_| true,
        )
        .unwrap(),
        RedeemDispatchStatus::Rejected
    );
    assert!(second_redeem.lock().unwrap().is_none());
    let before = initiator.load(&trade).unwrap().unwrap().1;
    assert!(before.get("electrum_second_redeem_dispatch").is_none());
    assert!(before.get("reveal_dispatch_reviews").is_none());
    let second_wtxid = {
        let raw = before["queued_second_redeem"]["raw_hex"].as_str().unwrap();
        let candidate: Transaction = deserialize(&hex::decode(raw).unwrap()).unwrap();
        candidate.compute_wtxid()
    };
    drop(initiator);
    initiator_config
        .as_object_mut()
        .unwrap()
        .remove("second_redeem_preparation");
    initiator_config["second_redeem_dispatch"] = json!({
        "reveal_policy":reveal_policy,
        "trades":[{"trade_id":trade,"txid":second_id,"wtxid":"11".repeat(32),"max_fee_sat":700}]
    });
    let denied = run_agent(&initiator_config);
    assert_eq!(denied["second_redeem_dispatches"][0]["status"], "rejected");
    assert_eq!(
        denied["second_redeem_candidates"][0]["wtxid"],
        json!(second_wtxid)
    );
    assert_eq!(
        denied["second_redeem_candidates"][0]["submission"],
        Value::Null
    );
    assert!(second_redeem.lock().unwrap().is_none());
    second_redeem_phase.store(1, Ordering::Release);
    initiator_config["second_redeem_dispatch"]["trades"][0]["wtxid"] = json!(second_wtxid);
    let submitted = run_agent(&initiator_config);
    assert_eq!(
        submitted["second_redeem_dispatches"][0]["status"],
        "unknown"
    );
    assert_eq!(
        submitted["second_redeem_candidates"][0]["submission"],
        "unknown"
    );
    initiator_config
        .as_object_mut()
        .unwrap()
        .remove("second_redeem_dispatch");
    let revoked = run_agent(&initiator_config);
    assert_eq!(revoked["second_redeem_dispatches"][0]["status"], "unknown");
    assert_eq!(
        revoked["second_redeem_candidates"][0]["txid"],
        json!(second_id)
    );
    let second_reprice_checkpoint = directory.path().join("second-reprice-checkpoint.sqlite");
    std::fs::copy(&initiator_path, &second_reprice_path).unwrap();
    std::fs::copy(&initiator_checkpoint, &second_reprice_checkpoint).unwrap();
    let open_second_reprice = || {
        Journal::open_guarded(
            &second_reprice_path,
            &[9; 32],
            SqliteCheckpointStore::open(&second_reprice_checkpoint).unwrap(),
        )
        .unwrap()
    };
    let mut initiator = open_initiator();
    for (phase, expected) in [
        (1, RedeemDispatchStatus::Unknown),
        (2, RedeemDispatchStatus::InMempool),
        (3, RedeemDispatchStatus::Confirmed),
    ] {
        second_redeem_phase.store(phase, Ordering::Release);
        assert_eq!(
            dispatch_queued_regtest_second_redeem_with_electrum(
                &mut initiator,
                &agreement,
                [own, opposite],
                &policy.reveal_policy,
                |_| {
                    // An unknown upload is re-sent after a new approval.
                    assert_eq!(phase, 1, "a visible candidate must only be observed");
                    true
                },
            )
            .unwrap(),
            expected
        );
        if phase == 2 {
            let before = initiator.load(&trade).unwrap();
            refund_fee_multiplier.store(2, Ordering::Release);
            let mut calls = 0;
            let result = purity_swap_runtime::reprice_recovered_regtest_second_redeem_with_quote(
                &mut initiator,
                &agreement,
                opposite,
                purity_swap_runtime::LocalSecondRedeemReplacementQuotePolicy {
                    quote_policy: redeem_policy,
                    min_fee_increment_sat: 50,
                },
                |intent, unsigned, context| {
                    assert!(!context.first_leg);
                    assert_eq!(intent.prevout, second_point);
                    assert!(unsigned.unsigned_tx.input[0].witness.is_empty());
                    calls += 1;
                    Err(purity_swap::Error::Contract)
                },
            );
            refund_fee_multiplier.store(1, Ordering::Release);
            assert!(matches!(
                result,
                Err(StageFundingError::Binding(purity_swap::Error::Contract))
            ));
            assert_eq!(calls, 1);
            assert!(initiator.load(&trade).unwrap() == before);

            let mut repriced = open_second_reprice();
            let replacement_policy = purity_swap_runtime::LocalSecondRedeemReplacementQuotePolicy {
                quote_policy: redeem_policy,
                min_fee_increment_sat: 50,
            };
            assert!(matches!(
                purity_swap_runtime::reprice_recovered_regtest_second_redeem_with_quote(
                    &mut repriced,
                    &agreement,
                    opposite,
                    replacement_policy,
                    |_, _, _| panic!("private or unrecorded second redeem must not be repriced"),
                ),
                Err(StageFundingError::State)
            ));
            let reconcile = |journal: &mut Journal| {
                reconcile_queued_regtest_second_redeem(journal, &agreement, opposite).unwrap()
            };
            assert_eq!(reconcile(&mut repriced), RedeemDispatchStatus::InMempool);
            refund_fee_multiplier.store(2, Ordering::Release);
            let replacement =
                purity_swap_runtime::reprice_recovered_regtest_second_redeem_with_quote(
                    &mut repriced,
                    &agreement,
                    opposite,
                    replacement_policy,
                    |intent, unsigned, _| sign_htlc_spend(intent, unsigned, &keys(11)),
                )
                .unwrap();
            refund_fee_multiplier.store(1, Ordering::Release);
            let purity_swap_runtime::SecondRedeemReplacementPreparationStatus::Queued(replacement) =
                replacement
            else {
                panic!("expected second-leg replacement");
            };
            let queued = repriced.load(&trade).unwrap().unwrap().1;
            assert_eq!(
                queued["second_redeem_replacements"][0]["previous_txid"],
                json!(second_id)
            );
            let policies = std::collections::BTreeMap::from([(trade.clone(), replacement_policy)]);
            let batch =
                purity_swap_runtime::poll_durable_regtest_queued_second_redeems_with_replacements(
                    &mut repriced,
                    &limits,
                    [own, opposite],
                    Some(&policy.reveal_policy),
                    &policies,
                )
                .unwrap();
            assert!(matches!(
                batch[0].status,
                RecoverySecondRedeemDispatchStatus::Dispatched(Ok(
                    RedeemDispatchStatus::OlderCandidateInMempool
                ))
            ));
            assert!(second_redeem_replacement.lock().unwrap().is_none());
            let dispatch = |journal: &mut Journal, approved| {
                dispatch_queued_regtest_second_redeem_with_electrum(
                    journal,
                    &agreement,
                    [own, opposite],
                    &policy.reveal_policy,
                    |review| {
                        assert_eq!(review.txid, replacement);
                        assert_eq!(review.first_tip, header(1, 105).block_hash());
                        assert_eq!(review.second_tip, header(2, 105).block_hash());
                        approved
                    },
                )
                .unwrap()
            };
            assert_eq!(
                dispatch(&mut repriced, false),
                RedeemDispatchStatus::Rejected
            );
            assert!(matches!(
                dispatch_queued_regtest_second_redeem_with_electrum(
                    &mut repriced,
                    &agreement,
                    [own, opposite],
                    &policy.reveal_policy,
                    |_| {
                        refund_phase.store(2, Ordering::Release);
                        true
                    },
                ),
                Err(StageFundingError::Backend)
            ));
            refund_phase.store(1, Ordering::Release);
            assert!(repriced
                .load(&trade)
                .unwrap()
                .unwrap()
                .1
                .get("electrum_second_redeem_replacement_dispatches")
                .is_none());
            assert!(second_redeem_replacement.lock().unwrap().is_none());
            assert_eq!(dispatch(&mut repriced, true), RedeemDispatchStatus::Unknown);
            let archive = repriced.export_recovery(&trade, &[13; 32]).unwrap();
            drop(repriced);
            let mut observe_config = initiator_config.clone();
            observe_config["journal_path"] = json!(second_reprice_path);
            observe_config["checkpoint_path"] = json!(second_reprice_checkpoint);
            let observed = run_agent(&observe_config);
            assert_eq!(observed["second_redeem_dispatches"][0]["status"], "unknown");
            assert_eq!(
                observed["second_redeem_candidates"][0]["txid"],
                json!(replacement)
            );
            assert_eq!(
                observed["second_redeem_candidates"][0]["submission"],
                "unknown"
            );
            let mut repriced = open_second_reprice();
            assert_eq!(reconcile(&mut repriced), RedeemDispatchStatus::Unknown);
            let mut restored = Journal::memory().unwrap();
            restored.import_recovery(&archive, &[13; 32]).unwrap();
            assert!(restored.pending(&trade).unwrap().is_empty());
            assert_eq!(reconcile(&mut restored), RedeemDispatchStatus::Unknown);
            second_redeem_phase.store(5, Ordering::Release);
            assert_eq!(reconcile(&mut repriced), RedeemDispatchStatus::InMempool);
            second_redeem_phase.store(6, Ordering::Release);
            assert_eq!(reconcile(&mut repriced), RedeemDispatchStatus::Confirmed);
            assert_eq!(
                repriced.load(&trade).unwrap().unwrap().1["second_redeem_confirmed_blocks"]
                    [replacement.to_string()],
                header(2, 104).block_hash().to_string()
            );
            second_redeem_phase.store(2, Ordering::Release);
            assert_eq!(
                reconcile(&mut repriced),
                RedeemDispatchStatus::RevalidationRequired
            );
        }
    }
    assert_eq!(
        initiator.load(&trade).unwrap().unwrap().1["second_redeem_confirmation"]["block_hash"],
        header(2, 104).block_hash().to_string()
    );
    let archived = initiator.export_recovery(&trade, &[13; 32]).unwrap();
    let mut recovery = Journal::memory().unwrap();
    recovery.import_recovery(&archived, &[13; 32]).unwrap();
    let restored = recovery.load(&trade).unwrap().unwrap().1;
    assert_eq!(
        restored["electrum_second_redeem_dispatch"]["wtxid"],
        json!(second_wtxid)
    );
    assert_eq!(
        dispatch_queued_regtest_second_redeem_with_electrum(
            &mut recovery,
            &agreement,
            [own, opposite],
            &policy.reveal_policy,
            |_| panic!("recovery copy must not authorize initial disclosure"),
        )
        .unwrap(),
        RedeemDispatchStatus::NoPending,
    );
    assert!(matches!(
        reconcile_queued_regtest_second_redeem(&mut recovery, &agreement, &wrong_profile),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(
        recovery.load(&trade).unwrap().unwrap().1["second_redeem_confirmation"],
        restored["second_redeem_confirmation"]
    );
    second_redeem_phase.store(0, Ordering::Release);
    assert_eq!(
        reconcile_queued_regtest_second_redeem(&mut initiator, &agreement, opposite).unwrap(),
        RedeemDispatchStatus::NotFound
    );
    let latest = initiator.load(&trade).unwrap().unwrap().1;
    assert_eq!(latest["watch_reorg_pending"]["second"], true);
    assert_eq!(
        latest["second_redeem_confirmation"],
        restored["second_redeem_confirmation"]
    );
    assert!(latest.get("second_redeem_orphaned").is_none());
    second_redeem_phase.store(2, Ordering::Release);
    let original = second_redeem.lock().unwrap().clone().unwrap();
    let mut wrong_witness = original.clone();
    wrong_witness.input[0].witness.push([1u8]);
    assert_eq!(wrong_witness.compute_txid(), original.compute_txid());
    *second_redeem.lock().unwrap() = Some(wrong_witness);
    assert!(matches!(
        reconcile_queued_regtest_second_redeem(&mut initiator, &agreement, opposite),
        Err(StageFundingError::State)
    ));
    *second_redeem.lock().unwrap() = Some(original);
    assert_eq!(
        reconcile_queued_regtest_second_redeem(&mut initiator, &agreement, opposite).unwrap(),
        RedeemDispatchStatus::InMempool
    );
    assert_eq!(
        initiator.load(&trade).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
    let offline = TcpListener::bind("127.0.0.1:0").unwrap();
    let offline_endpoint = format!("tcp://{}", offline.local_addr().unwrap());
    drop(offline);
    let offline_second =
        ElectrumBackend::from_runtime_profile(&offline_endpoint, &profiles[1]).unwrap();
    let mut initiator_outage_polls = 0;
    assert!(matches!(
        run_regtest_initiator_recovery_loop(
            &mut initiator,
            &agreement,
            [own, &offline_second],
            Some(&policy.reveal_policy),
            Duration::from_millis(1),
            |_| panic!("backend outage cannot reach approval"),
            |result| {
                assert!(matches!(result, Err(StageFundingError::Backend)));
                initiator_outage_polls += 1;
                initiator_outage_polls == 2
            },
        ),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(initiator_outage_polls, 2);
    assert!(matches!(
        purity_swap_runtime::observe_regtest_redeem_secret_with_backend(
            &agreement,
            second_point,
            &wrong_profile,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    let observed = purity_swap_runtime::observe_regtest_redeem_secret_with_backend(
        &agreement,
        second_point,
        opposite,
    )
    .unwrap();
    assert_eq!(observed, ([7; 32], second_id));
    let (_, preimage, source) =
        purity_swap_runtime::observe_and_record_regtest_secret_with_backend(
            &mut participant,
            revision,
            &agreement,
            second_point,
            opposite,
        )
        .unwrap();
    assert_eq!((preimage, source), observed);
    assert_eq!(
        purity_swap_runtime::reconcile_regtest_observed_secret_source(
            &mut participant,
            &agreement,
            second_point,
            opposite,
        )
        .unwrap(),
        purity_swap_runtime::SecretSourceStatus::InMempool,
    );
    drop(participant);
    let fixed_redeem_path = directory.path().join("fixed-first-redeem.sqlite");
    let fixed_redeem_checkpoint = directory
        .path()
        .join("fixed-first-redeem-checkpoint.sqlite");
    std::fs::copy(&participant_path, &fixed_redeem_path).unwrap();
    std::fs::copy(&participant_checkpoint, &fixed_redeem_checkpoint).unwrap();
    let mut fixed_redeem = Journal::open_guarded(
        &fixed_redeem_path,
        &[9; 32],
        SqliteCheckpointStore::open(&fixed_redeem_checkpoint).unwrap(),
    )
    .unwrap();
    let recovery = ParticipantRecoveryContext {
        agreement: &agreement,
        second_outpoint: second_point,
        second_backend: Some(opposite),
        first_backend: own,
        max_blocks: 128,
        interval: Duration::from_millis(1),
    };
    assert!(matches!(
        advance_regtest_participant_recovery(
            &mut fixed_redeem,
            &agreement,
            second_point,
            Some(opposite),
            own,
            128,
            |_, _| Ok(second_id),
        ),
        Err(StageFundingError::State),
    ));
    let queued = run_regtest_participant_recovery_loop(
        &mut fixed_redeem,
        recovery,
        |journal, _| match purity_swap_runtime::prepare_regtest_first_redeem_with_fee(
            journal,
            &agreement,
            own,
            500,
            700,
            |intent, unsigned, _| {
                [30, 32]
                    .into_iter()
                    .find_map(|key| sign_htlc_spend(intent, unsigned, &keys(key)).ok())
                    .ok_or(purity_swap::Error::Contract)
            },
        )? {
            ParticipantRecoveryStatus::Queued(txid) => Ok(txid),
            _ => Err(StageFundingError::State),
        },
        |_| true,
    )
    .unwrap();
    let ParticipantRecoveryStatus::Queued(fixed_id) = queued else {
        panic!("expected the first redeem to be queued at the approved fixed fee");
    };
    let (_, fixed_state) = fixed_redeem.load(&trade).unwrap().unwrap();
    let raw = fixed_state["queued_first_redeem"]["raw_hex"]
        .as_str()
        .unwrap();
    let fixed_signed: Transaction = deserialize(&hex::decode(raw).unwrap()).unwrap();
    assert_eq!(fixed_signed.compute_txid(), fixed_id);
    assert_eq!(
        agreement.validated().first().amount - fixed_signed.output[0].value.to_sat(),
        500
    );
    assert_eq!(
        run_regtest_participant_recovery_loop(
            &mut fixed_redeem,
            recovery,
            |_, _| panic!("a queued first redemption must not sign again"),
            |_| true,
        )
        .unwrap(),
        ParticipantRecoveryStatus::Redeem(RedeemDispatchStatus::NotFound),
    );
    assert!(matches!(
        run_regtest_redeem_recovery_loop(
            &mut fixed_redeem,
            &agreement,
            own,
            Duration::ZERO,
            |_| panic!("zero interval must not poll"),
        ),
        Err(StageFundingError::State)
    ));
    assert_eq!(
        run_regtest_redeem_recovery_loop(
            &mut fixed_redeem,
            &agreement,
            own,
            Duration::from_millis(1),
            |_| true,
        )
        .unwrap(),
        RedeemDispatchStatus::NotFound
    );
    assert!(first_redeem.lock().unwrap().is_none());
    assert!(fixed_redeem
        .load(&trade)
        .unwrap()
        .unwrap()
        .1
        .get("electrum_first_redeem_dispatch")
        .is_none());
    drop(fixed_redeem);
    let leg = agreement.validated().first();
    let expected_output = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    let (redeem_path, confirmed_output) = own
        .observe_confirmed_htlc_output(
            fixed_signed.input[0].previous_output,
            None,
            &expected_output,
            1,
            30,
        )
        .unwrap();
    std::fs::copy(&participant_path, &fixed_redeem_path).unwrap();
    std::fs::copy(&participant_checkpoint, &fixed_redeem_checkpoint).unwrap();
    let mut fixed_redeem = Journal::open_guarded(
        &fixed_redeem_path,
        &[9; 32],
        SqliteCheckpointStore::open(&fixed_redeem_checkpoint).unwrap(),
    )
    .unwrap();
    let (revision, before) = fixed_redeem.load(&trade).unwrap().unwrap();
    let mut unsigned = fixed_signed.clone();
    unsigned.input[0].witness = Witness::new();
    let pair = agreement.validate_ready_pair(&local, &peer, utc()).unwrap();
    let request = ObservedSpendRequest {
        agreement: &agreement,
        ready: &pair,
        first_leg: true,
        refund: false,
        output: &confirmed_output,
        current_path: &redeem_path,
        local_identity: peer.author(),
        now_utc: utc(),
        unsigned_tx: &unsigned,
        local_fee_cap: 700,
    };
    let key = [30, 32]
        .into_iter()
        .map(keys)
        .find(|candidate| {
            let secret = SecretKey::from_slice(candidate).unwrap();
            PublicKey::new(secret.public_key(&Secp256k1::new())).to_string()
                == agreement.validated().terms()["first"]["redeem_pubkey"]
        })
        .unwrap();
    assert!(matches!(
        queue_observed_regtest_first_redeem_with_backend(
            &mut fixed_redeem,
            revision,
            second_point,
            request,
            opposite,
            &key,
        ),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(fixed_redeem.load(&trade).unwrap(), Some((revision, before)));
    let offline_first =
        ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", purity_profile).unwrap();
    let before = fixed_redeem.load(&trade).unwrap();
    for (first, second) in [(opposite, None), (own, Some(own))] {
        assert!(matches!(
            advance_regtest_participant_recovery(
                &mut fixed_redeem,
                &agreement,
                second_point,
                second,
                first,
                128,
                |_, _| panic!("a wrong Electrum chain must not reach preparation"),
            ),
            Err(StageFundingError::Backend),
        ));
        assert_eq!(fixed_redeem.load(&trade).unwrap(), before);
    }
    let mut restored = Journal::memory().unwrap();
    restored
        .import_recovery(
            &fixed_redeem.export_recovery(&trade, &[43; 32]).unwrap(),
            &[43; 32],
        )
        .unwrap();
    assert!(matches!(
        advance_regtest_participant_recovery(
            &mut restored,
            &agreement,
            second_point,
            None,
            own,
            128,
            |_, _| panic!("an isolated recovery must not sign"),
        ),
        Err(StageFundingError::State),
    ));
    assert!(matches!(
        advance_regtest_participant_recovery(
            &mut fixed_redeem,
            &agreement,
            second_point,
            None,
            &offline_first,
            128,
            |journal, revision| queue_observed_regtest_first_redeem_with_backend(
                journal,
                revision,
                second_point,
                request,
                &offline_first,
                &key,
            ),
        ),
        Err(StageFundingError::Backend),
    ));
    let paused = fixed_redeem.load(&trade).unwrap().unwrap().1;
    assert_eq!(paused["watch_reorg_pending"]["first"], true);
    assert!(paused.get("observed_secret").is_some());
    assert!(paused.get("queued_first_redeem").is_none());
    let recovery = ParticipantRecoveryContext {
        second_backend: None,
        ..recovery
    };
    assert!(matches!(
        run_regtest_participant_recovery_loop(
            &mut fixed_redeem,
            recovery,
            |_, _| Err(StageFundingError::State),
            |_| false,
        ),
        Err(StageFundingError::State),
    ));
    let mut prepare_attempts = 0;
    let status = run_regtest_participant_recovery_loop(
        &mut fixed_redeem,
        recovery,
        |journal, revision| {
            prepare_attempts += 1;
            if prepare_attempts == 1 {
                return Err(StageFundingError::Binding(purity_swap::Error::Risk));
            }
            queue_observed_regtest_first_redeem_with_backend(
                journal,
                revision,
                second_point,
                request,
                own,
                &key,
            )
        },
        |result| matches!(result, Ok(ParticipantRecoveryStatus::Queued(_))),
    )
    .unwrap();
    assert_eq!(status, ParticipantRecoveryStatus::Queued(fixed_id));
    assert_eq!(prepare_attempts, 2);
    let mut backend_failures = 0;
    assert!(matches!(
        run_regtest_participant_recovery_loop(
            &mut fixed_redeem,
            ParticipantRecoveryContext {
                first_backend: &offline_first,
                ..recovery
            },
            |_, _| panic!("an existing candidate must not sign again"),
            |result| {
                assert!(matches!(result, Err(StageFundingError::Backend)));
                backend_failures += 1;
                backend_failures == 2
            },
        ),
        Err(StageFundingError::Backend),
    ));
    assert_eq!(backend_failures, 2);
    assert!(first_redeem.lock().unwrap().is_none());
    assert_eq!(
        fixed_redeem.load(&trade).unwrap().unwrap().1["queued_first_redeem"],
        fixed_state["queued_first_redeem"],
    );
    drop(fixed_redeem);
    let mut participant = Journal::open_guarded(
        &participant_path,
        &[9; 32],
        SqliteCheckpointStore::open(&participant_checkpoint).unwrap(),
    )
    .unwrap();
    let redeem = purity_swap_runtime::advance_recovered_regtest_first_redeem_with_quote(
        &mut participant,
        &agreement,
        own,
        redeem_policy,
        |intent, unsigned, _| {
            let redeem_key = [30u8, 32]
                .into_iter()
                .map(keys)
                .find(|key| sign_htlc_spend(intent, unsigned, key).is_ok())
                .unwrap();
            sign_htlc_spend(intent, unsigned, &redeem_key)
        },
    )
    .unwrap();
    let ParticipantRecoveryStatus::Queued(redeem) = redeem else {
        panic!("expected first redemption queued");
    };
    assert!(matches!(
        prepare_regtest_first_redeem_with_electrum(
            &mut participant, &agreement, own, redeem_policy,
            |_, _, _| panic!("never re-sign original candidate"),
        ).unwrap(),
        ParticipantRecoveryStatus::Queued(prior) if prior == redeem
    ));
    assert_eq!(
        dispatch_queued_regtest_first_redeem_with_electrum(
            &mut participant,
            &agreement,
            own,
            700,
            |review| {
                assert_eq!(review.txid, redeem);
                assert!(review.fee_sat > 0);
                false
            },
        )
        .unwrap(),
        RedeemDispatchStatus::Rejected
    );
    assert!(participant
        .load(&trade)
        .unwrap()
        .unwrap()
        .1
        .get("electrum_first_redeem_dispatch")
        .is_none());
    let wtxid = {
        let state = participant.load(&trade).unwrap().unwrap().1;
        let signed: Transaction = deserialize(
            &hex::decode(state["queued_first_redeem"]["raw_hex"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        signed.compute_wtxid()
    };
    let redeem_recovery_path = directory.path().join("redeem-recovery.sqlite");
    let redeem_recovery_checkpoint = directory.path().join("redeem-recovery-checkpoint.sqlite");
    let mut redeem_recovery = Journal::create_guarded(
        &redeem_recovery_path,
        &[14; 32],
        SqliteCheckpointStore::open(&redeem_recovery_checkpoint).unwrap(),
    )
    .unwrap();
    redeem_recovery
        .import_recovery(
            &participant.export_recovery(&trade, &[13; 32]).unwrap(),
            &[13; 32],
        )
        .unwrap();
    *emergency_upload.lock().unwrap() = Some((redeem_recovery_path.clone(), false));
    use purity_swap_runtime::EmergencyFirstRedeemDispatch;
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_first_redeem(
            &mut redeem_recovery,
            &trade,
            &limits,
            own,
            700,
            |review| {
                assert_eq!(review["txid"], json!(redeem));
                assert_eq!(review["wtxid"], json!(wtxid));
                false
            }
        )
        .unwrap(),
        EmergencyFirstRedeemDispatch::NotApproved
    ));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_first_redeem(
            &mut redeem_recovery, &trade, &limits, own, 700, |_| true,
        ).unwrap(),
        EmergencyFirstRedeemDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid },
        } if txid == redeem
    ));
    drop(redeem_recovery);
    let mut redeem_recovery = Journal::open_guarded(
        &redeem_recovery_path,
        &[14; 32],
        SqliteCheckpointStore::open(&redeem_recovery_checkpoint).unwrap(),
    )
    .unwrap();
    // An unknown recovery redeem is sent again only after a new approval.
    emergency_upload.lock().unwrap().as_mut().unwrap().1 = false;
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_first_redeem(
            &mut redeem_recovery,
            &trade,
            &limits,
            own,
            700,
            |_| false,
        )
        .unwrap(),
        EmergencyFirstRedeemDispatch::NotApproved
    ));
    assert!(!emergency_upload.lock().unwrap().as_ref().unwrap().1);
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_first_redeem(
            &mut redeem_recovery, &trade, &limits, own, 700, |_| true,
        ).unwrap(),
        EmergencyFirstRedeemDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid },
        } if txid == redeem
    ));
    assert!(emergency_upload.lock().unwrap().take().unwrap().1);
    assert!(redeem_recovery.pending(&trade).unwrap().is_empty());
    drop(participant);
    let mut participant_config = config.clone();
    participant_config["journal_path"] = json!(participant_path);
    participant_config["checkpoint_path"] = json!(participant_checkpoint);
    let permissions = participant_config.as_object_mut().unwrap();
    permissions.remove("funding_dispatch");
    permissions.remove("funding_queue");
    participant_config["first_redeem_dispatch"] =
        json!([{"trade_id":trade,"txid":redeem,"wtxid":"11".repeat(32),"max_fee_sat":700}]);
    let denied = run_agent(&participant_config);
    assert_eq!(denied["first_redeem_dispatches"][0]["status"], "rejected");
    assert_eq!(denied["first_redeem_candidates"][0]["wtxid"], json!(wtxid));
    assert_eq!(
        denied["first_redeem_candidates"][0]["submission"],
        Value::Null
    );
    assert!(first_redeem.lock().unwrap().is_none());
    first_redeem_phase.store(1, Ordering::Release);
    participant_config["first_redeem_dispatch"][0]["wtxid"] = json!(wtxid);
    let submitted = run_agent(&participant_config);
    assert_eq!(submitted["first_redeem_dispatches"][0]["status"], "unknown");
    assert_eq!(
        submitted["first_redeem_candidates"][0]["submission"],
        "unknown"
    );
    let first_reprice_checkpoint = directory.path().join("first-reprice-checkpoint.sqlite");
    std::fs::copy(&participant_path, &first_reprice_path).unwrap();
    std::fs::copy(&participant_checkpoint, &first_reprice_checkpoint).unwrap();
    let open_first_reprice = || {
        Journal::open_guarded(
            &first_reprice_path,
            &[9; 32],
            SqliteCheckpointStore::open(&first_reprice_checkpoint).unwrap(),
        )
        .unwrap()
    };
    let mut participant = Journal::open_guarded(
        &participant_path,
        &[9; 32],
        SqliteCheckpointStore::open(&participant_checkpoint).unwrap(),
    )
    .unwrap();
    for (phase, status) in [
        (1, RedeemDispatchStatus::Unknown),
        (2, RedeemDispatchStatus::InMempool),
        (3, RedeemDispatchStatus::Confirmed),
        (2, RedeemDispatchStatus::RevalidationRequired),
    ] {
        first_redeem_phase.store(phase, Ordering::Release);
        assert_eq!(
            dispatch_queued_regtest_first_redeem_with_electrum(
                &mut participant,
                &agreement,
                own,
                700,
                |_| {
                    // An unknown upload is re-sent after a new approval.
                    assert_eq!(phase, 1, "a visible candidate must only be observed");
                    true
                },
            )
            .unwrap(),
            status
        );
        if status == RedeemDispatchStatus::InMempool {
            let before = participant.load(&trade).unwrap();
            let previous = first_redeem.lock().unwrap().as_ref().unwrap().clone();
            let previous_fee =
                agreement.validated().first().amount - previous.output[0].value.to_sat();
            let fixed_fee = previous_fee + 50;
            let fixed_policy = purity_swap_runtime::LocalRedeemReplacementPolicy {
                max_fee_sat: 700,
                min_fee_increment_sat: 50,
            };
            let fixed_signer = |intent: &purity_swap::SpendIntent<'_>,
                                unsigned: &purity_swap::SignRequest,
                                _: ObservedSpendRequest<'_>| {
                [30, 32]
                    .into_iter()
                    .find_map(|key| sign_htlc_spend(intent, unsigned, &keys(key)).ok())
                    .ok_or(purity_swap::Error::Contract)
            };
            let fixed_path = directory.path().join("first-fixed-fee.sqlite");
            let fixed_checkpoint = directory.path().join("first-fixed-fee-checkpoint.sqlite");
            std::fs::copy(&first_reprice_path, &fixed_path).unwrap();
            std::fs::copy(&first_reprice_checkpoint, &fixed_checkpoint).unwrap();
            let mut fixed = Journal::open_guarded(
                &fixed_path,
                &[9; 32],
                SqliteCheckpointStore::open(&fixed_checkpoint).unwrap(),
            )
            .unwrap();
            assert!(matches!(
                purity_swap_runtime::prepare_regtest_first_redeem_replacement_with_fee(
                    &mut fixed,
                    &agreement,
                    own,
                    fixed_fee - 1,
                    fixed_policy,
                    |_, _, _| panic!("a fee below the replacement floor must not be signed"),
                ),
                Ok(purity_swap_runtime::FirstRedeemReplacementPreparationStatus::NoBumpNeeded)
            ));
            let prepared = purity_swap_runtime::prepare_regtest_first_redeem_replacement_with_fee(
                &mut fixed,
                &agreement,
                own,
                fixed_fee,
                fixed_policy,
                fixed_signer,
            )
            .unwrap();
            let purity_swap_runtime::FirstRedeemReplacementPreparationStatus::Queued(fixed_txid) =
                prepared
            else {
                panic!("expected the replacement at the operator's exact fee");
            };
            let saved = fixed.load(&trade).unwrap().unwrap().1;
            let candidate = &saved["first_redeem_replacements"][0];
            let tx: Transaction =
                deserialize(&hex::decode(candidate["raw_hex"].as_str().unwrap()).unwrap()).unwrap();
            assert_eq!(tx.compute_txid(), fixed_txid);
            assert_eq!(
                agreement.validated().first().amount - tx.output[0].value.to_sat(),
                fixed_fee
            );
            assert_eq!(candidate["previous_txid"], json!(redeem));
            assert!(first_redeem_replacement.lock().unwrap().is_none());
            drop(fixed);

            refund_fee_multiplier.store(2, Ordering::Release);
            let mut calls = 0;
            let result = purity_swap_runtime::reprice_recovered_regtest_first_redeem_with_quote(
                &mut participant,
                &agreement,
                own,
                purity_swap_runtime::LocalFirstRedeemReplacementQuotePolicy {
                    quote_policy: redeem_policy,
                    min_fee_increment_sat: 50,
                },
                |intent, unsigned, context| {
                    assert!(context.first_leg);
                    assert_eq!(intent.prevout, OutPoint::new(txid, 0));
                    assert!(unsigned.unsigned_tx.input[0].witness.is_empty());
                    calls += 1;
                    Err(purity_swap::Error::Contract)
                },
            );
            refund_fee_multiplier.store(1, Ordering::Release);
            assert!(matches!(
                result,
                Err(StageFundingError::Binding(purity_swap::Error::Contract))
            ));
            assert_eq!(calls, 1);
            assert!(participant.load(&trade).unwrap() == before);

            let mut repriced = open_first_reprice();
            refund_fee_multiplier.store(2, Ordering::Release);
            let replacement =
                purity_swap_runtime::reprice_recovered_regtest_first_redeem_with_quote(
                    &mut repriced,
                    &agreement,
                    own,
                    purity_swap_runtime::LocalFirstRedeemReplacementQuotePolicy {
                        quote_policy: redeem_policy,
                        min_fee_increment_sat: 50,
                    },
                    |intent, unsigned, _| {
                        [30, 32]
                            .into_iter()
                            .find_map(|key| sign_htlc_spend(intent, unsigned, &keys(key)).ok())
                            .ok_or(purity_swap::Error::Contract)
                    },
                )
                .unwrap();
            refund_fee_multiplier.store(1, Ordering::Release);
            let purity_swap_runtime::FirstRedeemReplacementPreparationStatus::Queued(replacement) =
                replacement
            else {
                panic!("expected a higher-fee candidate");
            };
            let queued = repriced.load(&trade).unwrap().unwrap().1;
            assert_eq!(queued["queued_first_redeem"]["txid"], json!(redeem));
            assert_eq!(
                queued["first_redeem_replacements"][0]["previous_txid"],
                json!(redeem)
            );
            assert!(first_redeem_replacement.lock().unwrap().is_none());
            let policies = std::collections::BTreeMap::from([(
                trade.clone(),
                purity_swap_runtime::LocalFirstRedeemReplacementQuotePolicy {
                    quote_policy: redeem_policy,
                    min_fee_increment_sat: 50,
                },
            )]);
            let batch =
                purity_swap_runtime::poll_durable_regtest_queued_first_redeems_with_replacements(
                    &mut repriced,
                    &limits,
                    [own, opposite],
                    &policies,
                )
                .unwrap();
            assert!(matches!(
                batch[0].status,
                purity_swap_runtime::RecoveryFirstRedeemStatus::Dispatched(Ok(
                    RedeemDispatchStatus::OlderCandidateInMempool
                ))
            ));
            assert!(first_redeem_replacement.lock().unwrap().is_none());
            let dispatch = |journal: &mut Journal, approved| {
                dispatch_queued_regtest_first_redeem_with_electrum(
                    journal,
                    &agreement,
                    own,
                    700,
                    |review| {
                        assert_eq!(review.txid, replacement);
                        approved
                    },
                )
                .unwrap()
            };
            assert_eq!(
                dispatch(&mut repriced, false),
                RedeemDispatchStatus::Rejected
            );
            assert!(first_redeem_replacement.lock().unwrap().is_none());
            let original = first_redeem.lock().unwrap().clone().unwrap();
            let mut changed_witness = original.clone();
            changed_witness.input[0].witness = Witness::from_slice(&[vec![1]]);
            assert_eq!(changed_witness.compute_txid(), original.compute_txid());
            *first_redeem.lock().unwrap() = Some(changed_witness);
            assert_eq!(
                dispatch(&mut repriced, true),
                RedeemDispatchStatus::ConflictingMempoolSpend
            );
            assert!(first_redeem_replacement.lock().unwrap().is_none());
            *first_redeem.lock().unwrap() = Some(original);
            assert_eq!(dispatch(&mut repriced, true), RedeemDispatchStatus::Unknown);
            drop(repriced);
            let mut repriced = open_first_reprice();
            let archive = repriced.export_recovery(&trade, &[13; 32]).unwrap();
            let mut restored = Journal::memory().unwrap();
            restored.import_recovery(&archive, &[13; 32]).unwrap();
            assert_eq!(
                restored.load(&trade).unwrap().unwrap().1
                    ["electrum_first_redeem_replacement_dispatches"][0]["state"],
                "unknown"
            );
            assert!(restored.pending(&trade).unwrap().is_empty());
            // The unknown replacement is sent again only with a new approval.
            assert_eq!(
                dispatch(&mut repriced, false),
                RedeemDispatchStatus::Rejected
            );
            let uploaded = first_redeem_replacement.lock().unwrap().clone();
            assert_eq!(dispatch(&mut repriced, true), RedeemDispatchStatus::Unknown);
            assert_eq!(*first_redeem_replacement.lock().unwrap(), uploaded);
            first_redeem_phase.store(5, Ordering::Release);
            assert_eq!(
                dispatch(&mut repriced, false),
                RedeemDispatchStatus::InMempool
            );
            first_redeem_phase.store(6, Ordering::Release);
            assert_eq!(
                dispatch(&mut repriced, false),
                RedeemDispatchStatus::Confirmed
            );
            assert_eq!(
                repriced.load(&trade).unwrap().unwrap().1["first_redeem_confirmed_blocks"]
                    [replacement.to_string()],
                header(1, 104).block_hash().to_string()
            );
            first_redeem_phase.store(2, Ordering::Release);
            assert_eq!(
                dispatch(&mut repriced, false),
                RedeemDispatchStatus::RevalidationRequired
            );
        }
        if phase == 3 {
            second_redeem_phase.store(3, Ordering::Release);
            let chain = purity_swap::SettlementChainRisk {
                min_confirmations: 1,
                min_chainwork_delta: 2,
                max_recent_reorg_depth: 0,
                max_age: 30,
            };
            let policy = purity_swap::SettlementPolicy {
                first: chain.clone(),
                second: chain,
                max_clock_uncertainty: 0,
            };
            let request: purity_swap_runtime::RegtestSettlementReviewRequest<'_> =
                purity_swap_runtime::RegtestSettlementReviewRequest {
                    agreement: &agreement,
                    first_outpoint: OutPoint::new(signed.compute_txid(), 0),
                    second_outpoint: second_point,
                    first_backend: own,
                    second_backend: opposite,
                    policy: &policy,
                    recent_reorg_depth: [0, 0],
                    clock_uncertainty_seconds: 0,
                };
            let review = purity_swap_runtime::review_regtest_settlement(
                &request,
                &mut participant,
                |review| {
                    assert_eq!(review.outcome, purity_swap::SettlementOutcome::Redeemed);
                    true
                },
            )
            .unwrap()
            .unwrap();
            assert_eq!(
                review.first.spending_txid,
                hex::decode(redeem.to_string()).unwrap().as_slice()
            );
            assert_eq!(
                review.second.spending_txid,
                hex::decode(second_id.to_string()).unwrap().as_slice()
            );
            assert!(purity_swap_runtime::review_regtest_settlement(
                &request,
                &mut participant,
                |_| false
            )
            .unwrap()
            .is_none());
            let receipt =
                purity_swap_runtime::observe_regtest_receipt(&request, &order, &mut participant)
                    .unwrap();
            assert_eq!(receipt.body()["first"]["redeem_txid"], json!(redeem));
            assert_eq!(receipt.body()["second"]["redeem_txid"], json!(second_id));
            assert_eq!(receipt.body()["first"]["block_height"], "104");
            assert_eq!(receipt.body()["second"]["block_height"], "104");
            let revision = participant.load(&trade).unwrap().unwrap().0;
            assert!(matches!(
                purity_swap_runtime::prepare_local_receipt_proposal(
                    &request,
                    &order,
                    &mut participant,
                    &keys(2),
                    60,
                    |candidate| {
                        assert_eq!(candidate.receipt_id(), receipt.receipt_id());
                        false
                    }
                ),
                Err(purity_swap_runtime::StageFundingError::LocalPolicy)
            ));
            assert_eq!(participant.load(&trade).unwrap().unwrap().0, revision);
            let original_funding = second_funding.lock().unwrap().as_ref().unwrap().clone();
            let mut changed_funding = original_funding.clone();
            changed_funding.input[0].witness =
                bitcoin::Witness::from_slice(&[vec![1], vec![2; 33]]);
            assert_eq!(
                changed_funding.compute_txid(),
                original_funding.compute_txid()
            );
            assert_ne!(
                changed_funding.compute_wtxid(),
                original_funding.compute_wtxid()
            );
            *second_funding.lock().unwrap() = Some(changed_funding);
            assert!(matches!(
                purity_swap_runtime::review_regtest_settlement(
                    &request,
                    &mut participant,
                    |_| panic!("changed funding witness cannot reach approval")
                ),
                Err(purity_swap_runtime::StageFundingError::State)
            ));
            *second_funding.lock().unwrap() = Some(original_funding);
            second_redeem_phase.store(2, Ordering::Release);
        }
    }
    let latest = participant.load(&trade).unwrap().unwrap().1;
    assert_eq!(latest["watch_reorg_pending"]["first"], true);
    assert_eq!(
        latest["first_redeem_confirmation"]["block_hash"],
        header(1, 104).block_hash().to_string()
    );
    first_redeem_phase.store(0, Ordering::Release);
    assert_eq!(disclosed.lock().unwrap().len(), 3);
    let refund_policy = LocalRefundFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 700,
        min_fee_increment_sat: 0,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    };
    let before_refund = journal.load(&trade).unwrap();
    assert!(matches!(
        purity_swap_runtime::advance_recovered_regtest_refund_with_quote(
            &mut journal,
            &agreement,
            &wrong_profile,
            refund_policy,
            |_, _, _| panic!("retired chain source must not reach signer"),
        ),
        Err(purity_swap_runtime::StageFundingError::Backend)
    ));
    assert_eq!(journal.load(&trade).unwrap(), before_refund);
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert!(matches!(
        purity_swap_runtime::advance_regtest_refund_recovery(
            &mut journal,
            &agreement,
            &wrong_profile,
            None,
            |_, _| panic!("retired chain source must not run a refund callback"),
        ),
        Err(purity_swap_runtime::StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    assert_eq!(journal.load(&trade).unwrap(), before_refund);
    first_redeem_phase.store(2, Ordering::Release);
    let redeem_id = first_redeem
        .lock()
        .unwrap()
        .as_ref()
        .unwrap()
        .compute_txid();
    assert_eq!(
        purity_swap_runtime::advance_regtest_refund_recovery(
            &mut journal,
            &agreement,
            own,
            None,
            |_, _| panic!("an observed redeem must stop refund preparation"),
        )
        .unwrap(),
        RefundRecoveryStatus::HtlcSpendObserved {
            txid: redeem_id,
            block_hash: None,
            confirmations: 0,
            refund: false
        },
    );
    first_redeem_phase.store(0, Ordering::Release);
    assert_eq!(
        purity_swap_runtime::advance_regtest_refund_recovery(
            &mut journal,
            &agreement,
            own,
            None,
            |_, _| panic!("immature refund must not invoke a refund callback"),
        )
        .unwrap(),
        RefundRecoveryStatus::WaitingForLock,
    );
    assert_eq!(
        purity_swap_runtime::advance_recovered_regtest_refund_with_quote(
            &mut journal,
            &agreement,
            own,
            refund_policy,
            |_, _, _| panic!("immature refund must not invoke signer")
        )
        .unwrap(),
        RefundRecoveryStatus::WaitingForLock
    );
    assert_eq!(
        purity_swap_runtime::prepare_regtest_refund_with_fee(
            &mut journal,
            &agreement,
            own,
            500,
            700,
            |_, _, _| panic!("a fixed fee must not bypass the refund lock"),
        )
        .unwrap(),
        RefundRecoveryStatus::WaitingForLock
    );
    refund_phase.store(2, Ordering::Release);
    let refund_key_path = directory.path().join("refund.key");
    std::fs::write(&refund_key_path, keys(12)).unwrap();
    std::fs::set_permissions(&refund_key_path, std::fs::Permissions::from_mode(0o600)).unwrap();
    config["refund_preparation"] = json!({"trades":[{"trade_id":trade,"key_path":refund_key_path}],"quote_policy":{
        "target_blocks":2,"max_fee_sat":700,"min_fee_increment_sat":0,"min_net_amount_sat":546,"max_quote_age_seconds":30}});
    drop(journal);
    let fixed_refund_path = directory.path().join("fixed-refund.sqlite");
    let fixed_refund_checkpoint = directory.path().join("fixed-refund-checkpoint.sqlite");
    std::fs::copy(&journal_path, &fixed_refund_path).unwrap();
    std::fs::copy(&checkpoint_path, &fixed_refund_checkpoint).unwrap();
    let mut fixed_refund = Journal::open_guarded(
        &fixed_refund_path,
        &[9; 32],
        SqliteCheckpointStore::open(&fixed_refund_checkpoint).unwrap(),
    )
    .unwrap();
    let prepared = purity_swap_runtime::prepare_regtest_refund_with_fee(
        &mut fixed_refund,
        &agreement,
        own,
        500,
        700,
        |intent, unsigned, _| sign_htlc_spend(intent, unsigned, &keys(12)),
    )
    .unwrap();
    let RefundRecoveryStatus::Queued(fixed_id) = prepared else {
        panic!("expected a refund at the operator's exact fee");
    };
    let fixed_state = fixed_refund.load(&trade).unwrap().unwrap().1;
    let raw = &fixed_state["refund_attempts"][0]["raw_hex"];
    let fixed_tx: Transaction = deserialize(&hex::decode(raw.as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(fixed_tx.compute_txid(), fixed_id);
    assert_eq!(
        agreement.validated().first().amount - fixed_tx.output[0].value.to_sat(),
        500
    );
    assert!(fixed_state.get("electrum_refund_dispatch").is_none());
    assert!(matches!(
        purity_swap_runtime::advance_regtest_cancel_refund_recovery(
            &mut fixed_refund,
            &agreement,
            own,
            None,
            |_, _| panic!("a queued refund must not sign cancellation"),
            |_, _| panic!("a queued refund must be observed as-is"),
        ),
        Ok(purity_swap_runtime::CancelRefundRecoveryStatus::Refund(
            RefundRecoveryStatus::Refund(
                purity_swap_runtime::RefundDispatchStatus::AwaitingApproval
            )
        ))
    ));
    assert!(fixed_refund
        .load(&trade)
        .unwrap()
        .unwrap()
        .1
        .get("electrum_refund_dispatch")
        .is_none());
    drop(fixed_refund);
    let leg = agreement.validated().first();
    let expected_output = TxOut {
        value: Amount::from_sat(leg.amount),
        script_pubkey: leg.htlc.script_pubkey(),
    };
    let (refund_path, confirmed_output) = own
        .observe_confirmed_htlc_output(
            fixed_tx.input[0].previous_output,
            None,
            &expected_output,
            1,
            30,
        )
        .unwrap();
    std::fs::copy(&journal_path, &fixed_refund_path).unwrap();
    std::fs::copy(&checkpoint_path, &fixed_refund_checkpoint).unwrap();
    let mut fixed_refund = Journal::open_guarded(
        &fixed_refund_path,
        &[9; 32],
        SqliteCheckpointStore::open(&fixed_refund_checkpoint).unwrap(),
    )
    .unwrap();
    let (revision, before) = fixed_refund.load(&trade).unwrap().unwrap();
    let mut unsigned = fixed_tx.clone();
    unsigned.input[0].witness = Witness::new();
    let pair = agreement.validate_ready_pair(&local, &peer, utc()).unwrap();
    let request = ObservedSpendRequest {
        agreement: &agreement,
        ready: &pair,
        first_leg: true,
        refund: true,
        output: &confirmed_output,
        current_path: &refund_path,
        local_identity: local.author(),
        now_utc: utc(),
        unsigned_tx: &unsigned,
        local_fee_cap: 700,
    };
    assert!(matches!(
        queue_observed_regtest_refund_with_backend(
            &mut fixed_refund,
            revision,
            request,
            opposite,
            &keys(12),
        ),
        Err(StageFundingError::Backend),
    ));
    assert_eq!(fixed_refund.load(&trade).unwrap(), Some((revision, before)));
    first_redeem_phase.store(2, Ordering::Release);
    assert!(matches!(
        queue_observed_regtest_refund_with_backend(
            &mut fixed_refund,
            revision,
            request,
            own,
            &keys(12),
        ),
        Err(StageFundingError::State),
    ));
    first_redeem_phase.store(0, Ordering::Release);
    assert_eq!(fixed_refund.load(&trade).unwrap().unwrap().0, revision);
    assert_eq!(
        queue_observed_regtest_refund_with_backend(
            &mut fixed_refund,
            revision,
            request,
            own,
            &keys(12),
        )
        .unwrap(),
        fixed_id,
    );
    assert_eq!(
        fixed_refund.load(&trade).unwrap().unwrap().1["refund_attempts"],
        fixed_state["refund_attempts"],
    );
    drop(fixed_refund);
    let staged = run_agent(&config);
    let candidate = &staged["refund_candidates"][0];
    let refund_txid: bitcoin::Txid = candidate["txid"]
        .as_str()
        .unwrap_or_else(|| {
            panic!(
                "refund preparation status {}",
                staged["refund_preparations"]
            )
        })
        .parse()
        .unwrap();
    assert_eq!(
        staged["refund_preparations"][0]["status"],
        json!({"queued":refund_txid})
    );
    let mut journal = Journal::open_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    let before_refund_observation = journal.load(&trade).unwrap();
    let refunds = purity_swap_runtime::poll_durable_regtest_queued_refunds(
        &mut journal,
        &limits,
        [own, opposite],
    )
    .unwrap();
    assert!(matches!(
        refunds.as_slice(),
        [purity_swap_runtime::RecoveryRefundOutcome {
            trade_id,
            status: purity_swap_runtime::RecoveryRefundStatus::Dispatched(Ok(
                RefundDispatchStatus::AwaitingApproval
            )),
        }] if trade_id == &trade
    ));
    assert_eq!(journal.load(&trade).unwrap(), before_refund_observation);
    assert_eq!(disclosed.lock().unwrap().len(), 3);
    let refund_recovery_path = directory.path().join("refund-replacement.sqlite");
    let refund_recovery_checkpoint = directory
        .path()
        .join("refund-replacement-checkpoint.sqlite");
    let mut refund_recovery = Journal::create_guarded(
        &refund_recovery_path,
        &[14; 32],
        SqliteCheckpointStore::open(&refund_recovery_checkpoint).unwrap(),
    )
    .unwrap();
    refund_recovery
        .import_recovery(
            &journal.export_recovery(&trade, &[13; 32]).unwrap(),
            &[13; 32],
        )
        .unwrap();
    let refund_replacement = LocalRefundReplacementPolicy {
        max_fee_sat: 700,
        min_fee_increment_sat: 20,
    };
    assert!(matches!(
        purity_swap_runtime::prepare_regtest_emergency_refund_with_replacement(
            &refund_recovery,
            &trade,
            &limits,
            &wrong_profile,
            600,
            refund_replacement,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(
        matches!(wrong_profile_listener.accept(), Err(error) if error.kind() == std::io::ErrorKind::WouldBlock)
    );
    let review = purity_swap_runtime::prepare_regtest_emergency_refund_with_replacement(
        &refund_recovery,
        &trade,
        &limits,
        own,
        600,
        refund_replacement,
    )
    .unwrap();
    assert_eq!(review.body()["chain"]["status"], json!({"state":"unspent"}));
    assert!(review.body()["chain"]["electrum_script_mempool"].is_string());
    assert_eq!(
        review.body()["replacement"]["previous_txid"],
        json!(refund_txid)
    );
    assert_eq!(review.body()["replacement"]["rbf"], "not_checked");
    assert_eq!(
        purity_swap_runtime::stage_regtest_emergency_refund_with_replacement(
            &mut refund_recovery,
            &trade,
            &limits,
            own,
            &review,
            |_| false,
            |_, _| panic!("declined repricing must not sign")
        )
        .unwrap(),
        None
    );
    let repriced = purity_swap_runtime::stage_regtest_emergency_refund_with_replacement(
        &mut refund_recovery,
        &trade,
        &limits,
        own,
        &review,
        |_| true,
        |intent, request| sign_htlc_spend(intent, request, &keys(12)),
    )
    .unwrap()
    .unwrap();
    assert_ne!(repriced, refund_txid);
    let state = refund_recovery.load(&trade).unwrap().unwrap().1;
    assert_eq!(state["refund_attempts"][0]["txid"], json!(refund_txid));
    assert_eq!(state["emergency_refunds"][0]["txid"], json!(repriced));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_refund_with_replacement(
            &mut refund_recovery,
            &trade,
            &limits,
            own,
            refund_replacement,
            |candidate| {
                assert_eq!(candidate["txid"], json!(repriced));
                assert_eq!(candidate["replacement"]["current_conflict"], Value::Null);
                false
            },
        )
        .unwrap(),
        purity_swap_runtime::EmergencyRefundDispatch::NotApproved
    ));
    let signed_emergency_refund: Transaction = deserialize(
        &hex::decode(state["emergency_refunds"][0]["raw_hex"].as_str().unwrap()).unwrap(),
    )
    .unwrap();
    let emergency_refund_wtxid = signed_emergency_refund.compute_wtxid();
    *emergency_upload.lock().unwrap() = Some((refund_recovery_path.clone(), false));
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_refund_with_replacement(
            &mut refund_recovery, &trade, &limits, own, refund_replacement,
            |candidate| {
                assert_eq!(candidate["txid"], json!(repriced));
                assert_eq!(candidate["wtxid"], json!(emergency_refund_wtxid));
                true
            },
        )
        .unwrap(),
        purity_swap_runtime::EmergencyRefundDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid }
        } if txid == repriced
    ));
    drop(refund_recovery);
    let mut refund_recovery = Journal::open_guarded(
        &refund_recovery_path,
        &[14; 32],
        SqliteCheckpointStore::open(&refund_recovery_checkpoint).unwrap(),
    )
    .unwrap();
    assert!(refund_recovery.pending(&trade).unwrap().is_empty());
    // The unknown emergency refund is sent again only with a new approval.
    emergency_upload.lock().unwrap().as_mut().unwrap().1 = false;
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_refund_with_replacement(
            &mut refund_recovery,
            &trade,
            &limits,
            own,
            refund_replacement,
            |_| false,
        )
        .unwrap(),
        purity_swap_runtime::EmergencyRefundDispatch::NotApproved
    ));
    assert!(!emergency_upload.lock().unwrap().as_ref().unwrap().1);
    assert!(matches!(
        purity_swap_runtime::dispatch_regtest_emergency_refund_with_replacement(
            &mut refund_recovery, &trade, &limits, own, refund_replacement,
            |candidate| candidate["wtxid"] == json!(emergency_refund_wtxid),
        )
        .unwrap(),
        purity_swap_runtime::EmergencyRefundDispatch::Broadcast {
            outcome: purity_chain_backends::BroadcastOutcome::Unknown { txid }
        } if txid == repriced
    ));
    assert_eq!(
        emergency_upload
            .lock()
            .unwrap()
            .take()
            .map(|(_, seen)| seen),
        Some(true)
    );
    assert!(matches!(
        purity_swap_runtime::prepare_regtest_emergency_refund_with_replacement(
            &refund_recovery,
            &trade,
            &limits,
            own,
            650,
            refund_replacement,
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    assert_eq!(disclosed.lock().unwrap().len(), 3);
    assert_eq!(
        dispatch_queued_regtest_refund_with_electrum(
            &mut journal,
            &agreement,
            own,
            700,
            |review| {
                assert_eq!(review.txid, refund_txid);
                assert!(review.mtp > review.locktime);
                false
            }
        )
        .unwrap(),
        RefundDispatchStatus::Rejected
    );
    assert_eq!(disclosed.lock().unwrap().len(), 3);
    drop(journal);
    config["refund_dispatch"] =
        json!([{"trade_id":trade,"txid":refund_txid,"wtxid":"11".repeat(32),"max_fee_sat":700}]);
    assert_eq!(
        run_agent(&config)["refund_dispatches"][0]["status"],
        "rejected"
    );
    assert_eq!(disclosed.lock().unwrap().len(), 3);
    config["refund_dispatch"][0]["wtxid"] = candidate["wtxid"].clone();
    assert_eq!(
        run_agent(&config)["refund_dispatches"][0]["status"],
        "broadcast_accepted"
    );
    assert_eq!(disclosed.lock().unwrap().len(), 4);
    config.as_object_mut().unwrap().remove("refund_dispatch");
    let mut journal = Journal::open_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    let reprice = LocalRefundFeeQuotePolicy {
        min_fee_increment_sat: 20,
        ..refund_policy
    };
    assert_eq!(
        purity_swap_runtime::reprice_recovered_regtest_refund_with_quote(
            &mut journal,
            &agreement,
            own,
            reprice,
            |_, _, _| panic!("unchanged quote must preserve the original"),
        )
        .unwrap(),
        RefundRecoveryStatus::Queued(refund_txid),
    );
    refund_fee_multiplier.store(2, Ordering::Release);
    let RefundRecoveryStatus::Queued(replacement) =
        purity_swap_runtime::advance_regtest_refund_recovery_with_reprice(
            &mut journal,
            &agreement,
            own,
            refund_replacement,
            |_, _| panic!("an existing candidate must not invoke the initial callback"),
            |journal, revision, previous_fee| {
                let (current, state) = journal.load(&trade).unwrap().unwrap();
                assert_eq!(current, revision);
                assert_eq!(
                    state["refund_attempts"][0]["fee_sat"],
                    previous_fee.to_string()
                );
                let result = purity_swap_runtime::reprice_recovered_regtest_refund_with_quote(
                    journal,
                    &agreement,
                    own,
                    reprice,
                    |intent, request, _| sign_htlc_spend(intent, request, &keys(12)),
                )?;
                let RefundRecoveryStatus::Queued(txid) = result else {
                    panic!("higher quote must prepare a replacement")
                };
                Ok(Some(txid))
            },
        )
        .unwrap()
    else {
        panic!("higher fee must prepare a replacement");
    };
    assert_ne!(replacement, refund_txid);
    let (revision, state) = journal.load(&trade).unwrap().unwrap();
    let mut injected = state.clone();
    injected["electrum_refund_replacement_dispatches"] = json!([{
        "txid":replacement,"wtxid":"44".repeat(32),"tip_hash":header(1,120).block_hash(),
        "attempted_at_utc":utc(),"state":"unknown"
    }]);
    assert!(journal.commit(&trade, revision, &injected, &[]).is_err());
    assert_eq!(journal.load(&trade).unwrap(), Some((revision, state)));
    refund_phase.store(4, Ordering::Release);
    assert_eq!(
        dispatch_queued_regtest_refund_with_electrum(
            &mut journal,
            &agreement,
            own,
            700,
            |_| panic!("older candidate in mempool must block dispatch")
        )
        .unwrap(),
        RefundDispatchStatus::OlderCandidateInMempool,
    );
    assert_eq!(
        purity_swap_runtime::advance_regtest_refund_recovery_with_reprice(
            &mut journal,
            &agreement,
            own,
            refund_replacement,
            |_, _| panic!("refund candidate already exists"),
            |_, _, _| panic!("occupied HTLC must not trigger a replacement callback"),
        )
        .unwrap(),
        RefundRecoveryStatus::Refund(RefundDispatchStatus::OlderCandidateInMempool),
    );
    assert_eq!(disclosed.lock().unwrap().len(), 4);
    refund_phase.store(2, Ordering::Release);
    drop(journal);
    let report = run_agent(&config);
    let latest = &report["refund_candidates"][0];
    assert_eq!(latest["txid"], json!(replacement));
    assert_eq!(
        report["refund_dispatches"][0]["status"],
        "waiting_for_approval"
    );
    config["refund_dispatch"] =
        json!([{"trade_id":trade,"txid":replacement,"wtxid":latest["wtxid"],"max_fee_sat":700}]);
    assert_eq!(
        run_agent(&config)["refund_dispatches"][0]["status"],
        "replacement_broadcast_unknown"
    );
    assert_eq!(disclosed.lock().unwrap().len(), 5);
    config.as_object_mut().unwrap().remove("refund_dispatch");
    let mut journal = Journal::open_guarded(&journal_path, &[9; 32], checkpoint()).unwrap();
    let (revision, state) = journal.load(&trade).unwrap().unwrap();
    let mut rewritten = state.clone();
    rewritten["electrum_refund_replacement_dispatches"][0]["state"] = json!("accepted");
    assert!(journal.commit(&trade, revision, &rewritten, &[]).is_err());
    assert_eq!(journal.load(&trade).unwrap(), Some((revision, state)));
    refund_fee_multiplier.store(3, Ordering::Release);
    assert_eq!(
        purity_swap_runtime::run_regtest_refund_recovery_loop(
            &mut journal,
            &agreement,
            own,
            Some(refund_replacement),
            Duration::from_millis(1),
            |result| {
                assert!(matches!(
                    result,
                    Ok(RefundDispatchStatus::ReplacementBroadcastUnknown)
                ));
                true
            },
        )
        .unwrap(),
        RefundDispatchStatus::ReplacementBroadcastUnknown,
    );
    assert_eq!(disclosed.lock().unwrap().len(), 5);
    assert_eq!(
        purity_swap_runtime::reprice_recovered_regtest_refund_with_quote(
            &mut journal,
            &agreement,
            own,
            LocalRefundFeeQuotePolicy {
                min_fee_increment_sat: 20,
                ..refund_policy
            },
            |_, _, _| panic!("unknown broadcast must not sign a different candidate"),
        )
        .unwrap(),
        RefundRecoveryStatus::Refund(RefundDispatchStatus::ReplacementBroadcastUnknown),
    );
    let backup = journal.export_recovery(&trade, &[13; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&backup, &[13; 32]).unwrap();
    assert_eq!(
        restored.load(&trade).unwrap().unwrap().1["electrum_refund_dispatch"]["wtxid"],
        candidate["wtxid"]
    );
    assert_eq!(
        restored.load(&trade).unwrap().unwrap().1["electrum_refund_replacement_dispatches"][0]
            ["wtxid"],
        latest["wtxid"]
    );
    assert_eq!(
        dispatch_queued_regtest_refund_with_electrum(
            &mut restored,
            &agreement,
            own,
            700,
            |_| panic!("imported refund is read only")
        )
        .unwrap(),
        RefundDispatchStatus::NoPending
    );
    for (phase, status) in [
        (2, RefundDispatchStatus::ReplacementBroadcastUnknown),
        (3, RefundDispatchStatus::Confirmed),
        (2, RefundDispatchStatus::RevalidationRequired),
    ] {
        refund_phase.store(phase, Ordering::Release);
        assert_eq!(
            dispatch_queued_regtest_refund_with_electrum(
                &mut journal,
                &agreement,
                own,
                700,
                |_| {
                    // The unknown replacement is re-sent after a new approval.
                    assert_eq!(status, RefundDispatchStatus::ReplacementBroadcastUnknown);
                    true
                }
            )
            .unwrap(),
            status
        );
        let uploads = disclosed.lock().unwrap().clone();
        assert_eq!(uploads.len(), 6);
        assert_eq!(uploads[5], uploads[4]);
    }
    let refunds = purity_swap_runtime::poll_durable_regtest_queued_refunds(
        &mut journal,
        &limits,
        [own, opposite],
    )
    .unwrap();
    assert!(matches!(
        refunds.as_slice(),
        [purity_swap_runtime::RecoveryRefundOutcome {
            trade_id,
            status: purity_swap_runtime::RecoveryRefundStatus::Dispatched(Ok(
                RefundDispatchStatus::RevalidationRequired
            )),
        }] if trade_id == &trade
    ));
    assert_eq!(disclosed.lock().unwrap().len(), 6);
    assert_eq!(
        journal.load(&trade).unwrap().unwrap().1["watch_reorg_pending"]["first"],
        true
    );
    stop.store(true, Ordering::Release);
    for server in servers {
        server.join().unwrap();
    }
}

fn shift_fixture_timestamps(value: &mut Value, anchor: u64) {
    match value {
        Value::String(text) => {
            if let Ok(time) = text.parse::<u64>() {
                if (1_800_000_000..=1_800_010_000).contains(&time) {
                    *text = (anchor + time - 1_800_000_000).to_string();
                }
            }
        }
        Value::Object(fields) => fields
            .values_mut()
            .for_each(|value| shift_fixture_timestamps(value, anchor)),
        Value::Array(rows) => {
            rows.iter_mut()
                .for_each(|value| shift_fixture_timestamps(value, anchor));
            if rows.iter().all(|row| row["chain_profile"].is_string()) {
                rows.sort_by(|a, b| {
                    a["chain_profile"]
                        .as_str()
                        .cmp(&b["chain_profile"].as_str())
                });
            }
        }
        _ => {}
    }
}

fn signed_transcript(
    order: &purity_wire::VerifiedEvent,
    take: &purity_wire::VerifiedEvent,
    accept: &purity_wire::VerifiedEvent,
    verified_at_utc: u64,
) -> Value {
    json!({
        "version":"1",
        "verified_at_utc":verified_at_utc.to_string(),
        "future_tolerance_seconds":"0",
        "order":order.value(),
        "take":take.value(),
        "accept":accept.value(),
    })
}

fn full_capabilities(path: &RegtestHeaderPath, _protocol_now: u64) -> CoreCapabilities {
    let tip = path.tip_observation();
    CoreCapabilities {
        history: HistoryMode::BlockHint,
        rbf: RbfPolicy::Always,
        mempool_query: true,
        confirmed_script_scan: true,
        pruned: false,
        tip_hash: tip.tip_hash.parse().unwrap(),
        tip_height: tip.height,
        tip_chainwork: Work::from_be_bytes(
            hex::decode(&tip.chainwork).unwrap().try_into().unwrap(),
        ),
        observed_at_utc: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs(),
    }
}

fn exercise_native_funding_notice(
    source: &Value,
    limits: &ApprovedAssetLimits<'_>,
    trade: &str,
    now: u64,
    identity_scalar: u8,
    leg: &str,
) {
    let mut journal = Journal::memory().unwrap();
    journal
        .commit(
            trade,
            0,
            source,
            &[Action {
                id: source["ready_event_id"].as_str().unwrap().into(),
                payload: json!({"type":"READY","event":source["ready_event"]}),
            }],
        )
        .unwrap();
    let mut key = [0; 32];
    key[31] = identity_scalar;
    let mut wrong = key;
    wrong[31] = 3;
    assert!(purity_swap_runtime::prepare_local_funding_notice(
        &mut journal,
        limits,
        trade,
        &wrong,
        3600,
        now
    )
    .is_err());
    assert_eq!(journal.load(trade).unwrap().unwrap().1, *source);
    for ttl in [0, 3601, u64::MAX] {
        assert!(purity_swap_runtime::prepare_local_funding_notice(
            &mut journal,
            limits,
            trade,
            &key,
            ttl,
            now
        )
        .is_err());
    }
    let cutoff = purity_wire::uint(
        &source["signed_agreement_transcript"]["accept"]["payload"]["settlement"]["deadlines"]
            [if leg == "first" {
                "first_funding_utc"
            } else {
                "second_funding_utc"
            }],
    )
    .unwrap();
    assert!(purity_swap_runtime::prepare_local_funding_notice(
        &mut journal,
        limits,
        trade,
        &key,
        3600,
        cutoff
    )
    .is_err());
    for isolated in [false, true] {
        let mut blocked = source.clone();
        let mut rejected = Journal::memory().unwrap();
        if isolated {
            rejected
                .import_recovery(&journal.export_recovery(trade, &[9; 32]).unwrap(), &[9; 32])
                .unwrap();
            blocked = rejected.load(trade).unwrap().unwrap().1;
        } else {
            blocked["watch_reorg_pending"] = json!({"first":true});
            let actions = [Action {
                id: source["ready_event_id"].as_str().unwrap().into(),
                payload: json!({"type":"READY","event":source["ready_event"]}),
            }];
            rejected.commit(trade, 0, &blocked, &actions).unwrap();
        }
        assert!(purity_swap_runtime::prepare_local_funding_notice(
            &mut rejected,
            limits,
            trade,
            &key,
            3600,
            now
        )
        .is_err());
        assert_eq!(rejected.load(trade).unwrap().unwrap().1, blocked);
    }
    let notice = purity_swap_runtime::prepare_local_funding_notice(
        &mut journal,
        limits,
        trade,
        &key,
        60,
        now,
    )
    .unwrap();
    assert_eq!(notice.kind(), "FUNDING_NOTICE");
    assert_eq!(notice.value()["payload"]["leg"], leg);
    assert_eq!(
        notice.value()["payload"]["txid"],
        source["frozen_funding"]["txid"]
    );
    assert_eq!(notice.value()["payload"]["vout"], "0");
    // The Participant relies on the first-leg notice until its own funding cutoff.
    let second_cutoff = purity_wire::uint(
        &source["signed_agreement_transcript"]["accept"]["payload"]["settlement"]["deadlines"]
            ["second_funding_utc"],
    )
    .unwrap();
    assert!(second_cutoff > now + 60);
    assert_eq!(
        purity_wire::uint(&notice.value()["expires_at"]).unwrap(),
        if leg == "first" {
            second_cutoff
        } else {
            now + 60
        }
    );
    let (revision, saved) = journal.load(trade).unwrap().unwrap();
    assert_eq!(saved["funding_released"], source["funding_released"]);
    assert_eq!(saved["frozen_funding"], source["frozen_funding"]);
    assert_eq!(saved["local_funding_notice_event"], *notice.value());
    assert!(journal.has_unacked_action(trade, notice.id()).unwrap());
    let queued = journal.pending(trade).unwrap();
    assert!(queued.iter().all(|action| matches!(
        action.payload["type"].as_str(),
        Some("READY" | "FUNDING_NOTICE")
    )));
    assert_eq!(
        queued
            .iter()
            .filter(|action| action.payload["type"] == "FUNDING_NOTICE")
            .count(),
        1
    );
    let again = purity_swap_runtime::prepare_local_funding_notice(
        &mut journal,
        limits,
        trade,
        &key,
        3600,
        now + 4000,
    )
    .unwrap();
    assert_eq!(again.value(), notice.value());
    assert_eq!(journal.load(trade).unwrap().unwrap().0, revision);
    let mut dropped = saved.clone();
    dropped
        .as_object_mut()
        .unwrap()
        .remove("local_funding_notice_event");
    dropped
        .as_object_mut()
        .unwrap()
        .remove("local_funding_notice_event_id");
    assert!(journal.commit(trade, revision, &dropped, &[]).is_err());
    let mut forged = notice.value().clone();
    forged.as_object_mut().unwrap().remove("event_id");
    forged.as_object_mut().unwrap().remove("signature");
    forged["payload"]["vout"] = "1".into();
    let forged = purity_wire::sign(
        forged,
        &key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut bad = saved.clone();
    bad["local_funding_notice_event"] = forged.value().clone();
    bad["local_funding_notice_event_id"] = forged.id().into();
    assert!(journal.commit(trade, revision, &bad, &[]).is_err());
    let mut seeded = Journal::memory().unwrap();
    seeded
        .commit(
            trade,
            0,
            source,
            &[Action {
                id: source["ready_event_id"].as_str().unwrap().into(),
                payload: json!({"type":"READY","event":source["ready_event"]}),
            }],
        )
        .unwrap();
    assert!(seeded
        .commit(
            trade,
            1,
            &saved,
            &[Action {
                id: notice.id().into(),
                payload: json!({"type":"FUNDING_NOTICE","event":notice.value()}),
            }]
        )
        .is_err());
    assert_eq!(seeded.load(trade).unwrap().unwrap().1, *source);
    let mut ordinary = Journal::memory().unwrap();
    assert!(ordinary
        .commit(
            trade,
            0,
            &saved,
            &[Action {
                id: notice.id().into(),
                payload: json!({"type":"FUNDING_NOTICE","event":notice.value()}),
            }]
        )
        .is_err());
    let mut imported = Journal::memory().unwrap();
    imported
        .import_recovery(&journal.export_recovery(trade, &[9; 32]).unwrap(), &[9; 32])
        .unwrap();
    assert!(imported.pending(trade).unwrap().is_empty());
    let mut sends = 0;
    assert!(purity_swap_runtime::dispatch_pending_local_funding_notice(
        &mut imported,
        trade,
        now,
        |_| {
            sends += 1;
            true
        }
    )
    .is_err());
    assert_eq!(sends, 0);
    assert_eq!(
        purity_swap_runtime::dispatch_pending_local_funding_notice(
            &mut journal,
            trade,
            now,
            |event| {
                assert_eq!(event, notice.value());
                false
            }
        )
        .unwrap(),
        ReadyDispatchStatus::Retryable
    );
    assert!(journal.has_unacked_action(trade, notice.id()).unwrap());
    assert_eq!(
        purity_swap_runtime::dispatch_pending_local_funding_notice(
            &mut journal,
            trade,
            now,
            |event| {
                assert_eq!(event, notice.value());
                true
            }
        )
        .unwrap(),
        ReadyDispatchStatus::TransportAccepted
    );
    assert!(!journal.has_unacked_action(trade, notice.id()).unwrap());
    assert_eq!(
        purity_swap_runtime::dispatch_pending_local_funding_notice(
            &mut journal,
            trade,
            now,
            |_| panic!("already acknowledged")
        )
        .unwrap(),
        ReadyDispatchStatus::NoPending
    );
    assert!(journal.requeue_local_funding_notice(trade, now).unwrap());
    assert!(!journal.requeue_local_funding_notice(trade, now).unwrap());
    assert!(purity_swap_runtime::dispatch_pending_local_funding_notice(
        &mut journal,
        trade,
        now + 3600,
        |_| panic!("expired notice")
    )
    .is_err());
    assert!(journal.has_unacked_action(trade, notice.id()).unwrap());
    let (r, mut paused) = journal.load(trade).unwrap().unwrap();
    paused["watch_reorg_pending"] = json!({"first":true});
    journal.commit(trade, r, &paused, &[]).unwrap();
    assert_eq!(
        purity_swap_runtime::dispatch_pending_local_funding_notice(
            &mut journal,
            trade,
            now,
            |_| panic!("risk paused")
        )
        .unwrap(),
        ReadyDispatchStatus::RiskPaused
    );
    let before = journal.load(trade).unwrap().unwrap().1;
    let abort = purity_swap_runtime::prepare_local_abort(
        &mut journal,
        limits,
        purity_swap_runtime::LocalAbortRequest {
            trade_id: trade,
            phase: "FUNDING_FROZEN",
            reason_code: "USER_ABORT",
            lifetime_seconds: 300,
        },
        &key,
        now,
    )
    .unwrap();
    assert!(abort.value()["payload"]["known_transactions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["leg"] == leg
            && entry["kind"] == "funding"
            && entry["txid"] == source["frozen_funding"]["txid"]));
    let after = journal.load(trade).unwrap().unwrap().1;
    for field in [
        "frozen_funding",
        "funding_released",
        "watch_plan",
        "watch_reorg_pending",
        "funding_confirmation",
    ] {
        assert_eq!(after[field], before[field]);
    }
    assert!(journal.has_unacked_action(trade, notice.id()).unwrap());
    assert_eq!(
        purity_swap_runtime::dispatch_pending_local_funding_notice(
            &mut journal,
            trade,
            now,
            |_| panic!("termination cannot restart cooperative notice")
        )
        .unwrap(),
        ReadyDispatchStatus::NoPending
    );
}

#[test]
fn both_funding_legs_bind_signed_terms_chain_evidence_and_staging() {
    let now = 1_800_000_001;
    let policy = local_policy();
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |i: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[i]["event"])
                .unwrap()
                .as_bytes(),
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let take = verify(1);
    let accept = verify(2);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let ready = agreement
        .validate_ready_pair(&verify(6), &verify(7), now)
        .unwrap();
    let first = agreement.validated().first();
    let second = agreement.validated().second();
    let mut owner_key = [0u8; 32];
    owner_key[31] = 10;
    let owner = PublicKey::new(
        SecretKey::from_slice(&owner_key)
            .unwrap()
            .public_key(&Secp256k1::new()),
    );
    let owner_script = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().unwrap());
    let mut intended = blocks(1, owner_script.clone());
    let opposite = blocks(2, owner_script.clone());
    let (intended_path, tip) = path(&intended, &first.chain_profile, now);
    let (opposite_path, _) = path(&opposite, &second.chain_profile, now);
    let root = &intended[1].txdata[0];
    let outpoint = OutPoint::new(root.compute_txid(), 0);
    let proof = isolated_input(
        &intended_path,
        &opposite_path,
        &intended[1].txdata[0],
        1,
        outpoint.vout,
    )
    .unwrap();
    let root_observed = TransactionObservation {
        transaction: root.clone(),
        location: TransactionLocation::Confirmed {
            block: intended[1].block_hash(),
            confirmations: 101,
        },
        tip: tip.clone(),
    };
    let observation = UtxoObservation::from_core(
        &root_observed,
        0,
        &serde_json::json!({
            "bestblock":tip.tip_hash,
            "confirmations":101,
            "value":rpc_coin(root_observed.transaction.output[0].value.to_sat()),
            "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
        }),
        tip.clone(),
    )
    .unwrap();
    let fee = 500;
    let funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: outpoint,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(first.amount),
                script_pubkey: first.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(root.output[0].value.to_sat() - first.amount - fee),
                script_pubkey: owner_script.clone(),
            },
        ],
    };
    let checked = check_regtest_funding_inputs(
        &funding,
        &[observation],
        std::slice::from_ref(&proof),
        &FundingInputPolicy {
            intended_path: &intended_path,
            opposite_path: &opposite_path,
            min_root_height: 0,
            min_root_depth: 100,
            now_utc: now,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    assert_eq!(checked.verified_root_depth(), 101);
    let maker = agreement.validated().terms()["maker_pubkey"]
        .as_str()
        .unwrap();
    let check = |tx: &Transaction,
                 identity: &str,
                 when: u64,
                 current_intended: &RegtestHeaderPath,
                 current_opposite: &RegtestHeaderPath,
                 local_fee_cap: u64| {
        bind_first_regtest_funding(FirstFundingRequest {
            agreement: &agreement,
            ready: &ready,
            inputs: &checked,
            funding: tx,
            owned_change: &owner_script,
            local_identity: identity,
            now_utc: when,
            current_intended,
            current_opposite,
            required_root_depth: 101,
            local_fee_cap,
            local_policy: &policy,
            first_capabilities: full_capabilities(current_intended, when),
            second_capabilities: full_capabilities(current_opposite, when),
        })
    };
    let bound = check(&funding, maker, now, &intended_path, &opposite_path, 700).unwrap();
    assert_eq!(bound.funding_txid(), funding.compute_txid());
    assert_eq!(bound.htlc_vout(), 0);
    assert!(check(
        &funding,
        take.author(),
        now,
        &intended_path,
        &opposite_path,
        700
    )
    .is_err());
    assert!(check(&funding, maker, now, &opposite_path, &opposite_path, 700).is_err());
    let mut changed = funding.clone();
    changed.output[1].value = Amount::from_sat(changed.output[1].value.to_sat() - 1);
    assert!(check(&changed, maker, now, &intended_path, &opposite_path, 700).is_err());
    assert!(check(
        &funding,
        maker,
        now + 31,
        &intended_path,
        &opposite_path,
        700
    )
    .is_err());
    assert!(check(&funding, maker, now, &intended_path, &opposite_path, 100).is_err());
    let mut journal = Journal::memory().unwrap();
    let local_ready = verify(6);
    let trade_id = agreement.validated().trade_id();
    journal
        .commit(
            trade_id,
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":local_ready.id(),
                "ready_event":local_ready.value(),
                "watch_installed":true,
                "watch_plan":watch_plan(&agreement, &intended_path, &opposite_path),
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: local_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    let request = FirstFundingRequest {
        agreement: &agreement,
        ready: &ready,
        inputs: &checked,
        funding: &funding,
        owned_change: &owner_script,
        local_identity: maker,
        now_utc: now,
        current_intended: &intended_path,
        current_opposite: &opposite_path,
        required_root_depth: 101,
        local_fee_cap: 700,
        local_policy: &policy,
        first_capabilities: full_capabilities(&intended_path, now),
        second_capabilities: full_capabilities(&opposite_path, now),
    };
    let disconnected = electrum_support::unavailable_electrum("purity", 1);
    let input_locators = checked.recovery_locators();
    let prep_policy = LocalFundingPreparationPolicy {
        risk: policy,
        quote: LocalFundingFeeQuotePolicy {
            target_blocks: 2,
            max_fee_sat: 700,
            max_quote_age_seconds: 30,
        },
    };
    let preparation_request = FundingPreparationRequest {
        locators: input_locators,
        input_pubkeys: &[owner],
        change_pubkey: owner,
        policy: prep_policy,
    };
    let native_before = journal.load(trade_id).unwrap();
    assert_eq!(
        purity_swap_runtime::prepare_native_regtest_funding(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            preparation_request,
            |_, _, _| panic!("unbound Initiator secret must not invoke signer"),
        )
        .unwrap(),
        FundingPreparationStatus::SecretNotBound
    );
    assert!(journal.load(trade_id).unwrap() == native_before);
    assert_eq!(
        prepare_regtest_funding_with_quote(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            preparation_request,
            |_, _, _| panic!("missing peer READY must not invoke signer"),
        )
        .unwrap(),
        FundingPreparationStatus::AwaitPeerReady
    );
    assert!(matches!(
        prepare_regtest_funding_with_quote(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            FundingPreparationRequest {
                locators: &[],
                ..preparation_request
            },
            |_, _, _| panic!("empty input grant must not invoke signer"),
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    assert_eq!(journal.load(trade_id).unwrap().unwrap().0, 1);
    let queue_policy = LocalFundingQueuePolicy {
        inputs: vec![OwnedFundingInput {
            outpoint: funding.input[0].previous_output,
            pubkey: owner,
        }],
        change_pubkey: owner,
        risk: policy,
    };
    assert_eq!(
        queue_regtest_frozen_funding(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            &queue_policy,
        )
        .unwrap(),
        FundingQueueStatus::NotReady
    );
    let invalid = LocalFundingQueuePolicy {
        inputs: vec![],
        ..queue_policy.clone()
    };
    assert!(matches!(
        queue_regtest_frozen_funding(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            &invalid,
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    let mut probe_journal = Journal::memory().unwrap();
    let electrum_first = electrum_support::unavailable_electrum("purity", 1);
    let electrum_second = electrum_support::unavailable_electrum("bitcoin", 1);
    assert!(matches!(
        stage_first_regtest_funding_with_backends(
            &mut probe_journal,
            0,
            request,
            &electrum_first,
            &electrum_second,
            &[owner_key],
            &owner_key,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(matches!(
        queue_first_regtest_funding_with_backends(
            &mut probe_journal,
            0,
            request,
            &electrum_first,
            &electrum_second,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(probe_journal
        .load(agreement.validated().trade_id())
        .unwrap()
        .is_none());
    let mut wrong_key = owner_key;
    wrong_key[31] = 11;
    let mut missing_watch_journal = Journal::memory().unwrap();
    assert!(missing_watch_journal
        .commit(
            trade_id,
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":local_ready.id(),
                "ready_event":local_ready.value(),
                "watch_installed":true,
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: local_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .is_err());
    let mut wrong_watch = watch_plan(&agreement, &intended_path, &opposite_path);
    wrong_watch["first"]["script_pubkey"] = format!("0020{}", "55".repeat(32)).into();
    let mut wrong_watch_journal = Journal::memory().unwrap();
    wrong_watch_journal
        .commit(
            trade_id,
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":local_ready.id(),
                "ready_event":local_ready.value(),
                "watch_installed":true,
                "watch_plan":wrong_watch,
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: local_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    assert!(stage_first_regtest_funding(
        &mut wrong_watch_journal,
        1,
        request,
        &[owner_key],
        &owner_key,
    )
    .is_err());
    assert!(
        stage_first_regtest_funding(&mut journal, 1, request, &[wrong_key], &owner_key).is_err()
    );
    assert!(owned_frozen_regtest_htlc_outpoint(&journal, &agreement).is_err());
    assert_eq!(journal.load(trade_id).unwrap().unwrap().0, 1);
    let (_, mut missing_transcript_state) = journal.load(trade_id).unwrap().unwrap();
    missing_transcript_state
        .as_object_mut()
        .unwrap()
        .remove("signed_agreement_transcript");
    let mut missing_transcript_journal = Journal::memory().unwrap();
    missing_transcript_journal
        .commit(
            trade_id,
            0,
            &missing_transcript_state,
            &[Action {
                id: local_ready.id().into(),
                payload: json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    assert!(stage_first_regtest_funding(
        &mut missing_transcript_journal,
        1,
        request,
        &[owner_key],
        &owner_key,
    )
    .is_err());
    assert!(missing_transcript_journal
        .load(trade_id)
        .unwrap()
        .unwrap()
        .1
        .get("frozen_funding")
        .is_none());
    // An external signature is not committed until the final evidence guard succeeds.
    let initial_state = journal.load(trade_id).unwrap().unwrap().1;
    let mut callback_journal = Journal::memory().unwrap();
    callback_journal
        .commit(
            trade_id,
            0,
            &initial_state,
            &[Action {
                id: local_ready.id().into(),
                payload: json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    let mut signer_calls = 0;
    let mut guard_calls = 0;
    for reject_guard in [true, false] {
        let result = stage_first_regtest_funding_with_signer(
            &mut callback_journal,
            1,
            request,
            &[owner],
            owner,
            |intent, unsigned, index| {
                signer_calls += 1;
                purity_swap::sign_funding(intent, unsigned, &[owner_key], &owner_key)
                    .map(|signatures| signatures[index])
            },
            |signed| {
                guard_calls += 1;
                assert_eq!(signed.compute_txid(), funding.compute_txid());
                assert!(!signed.input[0].witness.is_empty());
                if reject_guard {
                    Err(StageFundingError::Backend)
                } else {
                    Ok(now + 1)
                }
            },
        );
        if reject_guard {
            assert!(matches!(result, Err(StageFundingError::Backend)));
            let (revision, state) = callback_journal.load(trade_id).unwrap().unwrap();
            assert_eq!(revision, 1);
            assert_eq!(state, initial_state);
        } else {
            assert_eq!(result.unwrap(), funding.compute_txid());
            let (_, state) = callback_journal.load(trade_id).unwrap().unwrap();
            assert_eq!(state["staged_at_utc"], (now + 1).to_string());
            assert_eq!(state["funding_released"], false);
            assert!(!callback_journal
                .pending(trade_id)
                .unwrap()
                .iter()
                .any(|action| action.payload["type"] == "BROADCAST_FUNDING"));
        }
    }
    assert_eq!(signer_calls, 2);
    assert_eq!(guard_calls, 2);
    assert!(stage_first_regtest_funding_with_signer(
        &mut callback_journal,
        2,
        request,
        &[owner],
        owner,
        |_, _, _| panic!("frozen funding must not be signed twice"),
        |_| panic!("existing frozen funding must not run final guard"),
    )
    .is_err());
    for final_now in [now - 1, now + 31, agreement.validated().first_funding_utc()] {
        let mut expired_journal = Journal::memory().unwrap();
        expired_journal
            .commit(
                trade_id,
                0,
                &initial_state,
                &[Action {
                    id: local_ready.id().into(),
                    payload: json!({"type":"READY","event":local_ready.value()}),
                }],
            )
            .unwrap();
        assert!(stage_first_regtest_funding_with_signer(
            &mut expired_journal,
            1,
            request,
            &[owner],
            owner,
            |intent, unsigned, index| purity_swap::sign_funding(
                intent,
                unsigned,
                &[owner_key],
                &owner_key
            )
            .map(|signatures| signatures[index]),
            |_| Ok(final_now),
        )
        .is_err());
        assert_eq!(
            expired_journal.load(trade_id).unwrap().unwrap().1,
            initial_state
        );
    }
    let txid =
        stage_first_regtest_funding(&mut journal, 1, request, &[owner_key], &owner_key).unwrap();
    assert_eq!(txid, funding.compute_txid());
    let (revision, state) = journal.load(trade_id).unwrap().unwrap();
    assert_eq!(revision, 2);
    exercise_native_funding_notice(&state, &limits, trade_id, now, 1, "first");
    assert_eq!(state["frozen_funding"]["txid"], txid.to_string());
    let mut blocked = Journal::memory().unwrap();
    blocked
        .commit(
            trade_id,
            0,
            &initial_state,
            &[Action {
                id: local_ready.id().into(),
                payload: json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    stage_first_regtest_funding(&mut blocked, 1, request, &[owner_key], &owner_key).unwrap();
    let (blocked_revision, mut paused) = blocked.load(trade_id).unwrap().unwrap();
    paused["watch_reorg_pending"] = json!({"first":true,"second":true});
    blocked
        .commit(trade_id, blocked_revision, &paused, &[])
        .unwrap();
    let blocked_before = blocked.load(trade_id).unwrap().unwrap();
    assert_eq!(
        queue_regtest_frozen_funding(
            &mut blocked,
            &agreement,
            (&disconnected, &disconnected),
            &queue_policy
        )
        .unwrap(),
        FundingQueueStatus::Blocked
    );
    assert_eq!(blocked.load(trade_id).unwrap().unwrap(), blocked_before);
    assert!(!blocked
        .pending(trade_id)
        .unwrap()
        .iter()
        .any(|action| action.payload["type"] == "BROADCAST_FUNDING"));
    assert_eq!(
        prepare_regtest_funding_with_quote(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            preparation_request,
            |_, _, _| panic!("already frozen funding must not re-sign"),
        )
        .unwrap(),
        FundingPreparationStatus::AlreadyFrozen { txid }
    );

    for altered in [
        LocalFundingQueuePolicy {
            inputs: vec![OwnedFundingInput {
                outpoint: OutPoint::null(),
                pubkey: owner,
            }],
            ..queue_policy.clone()
        },
        LocalFundingQueuePolicy {
            inputs: vec![OwnedFundingInput {
                outpoint: funding.input[0].previous_output,
                pubkey: PublicKey::new(
                    SecretKey::from_slice(&wrong_key)
                        .unwrap()
                        .public_key(&Secp256k1::new()),
                ),
            }],
            ..queue_policy.clone()
        },
        LocalFundingQueuePolicy {
            change_pubkey: PublicKey::new(
                SecretKey::from_slice(&wrong_key)
                    .unwrap()
                    .public_key(&Secp256k1::new()),
            ),
            ..queue_policy.clone()
        },
        LocalFundingQueuePolicy {
            risk: LocalFundingRiskPolicy {
                max_fee_sat: 1,
                ..policy
            },
            ..queue_policy.clone()
        },
    ] {
        assert!(matches!(
            queue_regtest_frozen_funding(
                &mut journal,
                &agreement,
                (&disconnected, &disconnected),
                &altered,
            ),
            Err(StageFundingError::LocalPolicy)
        ));
        assert_eq!(journal.load(trade_id).unwrap().unwrap().0, 2);
    }
    let locators = &state["funding_input_locators"];
    assert_eq!(locators["version"], "1");
    assert_eq!(locators["funding_txid"], txid.to_string());
    assert_eq!(locators["intended_profile"], checked.profile());
    assert_eq!(locators["opposite_profile"], checked.opposite_profile());
    assert_eq!(
        locators["inputs"][0]["outpoint"],
        funding.input[0].previous_output.to_string()
    );
    assert_eq!(
        locators["inputs"][0]["root_txid"],
        funding.input[0].previous_output.txid.to_string()
    );
    assert_eq!(locators["inputs"][0]["root_height"], "1");
    assert_eq!(locators["inputs"][0]["steps"], serde_json::json!([]));
    assert_eq!(
        load_regtest_funding_input_locators(&journal, &agreement).unwrap(),
        checked.recovery_locators()
    );
    let mut removed_locators = state.clone();
    removed_locators
        .as_object_mut()
        .unwrap()
        .remove("funding_input_locators");
    assert!(journal
        .commit(trade_id, revision, &removed_locators, &[])
        .is_err());
    let mut changed_locators = state.clone();
    changed_locators["funding_input_locators"]["inputs"][0]["root_height"] = "2".into();
    assert!(journal
        .commit(trade_id, revision, &changed_locators, &[])
        .is_err());
    let mut locator_import = Journal::memory().unwrap();
    locator_import
        .import_recovery(
            &journal.export_recovery(trade_id, &[9; 32]).unwrap(),
            &[9; 32],
        )
        .unwrap();
    let recovered_state = locator_import.load(trade_id).unwrap().unwrap().1;
    for (pointer, invalid) in [
        ("/funding_input_locators/version", json!("2")),
        (
            "/funding_input_locators/funding_txid",
            json!("00".repeat(32)),
        ),
        (
            "/funding_input_locators/intended_profile",
            json!(checked.opposite_profile()),
        ),
        (
            "/funding_input_locators/opposite_profile",
            json!(checked.profile()),
        ),
        ("/funding_input_locators/inputs", json!([])),
        (
            "/funding_input_locators/inputs/0/outpoint",
            json!(format!("{}:1", txid)),
        ),
        ("/funding_input_locators/inputs/0/root_height", json!("01")),
        ("/funding_input_locators/inputs/0/root_height", json!("0")),
        (
            "/funding_input_locators/inputs/0/root_vout",
            json!("4294967296"),
        ),
        (
            "/funding_input_locators/inputs/0/root_txid",
            json!("00".repeat(32)),
        ),
        (
            "/funding_input_locators/inputs/0/opposite_root_block",
            locators["inputs"][0]["intended_root_block"].clone(),
        ),
        (
            "/funding_input_locators/inputs/0/steps",
            json!([{
                "txid":txid.to_string(), "block_hash":"00".repeat(32),
                "height":"100", "next_output_vout":"0"
            }]),
        ),
    ] {
        let mut invalid_state = recovered_state.clone();
        *invalid_state.pointer_mut(pointer).unwrap() = invalid;
        let mut rejected = Journal::memory().unwrap();
        assert!(
            rejected
                .import_recovery(
                    &authenticated_fixture_package(trade_id, &invalid_state),
                    &[9; 32]
                )
                .is_err(),
            "{pointer}"
        );
        assert!(rejected.load(trade_id).unwrap().is_none());
        assert!(rejected.pending(trade_id).unwrap().is_empty());
    }
    let mut legacy_state = recovered_state.clone();
    legacy_state
        .as_object_mut()
        .unwrap()
        .remove("funding_input_locators");
    let mut legacy_journal = Journal::memory().unwrap();
    legacy_journal
        .import_recovery(
            &authenticated_fixture_package(trade_id, &legacy_state),
            &[9; 32],
        )
        .unwrap();
    assert_eq!(
        legacy_journal.load(trade_id).unwrap().unwrap().1,
        legacy_state
    );
    assert!(legacy_journal
        .commit(trade_id, 1, &recovered_state, &[])
        .is_err());
    assert_eq!(
        legacy_journal.load(trade_id).unwrap().unwrap().1,
        legacy_state
    );
    assert!(load_regtest_funding_input_locators(&legacy_journal, &agreement).is_err());
    assert_eq!(state["funding_released"], false);
    assert_eq!(state["peer_ready_event_id"], ready.participant_event_id());
    assert_eq!(state["peer_ready_event"], events[7]["event"]);
    let mut bypass_state = state.clone();
    bypass_state
        .as_object_mut()
        .unwrap()
        .remove("signed_agreement_transcript");
    assert!(missing_transcript_journal
        .commit(trade_id, 1, &bypass_state, &[])
        .is_err());
    assert_eq!(
        owned_frozen_regtest_htlc_outpoint(&journal, &agreement).unwrap(),
        OutPoint::new(txid, 0),
    );
    let mut dropped = state.clone();
    dropped.as_object_mut().unwrap().remove("peer_ready_event");
    assert!(journal.commit(trade_id, 2, &dropped, &[]).is_err());
    let mut changed_stage_time = state.clone();
    changed_stage_time["staged_at_utc"] = "0".into();
    assert!(journal
        .commit(trade_id, 2, &changed_stage_time, &[])
        .is_err());
    assert!(
        stage_first_regtest_funding(&mut journal, 2, request, &[owner_key], &owner_key).is_err()
    );
    assert!(queue_first_regtest_funding(&mut journal, 2, request).is_err());
    let (later_intended_path, later_tip) = path(&intended, &first.chain_profile, now + 1);
    let (later_opposite_path, _) = path(&opposite, &second.chain_profile, now + 1);
    let later_root_observed = TransactionObservation {
        transaction: root.clone(),
        location: TransactionLocation::Confirmed {
            block: intended[1].block_hash(),
            confirmations: 101,
        },
        tip: later_tip.clone(),
    };
    let later_observation = UtxoObservation::from_core(
        &later_root_observed,
        0,
        &serde_json::json!({
            "bestblock":later_tip.tip_hash,
            "confirmations":101,
            "value":rpc_coin(later_root_observed.transaction.output[0].value.to_sat()),
            "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
        }),
        later_tip,
    )
    .unwrap();
    let later_checked = check_regtest_funding_inputs(
        &funding,
        &[later_observation],
        &[proof],
        &FundingInputPolicy {
            intended_path: &later_intended_path,
            opposite_path: &later_opposite_path,
            min_root_height: 0,
            min_root_depth: 101,
            now_utc: now + 1,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    let release_request = FirstFundingRequest {
        inputs: &later_checked,
        now_utc: now + 1,
        current_intended: &later_intended_path,
        current_opposite: &later_opposite_path,
        ..request
    };
    assert!(queue_first_regtest_funding(&mut journal, 2, release_request).is_err());
    let (_, mut watched_state) = journal.load(trade_id).unwrap().unwrap();
    watched_state["watch_cursors"] = caught_up_cursors(&later_intended_path, &later_opposite_path);
    watched_state["watch_cursors"]["second"]["observed_at_utc"] = "1".into();
    journal.commit(trade_id, 2, &watched_state, &[]).unwrap();
    assert!(queue_first_regtest_funding(&mut journal, 3, release_request).is_err());
    watched_state["watch_cursors"] = caught_up_cursors(&later_intended_path, &later_opposite_path);
    watched_state["watch_cursors"]["second"]["tip_hash"] = "00".repeat(32).into();
    journal.commit(trade_id, 3, &watched_state, &[]).unwrap();
    assert!(queue_first_regtest_funding(&mut journal, 4, release_request).is_err());
    watched_state["watch_cursors"] = caught_up_cursors(&later_intended_path, &later_opposite_path);
    journal.commit(trade_id, 4, &watched_state, &[]).unwrap();
    assert_eq!(
        queue_first_regtest_funding(&mut journal, 5, release_request).unwrap(),
        txid
    );
    let queued_revision = journal.load(trade_id).unwrap().unwrap().0;
    assert_eq!(
        queue_regtest_frozen_funding(
            &mut journal,
            &agreement,
            (&disconnected, &disconnected),
            &queue_policy
        )
        .unwrap(),
        FundingQueueStatus::AlreadyQueued { txid }
    );
    assert_eq!(journal.load(trade_id).unwrap().unwrap().0, queued_revision);
    assert_eq!(
        journal.load(trade_id).unwrap().unwrap().1["funding_released"],
        true
    );
    assert!(journal.pending(trade_id).unwrap().iter().any(|action| {
        action.payload["type"] == "BROADCAST_FUNDING"
            && action.payload["txid"] == txid.to_string()
            && action.payload["raw_hex"] == state["frozen_funding"]["raw_hex"]
    }));
    let mut abort_journal = Journal::memory().unwrap();
    abort_journal
        .commit(
            trade_id,
            0,
            &json!({
                "ready_sent":true,
                "ready_event_id":local_ready.id(),
                "ready_event":local_ready.value(),
                "watch_installed":true,
                "watch_plan":watch_plan(&agreement, &intended_path, &opposite_path),
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: local_ready.id().into(),
                payload: json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    stage_first_regtest_funding(&mut abort_journal, 1, request, &[owner_key], &owner_key).unwrap();
    let (revision, mut abort_state) = abort_journal.load(trade_id).unwrap().unwrap();
    abort_state["watch_cursors"] = caught_up_cursors(&later_intended_path, &later_opposite_path);
    abort_journal
        .commit(trade_id, revision, &abort_state, &[])
        .unwrap();
    queue_first_regtest_funding(&mut abort_journal, revision + 1, release_request).unwrap();
    let (revision, _) = abort_journal.load(trade_id).unwrap().unwrap();
    assert!(
        begin_regtest_funding_cancel_after_abort(&mut abort_journal, &agreement, revision,)
            .is_err()
    );
    let abort_now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let mut abort_body = events[9]["event"].clone();
    abort_body.as_object_mut().unwrap().remove("event_id");
    abort_body.as_object_mut().unwrap().remove("signature");
    abort_body["created_at"] = (abort_now - 1).to_string().into();
    abort_body["expires_at"] = (abort_now + 300).to_string().into();
    let mut maker_key = [0u8; 32];
    maker_key[31] = 1;
    let abort = purity_wire::sign(
        abort_body,
        &maker_key,
        &[0u8; 32],
        purity_wire::VerifyTime {
            now: abort_now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    stage_local_abort(&mut abort_journal, &agreement, &abort, abort_now).unwrap();
    let (revision, _) = abort_journal.load(trade_id).unwrap().unwrap();
    begin_regtest_funding_cancel_after_abort(&mut abort_journal, &agreement, revision).unwrap();
    let (revision, mut cancelling) = abort_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(
        cancelling["funding_cancel_record"]["abort_event_id"],
        abort.id()
    );
    assert_eq!(
        cancelling["funding_cancel_record"]["funding_txid"],
        txid.to_string()
    );
    assert!(
        purity_wire::uint(&cancelling["funding_cancel_record"]["requested_at_utc"]).unwrap()
            < agreement.validated().first_funding_utc()
    );
    assert!(abort_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|action| { action.payload["type"] != "BROADCAST_FUNDING" }));
    let unavailable = electrum_support::unavailable_electrum("purity", 1);
    let cancel_recovery = poll_durable_regtest_queued_cancels(
        &mut abort_journal,
        &limits,
        [&unavailable, &unavailable],
    )
    .unwrap();
    assert!(cancel_recovery.iter().any(|item| {
        item.trade_id == trade_id
            && matches!(
                item.status,
                RecoveryCancelStatus::CancelRequestedNoCandidate
            )
    }));
    assert!(
        begin_regtest_funding_cancel_after_abort(&mut abort_journal, &agreement, revision,)
            .is_err()
    );
    cancelling["funding_cancel_record"]["abort_event_id"] = "00".repeat(32).into();
    assert!(abort_journal
        .commit(trade_id, revision, &cancelling, &[])
        .is_err());
    let disconnected = electrum_support::unavailable_electrum("purity", 1);
    let mut disconnected_journal = Journal::memory().unwrap();
    disconnected_journal
        .commit(
            trade_id,
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":local_ready.id(),
                "ready_event":local_ready.value(),
                "watch_installed":true,
                "watch_plan":watch_plan(&agreement, &intended_path, &opposite_path),
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: local_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    stage_first_regtest_funding(
        &mut disconnected_journal,
        1,
        request,
        &[owner_key],
        &owner_key,
    )
    .unwrap();
    let (_, mut disconnected_state) = disconnected_journal.load(trade_id).unwrap().unwrap();
    disconnected_state["watch_cursors"] =
        caught_up_cursors(&later_intended_path, &later_opposite_path);
    disconnected_journal
        .commit(trade_id, 2, &disconnected_state, &[])
        .unwrap();
    queue_first_regtest_funding(&mut disconnected_journal, 3, release_request).unwrap();
    assert!(
        reconcile_queued_regtest_funding(&mut disconnected_journal, &agreement, &disconnected)
            .is_err()
    );
    assert_eq!(
        disconnected_journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["first"],
        true,
    );
    assert!(disconnected_journal
        .has_unacked_action(trade_id, &format!("funding:{txid}"))
        .unwrap());
    assert!(disconnected_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|action| action.id != format!("funding:{txid}")));
    assert!(matches!(
        advance_regtest_funding_cancel_agent(
            &mut disconnected_journal,
            &agreement,
            &disconnected,
            |_, _| panic!("unavailable backend must not sign a cancel"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(run_regtest_funding_cancel_agent_loop(
        &mut disconnected_journal,
        &agreement,
        &disconnected,
        Duration::ZERO,
        |_, _| panic!("zero interval must not prepare a cancel"),
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    let cancel_reprice_policy = LocalCancelReplacementPolicy {
        max_fee_sat: 10_000,
        min_fee_increment_sat: 1_000,
    };
    assert!(matches!(
        advance_regtest_funding_cancel_agent_with_reprice(
            &mut disconnected_journal,
            &agreement,
            &disconnected,
            cancel_reprice_policy,
            |_, _| panic!("backend outage must not sign initial cancellation"),
            |_, _, _| panic!("backend outage must not reprice cancellation"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(run_regtest_funding_cancel_agent_loop_with_reprice(
        &mut disconnected_journal,
        &agreement,
        &disconnected,
        cancel_reprice_policy,
        Duration::ZERO,
        (
            |_, _| panic!("zero interval must not sign initial cancellation"),
            |_, _, _| panic!("zero interval must not reprice cancellation"),
        ),
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    assert!(matches!(
        advance_regtest_cancel_refund_recovery(
            &mut disconnected_journal,
            &agreement,
            &disconnected,
            None,
            |_, _| panic!("unavailable backend must not sign a cancel"),
            |_, _| panic!("unavailable backend must not sign a refund"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(run_regtest_cancel_refund_agent_loop(
        &mut disconnected_journal,
        &agreement,
        &disconnected,
        None,
        Duration::ZERO,
        (
            |_, _| panic!("zero interval must not prepare a cancel"),
            |_, _| panic!("zero interval must not prepare a refund"),
        ),
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    assert!(matches!(
        advance_regtest_cancel_refund_recovery_with_reprice(
            &mut disconnected_journal,
            &agreement,
            &disconnected,
            CancelRefundReplacementPolicy {
                cancel: cancel_reprice_policy,
                refund: None,
            },
            (
                |_, _| panic!("unavailable backend must not sign initial cancellation"),
                |_, _, _| panic!("unavailable backend must not reprice cancellation"),
                |_, _| panic!("unavailable backend must not sign refund"),
            ),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(run_regtest_cancel_refund_agent_loop_with_reprice(
        &mut disconnected_journal,
        &agreement,
        &disconnected,
        CancelRefundReplacementPolicy {
            cancel: cancel_reprice_policy,
            refund: None,
        },
        Duration::ZERO,
        (
            |_, _| panic!("zero interval must not sign initial cancellation"),
            |_, _, _| panic!("zero interval must not reprice cancellation"),
            |_, _| panic!("zero interval must not sign refund"),
        ),
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    let (revision, mut cancelling) = disconnected_journal.load(trade_id).unwrap().unwrap();
    cancelling["funding_cancel_requested"] = true.into();
    cancelling["funding_cancel_record"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "funding_txid":txid.to_string(),
        "requested_at_utc":agreement.validated().first_funding_utc().to_string(),
        "cutoff_utc":agreement.validated().first_funding_utc().to_string(),
    });
    disconnected_journal
        .commit(trade_id, revision, &cancelling, &[])
        .unwrap();
    assert!(matches!(
        reconcile_queued_regtest_funding(&mut disconnected_journal, &agreement, &disconnected),
        Err(StageFundingError::Backend)
    ));
    assert!(disconnected_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|action| action.id != format!("funding:{txid}")));
    assert!(queue_first_regtest_funding(&mut journal, 6, release_request).is_err());

    let signed_first: Transaction =
        deserialize(&hex::decode(state["frozen_funding"]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let mut funding_block = Block {
        header: intended.last().unwrap().header,
        txdata: vec![coinbase(102, 1, owner_script.clone()), signed_first.clone()],
    };
    funding_block.header.prev_blockhash = intended.last().unwrap().block_hash();
    funding_block.header.time += 600;
    funding_block.txdata[0].input[0].witness = Witness::from_slice(&[[0u8; 32]]);
    let commitment =
        Block::compute_witness_commitment(&funding_block.witness_root().unwrap(), &[0u8; 32]);
    funding_block.txdata[0].output.push(TxOut {
        value: Amount::ZERO,
        script_pubkey: ScriptBuf::from_bytes(
            [
                vec![0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed],
                commitment.to_byte_array().to_vec(),
            ]
            .concat(),
        ),
    });
    funding_block.header.nonce = 0;
    funding_block.header.merkle_root = funding_block.compute_merkle_root().unwrap();
    intended.push(funding_block.clone());
    let (confirmed_first_path, confirmed_first_tip) = path(&intended, &first.chain_profile, now);
    let first_observation = TransactionObservation {
        transaction: signed_first.clone(),
        location: TransactionLocation::Confirmed {
            block: funding_block.block_hash(),
            confirmations: 1,
        },
        tip: confirmed_first_tip.clone(),
    };
    let first_output = confirmed_htlc(
        &confirmed_first_path,
        &first_observation.transaction,
        102,
        0,
        now,
        30,
    )
    .unwrap();
    let redeem_key_number = [30u8, 32]
        .into_iter()
        .find(|number| {
            let mut key = [0u8; 32];
            key[31] = *number;
            let pubkey = PublicKey::new(
                SecretKey::from_slice(&key)
                    .unwrap()
                    .public_key(&Secp256k1::new()),
            );
            agreement.validated().terms()["first"]["redeem_pubkey"] == pubkey.to_string()
        })
        .unwrap();
    let mut redeem_key = [0u8; 32];
    redeem_key[31] = redeem_key_number;
    let redeem_tx = first
        .htlc
        .spend(
            first_output.outpoint(),
            first.amount,
            first.payout_script.clone(),
            500,
            false,
        )
        .unwrap();
    let spend_request = ObservedSpendRequest {
        agreement: &agreement,
        ready: &ready,
        first_leg: true,
        refund: false,
        output: &first_output,
        current_path: &confirmed_first_path,
        local_identity: take.author(),
        now_utc: now,
        unsigned_tx: &redeem_tx,
        local_fee_cap: 700,
    };
    let first_signature = sign_observed_regtest_htlc_spend(spend_request, &redeem_key).unwrap();
    let external_signature =
        sign_observed_regtest_htlc_spend_with(spend_request, |intent, unsigned, context| {
            assert_eq!(
                context.agreement.validated().trade_id(),
                agreement.validated().trade_id()
            );
            assert_eq!(
                context.ready.agreement_id(),
                agreement.validated().agreement_id()
            );
            assert_eq!(
                context.ready.initiator_event_id(),
                ready.initiator_event_id()
            );
            assert_eq!(context.output.outpoint(), first_output.outpoint());
            assert_eq!(
                context.current_path.tip_observation().tip_hash,
                confirmed_first_path.tip_observation().tip_hash
            );
            assert_eq!(context.local_fee_cap, 700);
            assert!(context.first_leg && !context.refund);
            assert_eq!(context.unsigned_tx, &redeem_tx);
            sign_htlc_spend(intent, unsigned, &redeem_key)
        })
        .unwrap();
    assert_eq!(external_signature, first_signature);
    let mut signed_redeem = redeem_tx.clone();
    signed_redeem.input[0].witness = Witness::from_slice(&[
        first_signature.to_vec(),
        vec![7u8; 32],
        vec![1u8],
        first.htlc.script().as_bytes().to_vec(),
    ]);
    first
        .htlc
        .verify_signed_spend(
            &signed_redeem,
            first_output.outpoint(),
            first_output.output(),
            false,
        )
        .unwrap();
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            local_fee_cap: 499,
            ..spend_request
        },
        &redeem_key
    )
    .is_err());
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            local_identity: maker,
            ..spend_request
        },
        &redeem_key
    )
    .is_err());
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            current_path: &opposite_path,
            ..spend_request
        },
        &redeem_key
    )
    .is_err());
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            now_utc: now + 31,
            ..spend_request
        },
        &redeem_key
    )
    .is_err());
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            refund: true,
            ..spend_request
        },
        &redeem_key
    )
    .is_err());
    let refund_tx = first
        .htlc
        .spend(
            first_output.outpoint(),
            first.amount,
            first.refund_script.clone(),
            500,
            true,
        )
        .unwrap();
    let mut refund_key = [0u8; 32];
    refund_key[31] = 12;
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            refund: true,
            local_identity: maker,
            unsigned_tx: &refund_tx,
            ..spend_request
        },
        &refund_key
    )
    .is_err());
    let mut wrong_destination = redeem_tx.clone();
    wrong_destination.output[0].script_pubkey = owner_script.clone();
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            unsigned_tx: &wrong_destination,
            ..spend_request
        },
        &redeem_key
    )
    .is_err());
    let refund_now = 1_800_013_000;
    let mut refund_blocks = intended.clone();
    for height in 103..=113 {
        let mut block = Block {
            header: refund_blocks.last().unwrap().header,
            txdata: vec![coinbase(height, 1, owner_script.clone())],
        };
        block.header.prev_blockhash = refund_blocks.last().unwrap().block_hash();
        block.header.time = 1_800_009_000 + (height - 103) as u32 * 600;
        block.header.merkle_root = block.compute_merkle_root().unwrap();
        block.header.nonce = 0;
        refund_blocks.push(block);
    }
    let (refund_path, refund_tip) = path(&refund_blocks, &first.chain_profile, refund_now);
    assert!(first.htlc.refund_available(refund_tip.mtp));
    let refund_observation = TransactionObservation {
        transaction: signed_first.clone(),
        location: TransactionLocation::Confirmed {
            block: funding_block.block_hash(),
            confirmations: 12,
        },
        tip: refund_tip.clone(),
    };
    let refund_output = confirmed_htlc(
        &refund_path,
        &refund_observation.transaction,
        102,
        0,
        refund_now,
        30,
    )
    .unwrap();
    let fee_bumped_refund = first
        .htlc
        .spend(
            refund_output.outpoint(),
            first.amount,
            first.refund_script.clone(),
            700,
            true,
        )
        .unwrap();
    let refund_signature = sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            agreement: &agreement,
            ready: &ready,
            first_leg: true,
            refund: true,
            output: &refund_output,
            current_path: &refund_path,
            local_identity: maker,
            now_utc: refund_now,
            unsigned_tx: &fee_bumped_refund,
            local_fee_cap: 700,
        },
        &refund_key,
    )
    .unwrap();
    let mut signed_refund = fee_bumped_refund;
    signed_refund.input[0].witness = Witness::from_slice(&[
        refund_signature.to_vec(),
        vec![],
        first.htlc.script().as_bytes().to_vec(),
    ]);
    first
        .htlc
        .verify_signed_spend(
            &signed_refund,
            refund_output.outpoint(),
            refund_output.output(),
            true,
        )
        .unwrap();
    let mut notice_body = events[8]["event"].clone();
    notice_body.as_object_mut().unwrap().remove("event_id");
    notice_body.as_object_mut().unwrap().remove("signature");
    notice_body["payload"]["txid"] = txid.to_string().into();
    notice_body["payload"]["vout"] = "0".into();
    notice_body["payload"]["amount"] = first.amount.to_string().into();
    notice_body["payload"]["script_hash"] =
        bitcoin::hashes::sha256::Hash::hash(first.htlc.script().as_bytes())
            .to_string()
            .into();
    let mut maker_key = [0u8; 32];
    maker_key[31] = 1;
    let notice = purity_wire::sign(
        notice_body.clone(),
        &maker_key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let second_root = &opposite[1].txdata[0];
    let second_outpoint = OutPoint::new(second_root.compute_txid(), 0);
    let second_funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: second_outpoint,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(second.amount),
                script_pubkey: second.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(second_root.output[0].value.to_sat() - second.amount - fee),
                script_pubkey: owner_script.clone(),
            },
        ],
    };
    let second_proof = isolated_input(
        &opposite_path,
        &confirmed_first_path,
        &opposite[1].txdata[0],
        1,
        second_outpoint.vout,
    )
    .unwrap();
    let second_observation = TransactionObservation {
        transaction: second_root.clone(),
        location: TransactionLocation::Confirmed {
            block: opposite[1].block_hash(),
            confirmations: 101,
        },
        tip: opposite_path.tip_observation().clone(),
    };
    let second_utxo = UtxoObservation::from_core(
        &second_observation,
        0,
        &serde_json::json!({
            "bestblock":opposite_path.tip_observation().tip_hash,
            "confirmations":101,
            "value":rpc_coin(second_observation.transaction.output[0].value.to_sat()),
            "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
        }),
        opposite_path.tip_observation().clone(),
    )
    .unwrap();
    let checked_second = check_regtest_funding_inputs(
        &second_funding,
        &[second_utxo],
        std::slice::from_ref(&second_proof),
        &FundingInputPolicy {
            intended_path: &opposite_path,
            opposite_path: &confirmed_first_path,
            min_root_height: 0,
            min_root_depth: 100,
            now_utc: now,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    let participant = agreement.validated().terms()["taker_pubkey"]
        .as_str()
        .unwrap();
    let second_request = SecondFundingRequest {
        agreement: &agreement,
        ready: &ready,
        first_notice: &notice,
        first_output: &first_output,
        inputs: &checked_second,
        funding: &second_funding,
        owned_change: &owner_script,
        local_identity: participant,
        now_utc: now,
        current_first: &confirmed_first_path,
        current_second: &opposite_path,
        required_root_depth: 101,
        min_first_confirmations: 1,
        local_fee_cap: 700,
        local_policy: &policy,
        first_capabilities: full_capabilities(&confirmed_first_path, now),
        second_capabilities: full_capabilities(&opposite_path, now),
    };
    assert!(matches!(
        stage_second_regtest_funding_with_backends(
            &mut probe_journal,
            0,
            second_request,
            &electrum_first,
            &electrum_second,
            &[owner_key],
            &owner_key,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(matches!(
        queue_second_regtest_funding_with_backends(
            &mut probe_journal,
            0,
            second_request,
            &electrum_first,
            &electrum_second,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(probe_journal
        .load(agreement.validated().trade_id())
        .unwrap()
        .is_none());
    let amount_too_low = LocalFundingRiskPolicy {
        max_own_amount: second.amount - 1,
        ..policy
    };
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        local_policy: &amount_too_low,
        ..second_request
    })
    .is_err());
    let work_too_strict = LocalFundingRiskPolicy {
        min_first_chainwork_delta: 3,
        ..policy
    };
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        local_policy: &work_too_strict,
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        first_capabilities: CoreCapabilities {
            confirmed_script_scan: false,
            ..full_capabilities(&confirmed_first_path, now)
        },
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        first_capabilities: CoreCapabilities {
            observed_at_utc: full_capabilities(&confirmed_first_path, now).observed_at_utc - 31,
            ..full_capabilities(&confirmed_first_path, now)
        },
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        second_capabilities: full_capabilities(&confirmed_first_path, now),
        ..second_request
    })
    .is_err());
    let second_bound = bind_second_regtest_funding(second_request).unwrap();
    assert_eq!(second_bound.funding_txid(), second_funding.compute_txid());
    assert_eq!(second_bound.htlc_vout(), 0);
    let extended_ready = [6usize, 7].map(|index| {
        let mut body = events[index]["event"].clone();
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body["expires_at"] = (now + 2000).to_string().into();
        let mut key = [0u8; 32];
        key[31] = if index == 6 { 1 } else { 2 };
        purity_wire::sign(
            body,
            &key,
            &[0; 32],
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    });
    let mut long_notice_body = notice.value().clone();
    long_notice_body.as_object_mut().unwrap().remove("event_id");
    long_notice_body
        .as_object_mut()
        .unwrap()
        .remove("signature");
    long_notice_body["expires_at"] = (now + 2000).to_string().into();
    long_notice_body["payload"]["ready_events"] =
        json!([extended_ready[0].value(), extended_ready[1].value()]);
    let long_notice = purity_wire::sign(
        long_notice_body,
        &maker_key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    for late_now in [
        agreement.validated().first_funding_utc(),
        agreement.validated().second_funding_utc() - 1,
        agreement.validated().second_funding_utc(),
    ] {
        let long_pair = agreement
            .validate_ready_pair(&extended_ready[0], &extended_ready[1], late_now)
            .unwrap();
        let (late_first_path, late_first_tip) = path(&intended, &first.chain_profile, late_now);
        let (late_second_path, late_second_tip) = path(&opposite, &second.chain_profile, late_now);
        let fresh_first = TransactionObservation {
            tip: late_first_tip.clone(),
            ..first_observation.clone()
        };
        let fresh_first_output = confirmed_htlc(
            &late_first_path,
            &fresh_first.transaction,
            102,
            0,
            late_now,
            30,
        )
        .unwrap();
        let fresh_second = TransactionObservation {
            tip: late_second_tip.clone(),
            ..second_observation.clone()
        };
        let fresh_second_utxo=UtxoObservation::from_core(&fresh_second,0,&json!({"bestblock":late_second_tip.tip_hash,"confirmations":101,"value":rpc_coin(second_root.output[0].value.to_sat()),"scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}}),late_second_tip).unwrap();
        let fresh_proof = isolated_input(
            &late_second_path,
            &late_first_path,
            &opposite[1].txdata[0],
            1,
            second_outpoint.vout,
        )
        .unwrap();
        let fresh_inputs = check_regtest_funding_inputs(
            &second_funding,
            &[fresh_second_utxo],
            &[fresh_proof],
            &FundingInputPolicy {
                intended_path: &late_second_path,
                opposite_path: &late_first_path,
                min_root_height: 0,
                min_root_depth: 100,
                now_utc: late_now,
                max_age_seconds: 30,
            },
        )
        .unwrap();
        let result = bind_second_regtest_funding(SecondFundingRequest {
            ready: &long_pair,
            first_notice: &long_notice,
            first_output: &fresh_first_output,
            inputs: &fresh_inputs,
            now_utc: late_now,
            current_first: &late_first_path,
            current_second: &late_second_path,
            first_capabilities: full_capabilities(&late_first_path, late_now),
            second_capabilities: full_capabilities(&late_second_path, late_now),
            ..second_request
        });
        assert_eq!(
            result.is_ok(),
            late_now < agreement.validated().second_funding_utc()
        );
    }

    assert!(bind_second_regtest_funding(SecondFundingRequest {
        local_identity: maker,
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        required_root_depth: 102,
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        min_first_confirmations: 2,
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        current_first: &intended_path,
        ..second_request
    })
    .is_err());
    let wrong_notice = {
        let mut body = notice_body;
        body["payload"]["txid"] = "44".repeat(32).into();
        purity_wire::sign(
            body,
            &maker_key,
            &[0; 32],
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        first_notice: &wrong_notice,
        ..second_request
    })
    .is_err());
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        now_utc: now + 31,
        ..second_request
    })
    .is_err());

    let mut participant_journal = Journal::memory().unwrap();
    let participant_ready = verify(7);
    participant_journal
        .commit(
            trade_id,
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":participant_ready.id(),
                "ready_event":participant_ready.value(),
                "watch_installed":true,
                "watch_plan":watch_plan(&agreement, &confirmed_first_path, &opposite_path),
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: participant_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":participant_ready.value()}),
            }],
        )
        .unwrap();
    assert!(stage_second_regtest_funding(
        &mut participant_journal,
        1,
        second_request,
        &[wrong_key],
        &owner_key,
    )
    .is_err());
    assert_eq!(participant_journal.load(trade_id).unwrap().unwrap().0, 1);
    let second_initial = participant_journal.load(trade_id).unwrap().unwrap().1;
    let mut second_callback_journal = Journal::memory().unwrap();
    second_callback_journal
        .commit(
            trade_id,
            0,
            &second_initial,
            &[Action {
                id: participant_ready.id().into(),
                payload: json!({"type":"READY","event":participant_ready.value()}),
            }],
        )
        .unwrap();
    assert!(stage_second_regtest_funding_with_signer(
        &mut second_callback_journal,
        1,
        second_request,
        &[owner],
        owner,
        |intent, unsigned, index| purity_swap::sign_funding(
            intent,
            unsigned,
            &[owner_key],
            &owner_key
        )
        .map(|signatures| signatures[index]),
        |_| Err(StageFundingError::Backend),
    )
    .is_err());
    assert_eq!(
        second_callback_journal.load(trade_id).unwrap().unwrap().1,
        second_initial
    );
    assert_eq!(
        stage_second_regtest_funding_with_signer(
            &mut second_callback_journal,
            1,
            second_request,
            &[owner],
            owner,
            |intent, unsigned, index| purity_swap::sign_funding(
                intent,
                unsigned,
                &[owner_key],
                &owner_key
            )
            .map(|signatures| signatures[index]),
            |_| Ok(now + 1),
        )
        .unwrap(),
        second_funding.compute_txid()
    );
    let (_, second_callback_state) = second_callback_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(second_callback_state["funding_released"], false);
    assert_eq!(
        second_callback_state["first_funding_notice_event_id"],
        second_request.first_notice.id()
    );
    assert_eq!(
        second_callback_state["staged_at_utc"],
        (now + 1).to_string()
    );
    let second_txid = stage_second_regtest_funding(
        &mut participant_journal,
        1,
        second_request,
        &[owner_key],
        &owner_key,
    )
    .unwrap();
    assert_eq!(second_txid, second_funding.compute_txid());
    let (revision, participant_state) = participant_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(revision, 2);
    exercise_native_funding_notice(&participant_state, &limits, trade_id, now, 2, "second");
    assert_eq!(
        participant_state["frozen_funding"]["txid"],
        second_txid.to_string()
    );
    assert_eq!(
        participant_state["peer_ready_event_id"],
        ready.initiator_event_id()
    );
    assert_eq!(participant_state["funding_released"], false);
    assert_eq!(
        participant_state["funding_input_locators"]["funding_txid"],
        second_txid.to_string()
    );
    assert_eq!(
        participant_state["funding_input_locators"]["inputs"][0]["outpoint"],
        second_funding.input[0].previous_output.to_string()
    );
    assert_eq!(
        participant_state["first_funding_notice_event_id"],
        notice.id()
    );
    assert_eq!(
        participant_state["first_funding_outpoint"]["txid"],
        txid.to_string()
    );
    assert_eq!(
        participant_state["peer_first_funding_confirmation"]["txid"],
        txid.to_string()
    );
    assert_eq!(
        participant_state["peer_first_funding_confirmation"]["vout"],
        "0"
    );
    assert_eq!(
        participant_state["peer_first_funding_confirmation"]["block_hash"],
        funding_block.block_hash().to_string()
    );
    let mut changed_first_confirmation = participant_state.clone();
    changed_first_confirmation["peer_first_funding_confirmation"]["block_hash"] =
        "11".repeat(32).into();
    assert!(participant_journal
        .commit(trade_id, revision, &changed_first_confirmation, &[])
        .is_err());
    let mut missing_first_confirmation = participant_state.clone();
    missing_first_confirmation
        .as_object_mut()
        .unwrap()
        .remove("peer_first_funding_confirmation");
    assert!(participant_journal
        .commit(trade_id, revision, &missing_first_confirmation, &[])
        .is_err());
    let mut missing_notice = participant_state.clone();
    missing_notice
        .as_object_mut()
        .unwrap()
        .remove("first_funding_notice_event");
    assert!(participant_journal
        .commit(trade_id, 2, &missing_notice, &[])
        .is_err());
    let mut switched_outpoint = participant_state.clone();
    switched_outpoint["first_funding_outpoint"]["vout"] = "1".into();
    assert!(participant_journal
        .commit(trade_id, 2, &switched_outpoint, &[])
        .is_err());
    assert!(stage_second_regtest_funding(
        &mut participant_journal,
        2,
        second_request,
        &[owner_key],
        &owner_key,
    )
    .is_err());
    assert!(queue_second_regtest_funding(&mut participant_journal, 2, second_request).is_err());
    let (later_first_path, later_first_tip) = path(&intended, &first.chain_profile, now + 1);
    let (later_second_path, later_second_tip) = path(&opposite, &second.chain_profile, now + 1);
    let later_first_observation = TransactionObservation {
        transaction: signed_first.clone(),
        location: TransactionLocation::Confirmed {
            block: funding_block.block_hash(),
            confirmations: 1,
        },
        tip: later_first_tip.clone(),
    };
    let later_first_output = confirmed_htlc(
        &later_first_path,
        &later_first_observation.transaction,
        102,
        0,
        now + 1,
        30,
    )
    .unwrap();
    let later_second_observation = TransactionObservation {
        transaction: second_root.clone(),
        location: TransactionLocation::Confirmed {
            block: opposite[1].block_hash(),
            confirmations: 101,
        },
        tip: later_second_tip.clone(),
    };
    let later_second_utxo = UtxoObservation::from_core(
        &later_second_observation,
        0,
        &serde_json::json!({
            "bestblock":later_second_tip.tip_hash,
            "confirmations":101,
            "value":rpc_coin(later_second_observation.transaction.output[0].value.to_sat()),
            "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
        }),
        later_second_tip,
    )
    .unwrap();
    let later_checked_second = check_regtest_funding_inputs(
        &second_funding,
        &[later_second_utxo],
        &[second_proof],
        &FundingInputPolicy {
            intended_path: &later_second_path,
            opposite_path: &later_first_path,
            min_root_height: 0,
            min_root_depth: 101,
            now_utc: now + 1,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    let second_release_request = SecondFundingRequest {
        inputs: &later_checked_second,
        first_output: &later_first_output,
        now_utc: now + 1,
        current_first: &later_first_path,
        current_second: &later_second_path,
        ..second_request
    };
    assert!(
        queue_second_regtest_funding(&mut participant_journal, 2, second_release_request).is_err()
    );
    let (_, mut watched_state) = participant_journal.load(trade_id).unwrap().unwrap();
    watched_state["watch_cursors"] = caught_up_cursors(&later_first_path, &later_second_path);
    participant_journal
        .commit(trade_id, 2, &watched_state, &[])
        .unwrap();
    assert_eq!(
        queue_second_regtest_funding(&mut participant_journal, 3, second_release_request).unwrap(),
        second_txid
    );
    assert_eq!(
        owned_frozen_regtest_htlc_outpoint(&participant_journal, &agreement).unwrap(),
        OutPoint::new(second_txid, 0),
    );
    assert!(participant_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .any(|action| {
            action.payload["type"] == "BROADCAST_FUNDING"
                && action.payload["txid"] == second_txid.to_string()
                && action.payload["raw_hex"] == participant_state["frozen_funding"]["raw_hex"]
        }));
    let stale_participant_backup = participant_journal
        .export_recovery(trade_id, &[93u8; 32])
        .unwrap();
    let mut disconnected_participant = Journal::memory().unwrap();
    disconnected_participant
        .commit(
            trade_id,
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":participant_ready.id(),
                "ready_event":participant_ready.value(),
                "watch_installed":true,
                "watch_plan":watch_plan(&agreement, &confirmed_first_path, &opposite_path),
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: participant_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":participant_ready.value()}),
            }],
        )
        .unwrap();
    stage_second_regtest_funding(
        &mut disconnected_participant,
        1,
        second_request,
        &[owner_key],
        &owner_key,
    )
    .unwrap();
    let (_, mut disconnected_state) = disconnected_participant.load(trade_id).unwrap().unwrap();
    disconnected_state["watch_cursors"] = caught_up_cursors(&later_first_path, &later_second_path);
    disconnected_participant
        .commit(trade_id, 2, &disconnected_state, &[])
        .unwrap();
    queue_second_regtest_funding(&mut disconnected_participant, 3, second_release_request).unwrap();
    assert!(reconcile_queued_regtest_funding(
        &mut disconnected_participant,
        &agreement,
        &disconnected
    )
    .is_err());
    assert_eq!(
        disconnected_participant.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]
            ["second"],
        true,
    );
    assert!(disconnected_participant
        .has_unacked_action(trade_id, &format!("funding:{second_txid}"))
        .unwrap());
    assert!(disconnected_participant
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|action| action.id != format!("funding:{second_txid}")));
    assert!(
        queue_second_regtest_funding(&mut participant_journal, 4, second_release_request).is_err()
    );

    let signed_second: Transaction = deserialize(
        &hex::decode(
            participant_state["frozen_funding"]["raw_hex"]
                .as_str()
                .unwrap(),
        )
        .unwrap(),
    )
    .unwrap();
    let mut notice_journal = Journal::memory().unwrap();
    let (_, released_state) = journal.load(trade_id).unwrap().unwrap();
    let mut staged_notice_state = released_state.clone();
    staged_notice_state["funding_released"] = false.into();
    notice_journal
        .commit(
            trade_id,
            0,
            &staged_notice_state,
            &[Action {
                id: local_ready.id().into(),
                payload: json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    notice_journal
        .commit(
            trade_id,
            1,
            &released_state,
            &[Action {
                id: format!("funding:{txid}"),
                payload: json!({
                    "type":"BROADCAST_FUNDING",
                    "txid":txid.to_string(),
                    "raw_hex":released_state["frozen_funding"]["raw_hex"],
                }),
            }],
        )
        .unwrap();
    assert_eq!(
        load_peer_second_funding_outpoint(&notice_journal, &agreement).unwrap(),
        None,
    );
    let mut second_notice_body = events[8]["event"].clone();
    second_notice_body
        .as_object_mut()
        .unwrap()
        .remove("event_id");
    second_notice_body
        .as_object_mut()
        .unwrap()
        .remove("signature");
    second_notice_body["author_pubkey"] = participant_ready.author().into();
    second_notice_body["created_at"] = now.to_string().into();
    second_notice_body["expires_at"] = (now + 300).to_string().into();
    second_notice_body["payload"]["leg"] = "second".into();
    second_notice_body["payload"]["txid"] = second_txid.to_string().into();
    second_notice_body["payload"]["vout"] = "0".into();
    second_notice_body["payload"]["amount"] = second.amount.to_string().into();
    second_notice_body["payload"]["script_hash"] =
        bitcoin::hashes::sha256::Hash::hash(second.htlc.script().as_bytes())
            .to_string()
            .into();
    second_notice_body["payload"]["ready_events"] =
        json!([local_ready.value(), participant_ready.value()]);
    let mut participant_identity_key = [0u8; 32];
    participant_identity_key[31] = 2;
    let second_notice = purity_wire::sign(
        second_notice_body.clone(),
        &participant_identity_key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut wrong_amount = second_notice_body.clone();
    wrong_amount["payload"]["amount"] = (second.amount + 1).to_string().into();
    let wrong_amount = purity_wire::sign(
        wrong_amount,
        &participant_identity_key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    assert!(record_peer_second_funding_notice(
        &mut notice_journal,
        &agreement,
        &wrong_amount,
        now + 400,
    )
    .is_err());
    assert_eq!(
        record_peer_second_funding_notice(
            &mut notice_journal,
            &agreement,
            &second_notice,
            now + 400,
        )
        .unwrap(),
        OutPoint::new(second_txid, 0),
    );
    let (notice_revision, notice_state) = notice_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(
        notice_state["peer_second_funding_notice_id"],
        second_notice.id()
    );
    assert_eq!(
        notice_state["peer_second_funding_outpoint"]["txid"],
        second_txid.to_string()
    );
    assert_eq!(
        load_peer_second_funding_outpoint(&notice_journal, &agreement).unwrap(),
        Some(OutPoint::new(second_txid, 0)),
    );
    assert_eq!(
        record_peer_second_funding_notice(
            &mut notice_journal,
            &agreement,
            &second_notice,
            now + 401,
        )
        .unwrap(),
        OutPoint::new(second_txid, 0),
    );
    assert_eq!(
        notice_journal.load(trade_id).unwrap().unwrap().0,
        notice_revision
    );
    let mut deleted_notice = notice_state.clone();
    deleted_notice
        .as_object_mut()
        .unwrap()
        .remove("peer_second_funding_notice");
    assert!(notice_journal
        .commit(trade_id, notice_revision, &deleted_notice, &[])
        .is_err());
    let mut conflicting_notice = second_notice_body.clone();
    conflicting_notice["payload"]["txid"] = "33".repeat(32).into();
    let conflicting_notice = purity_wire::sign(
        conflicting_notice,
        &participant_identity_key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    assert!(record_peer_second_funding_notice(
        &mut notice_journal,
        &agreement,
        &conflicting_notice,
        now + 400,
    )
    .is_err());
    let mut second_block = Block {
        header: opposite.last().unwrap().header,
        txdata: vec![
            coinbase(102, 2, owner_script.clone()),
            signed_second.clone(),
        ],
    };
    second_block.header.prev_blockhash = opposite.last().unwrap().block_hash();
    second_block.header.time += 600;
    second_block.txdata[0].input[0].witness = Witness::from_slice(&[[0u8; 32]]);
    let commitment =
        Block::compute_witness_commitment(&second_block.witness_root().unwrap(), &[0u8; 32]);
    second_block.txdata[0].output.push(TxOut {
        value: Amount::ZERO,
        script_pubkey: ScriptBuf::from_bytes(
            [
                vec![0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed],
                commitment.to_byte_array().to_vec(),
            ]
            .concat(),
        ),
    });
    second_block.header.merkle_root = second_block.compute_merkle_root().unwrap();
    second_block.header.nonce = 0;
    let mut confirmed_second = opposite.clone();
    confirmed_second.push(second_block.clone());
    let (confirmed_second_path, second_tip) = path(&confirmed_second, &second.chain_profile, now);
    let second_observation = TransactionObservation {
        transaction: signed_second,
        location: TransactionLocation::Confirmed {
            block: second_block.block_hash(),
            confirmations: 1,
        },
        tip: second_tip.clone(),
    };
    let second_output = confirmed_htlc(
        &confirmed_second_path,
        &second_observation.transaction,
        102,
        0,
        now,
        30,
    )
    .unwrap();
    let second_redeem = second
        .htlc
        .spend(
            second_output.outpoint(),
            second.amount,
            second.payout_script.clone(),
            500,
            false,
        )
        .unwrap();
    let risk = ChainRisk {
        min_confirmations: 1,
        min_chainwork_delta: 0,
        mtp_advance: 10,
        mtp_lag: 10,
        confirmation_budget: 60,
        observation_budget: 60,
        reorg_margin: 60,
        fee_bump_margin: 60,
        max_age: 30,
        require_mempool: false,
        require_replacement: false,
    };
    let reveal_policy = RevealPolicy {
        first: risk.clone(),
        second: risk,
        latest_reveal: agreement.validated().latest_reveal_utc(),
        max_clock_uncertainty: 2,
    };
    let chain_evidence = |output: &purity_chain_backends::VerifiedRegtestHtlcOutput,
                          path: &RegtestHeaderPath,
                          profile: &str,
                          locktime: u64| ChainEvidence {
        profile: hex::decode(profile).unwrap().try_into().unwrap(),
        tip: hex::decode(&path.tip_observation().tip_hash)
            .unwrap()
            .try_into()
            .unwrap(),
        funding_txid: output.outpoint().txid.to_byte_array(),
        funding_vout: output.outpoint().vout,
        observed_utc: now,
        mtp: path.tip_observation().mtp,
        refund_locktime: locktime,
        confirmations: u32::try_from(output.inclusion().confirmations).unwrap(),
        chainwork_delta: 2,
        unspent: true,
        mempool: true,
        replacement_reliable: true,
        fee_reserve_sufficient: true,
    };
    let first_evidence = chain_evidence(
        &first_output,
        &confirmed_first_path,
        &first.chain_profile,
        purity_wire::uint(&agreement.validated().terms()["first"]["refund_locktime"]).unwrap(),
    );
    let second_evidence = chain_evidence(
        &second_output,
        &confirmed_second_path,
        &second.chain_profile,
        purity_wire::uint(&agreement.validated().terms()["second"]["refund_locktime"]).unwrap(),
    );
    let reveal_evidence =
        evaluate_reveal(&reveal_policy, &first_evidence, &second_evidence, now, now).unwrap();
    let (_, mut exposure_state) = journal.load(trade_id).unwrap().unwrap();
    exposure_state["watch_cursors"] =
        caught_up_cursors(&confirmed_first_path, &confirmed_second_path);
    journal.commit(trade_id, 6, &exposure_state, &[]).unwrap();
    let exposure_request = ExposureRequest {
        agreement: &agreement,
        first_output: &first_output,
        second_output: &second_output,
        current_first: &confirmed_first_path,
        current_second: &confirmed_second_path,
        first_capabilities: full_capabilities(&confirmed_first_path, now),
        second_capabilities: full_capabilities(&confirmed_second_path, now),
        evidence: &reveal_evidence,
        unsigned_redeem: &second_redeem,
        secret: &[7u8; 32],
    };
    let (_, mut matching_notice_state) = notice_journal.load(trade_id).unwrap().unwrap();
    matching_notice_state["watch_cursors"] =
        caught_up_cursors(&confirmed_first_path, &confirmed_second_path);
    notice_journal
        .commit(trade_id, notice_revision, &matching_notice_state, &[])
        .unwrap();
    let mut prepared_key = [0u8; 32];
    prepared_key[31] = 11;
    let prepared_signature = sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            agreement: &agreement,
            ready: &ready,
            first_leg: false,
            refund: false,
            output: &second_output,
            current_path: &confirmed_second_path,
            local_identity: maker,
            now_utc: now,
            unsigned_tx: &second_redeem,
            local_fee_cap: 700,
        },
        &prepared_key,
    )
    .unwrap();
    let preparation_proof = SecondRedeemDispatchRequest {
        agreement: &agreement,
        first_output: &first_output,
        second_output: &second_output,
        current_first: &confirmed_first_path,
        current_second: &confirmed_second_path,
        evidence: &reveal_evidence,
    };
    assert!(
        load_regtest_second_redeem_preparation(&notice_journal, &agreement)
            .unwrap()
            .is_none()
    );
    let before_preparation = notice_journal.load(trade_id).unwrap();
    let mut witness_bearing = second_redeem.clone();
    witness_bearing.input[0].witness = Witness::from_slice(&[vec![7u8; 32]]);
    assert!(persist_regtest_second_redeem_preparation(
        &mut notice_journal,
        notice_revision + 1,
        preparation_proof,
        &witness_bearing,
        &prepared_signature,
    )
    .is_err());
    let wrong_signature = bitcoin::ecdsa::Signature::sighash_all(Secp256k1::new().sign_ecdsa(
        &bitcoin::secp256k1::Message::from_digest([0; 32]),
        &SecretKey::from_slice(&prepared_key).unwrap(),
    ));
    assert!(persist_regtest_second_redeem_preparation(
        &mut notice_journal,
        notice_revision + 1,
        preparation_proof,
        &second_redeem,
        &wrong_signature,
    )
    .is_err());
    assert_eq!(notice_journal.load(trade_id).unwrap(), before_preparation);
    let prepared_revision = persist_regtest_second_redeem_preparation(
        &mut notice_journal,
        notice_revision + 1,
        preparation_proof,
        &second_redeem,
        &prepared_signature,
    )
    .unwrap();
    let prepared_state = notice_journal.load(trade_id).unwrap().unwrap().1;
    assert_ne!(prepared_state["secret_exposure_possible"], true);
    assert!(prepared_state.get("secret_hex").is_none());
    assert!(prepared_state.get("queued_second_redeem").is_none());
    assert!(notice_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|a| a.payload["type"] != "BROADCAST_SECOND_REDEEM"));
    let prepared = load_regtest_second_redeem_preparation(&notice_journal, &agreement)
        .unwrap()
        .unwrap();
    assert_eq!(prepared.unsigned_tx, second_redeem);
    assert_eq!(prepared.signature, prepared_signature);
    assert_eq!(
        persist_regtest_second_redeem_preparation(
            &mut notice_journal,
            prepared_revision,
            preparation_proof,
            &second_redeem,
            &prepared_signature,
        )
        .unwrap(),
        prepared_revision
    );
    let mut removed_preparation = prepared_state.clone();
    removed_preparation
        .as_object_mut()
        .unwrap()
        .remove("second_redeem_preparation");
    assert!(notice_journal
        .commit(trade_id, prepared_revision, &removed_preparation, &[])
        .is_err());
    let mut changed_preparation = prepared_state.clone();
    changed_preparation["second_redeem_preparation"]["signature"] = "00".into();
    assert!(notice_journal
        .commit(trade_id, prepared_revision, &changed_preparation, &[])
        .is_err());
    let mut prepared_recovery = Journal::memory().unwrap();
    prepared_recovery
        .import_recovery(
            &notice_journal.export_recovery(trade_id, &[91; 32]).unwrap(),
            &[91; 32],
        )
        .unwrap();
    assert_eq!(
        load_regtest_second_redeem_preparation(&prepared_recovery, &agreement)
            .unwrap()
            .unwrap()
            .unsigned_tx,
        second_redeem
    );
    let (recovery_revision, _) = prepared_recovery.load(trade_id).unwrap().unwrap();
    assert!(persist_regtest_second_redeem_preparation(
        &mut prepared_recovery,
        recovery_revision,
        preparation_proof,
        &second_redeem,
        &prepared_signature,
    )
    .is_err());
    assert_eq!(
        mark_regtest_secret_exposure(&mut notice_journal, prepared_revision, exposure_request)
            .unwrap(),
        prepared_revision + 1,
    );
    let (confirmed_revision, confirmed_state) = notice_journal.load(trade_id).unwrap().unwrap();
    let mut malformed_peer_confirmation = confirmed_state.clone();
    malformed_peer_confirmation["peer_second_funding_confirmation"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":"00".repeat(32),
        "vout":"0",
        "block_hash":second_block.block_hash().to_string(),
        "tip_hash":confirmed_second_path.tip_observation().tip_hash,
        "tip_height":confirmed_second_path.tip_observation().height.to_string(),
        "confirmations":"1",
    });
    assert!(notice_journal
        .commit(
            trade_id,
            confirmed_revision,
            &malformed_peer_confirmation,
            &[],
        )
        .is_err());
    let mut peer_confirmed = malformed_peer_confirmation;
    peer_confirmed["peer_second_funding_confirmation"]["txid"] = second_txid.to_string().into();
    let peer_confirmed_revision = notice_journal
        .commit(trade_id, confirmed_revision, &peer_confirmed, &[])
        .unwrap();
    assert!(notice_journal
        .commit(trade_id, peer_confirmed_revision, &confirmed_state, &[])
        .is_err());
    let mut rewritten_peer_block = peer_confirmed;
    rewritten_peer_block["peer_second_funding_confirmation"]["block_hash"] = "11".repeat(32).into();
    assert!(notice_journal
        .commit(
            trade_id,
            peer_confirmed_revision,
            &rewritten_peer_block,
            &[]
        )
        .is_err());
    let unavailable = electrum_support::unavailable_electrum("purity", 1);
    assert!(matches!(
        reconcile_peer_second_regtest_funding(&mut notice_journal, &agreement, &unavailable),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(
        notice_journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true,
    );
    let mut wrong_vout_body = second_notice_body;
    wrong_vout_body["payload"]["vout"] = "1".into();
    let wrong_vout_notice = purity_wire::sign(
        wrong_vout_body,
        &participant_identity_key,
        &[0; 32],
        purity_wire::VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut wrong_notice_journal = Journal::memory().unwrap();
    wrong_notice_journal
        .commit(
            trade_id,
            0,
            &staged_notice_state,
            &[Action {
                id: local_ready.id().into(),
                payload: json!({"type":"READY","event":local_ready.value()}),
            }],
        )
        .unwrap();
    wrong_notice_journal
        .commit(
            trade_id,
            1,
            &released_state,
            &[Action {
                id: format!("funding:{txid}"),
                payload: json!({
                    "type":"BROADCAST_FUNDING",
                    "txid":txid.to_string(),
                    "raw_hex":released_state["frozen_funding"]["raw_hex"],
                }),
            }],
        )
        .unwrap();
    record_peer_second_funding_notice(
        &mut wrong_notice_journal,
        &agreement,
        &wrong_vout_notice,
        now + 1,
    )
    .unwrap();
    let (_, mut wrong_notice_state) = wrong_notice_journal.load(trade_id).unwrap().unwrap();
    wrong_notice_state["watch_cursors"] =
        caught_up_cursors(&confirmed_first_path, &confirmed_second_path);
    wrong_notice_journal
        .commit(trade_id, 3, &wrong_notice_state, &[])
        .unwrap();
    assert!(mark_regtest_secret_exposure(&mut wrong_notice_journal, 4, exposure_request).is_err());
    assert_ne!(
        wrong_notice_journal.load(trade_id).unwrap().unwrap().1["secret_exposure_possible"],
        true
    );
    let mut no_replacement = exposure_request.second_capabilities;
    no_replacement.rbf = RbfPolicy::Unknown;
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            second_capabilities: no_replacement,
            ..exposure_request
        }
    )
    .is_err());
    let mut wrong_tip = exposure_request.first_capabilities;
    wrong_tip.tip_height += 1;
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            first_capabilities: wrong_tip,
            ..exposure_request
        }
    )
    .is_err());
    let mut stale_probe = exposure_request.first_capabilities;
    stale_probe.observed_at_utc -= 31;
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            first_capabilities: stale_probe,
            ..exposure_request
        }
    )
    .is_err());
    let mut no_mempool = exposure_request.first_capabilities;
    no_mempool.mempool_query = false;
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            first_capabilities: no_mempool,
            ..exposure_request
        }
    )
    .is_err());
    let mut wrong_outpoint = reveal_evidence.clone();
    wrong_outpoint.second.funding_txid = [0u8; 32];
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            evidence: &wrong_outpoint,
            ..exposure_request
        }
    )
    .is_err());
    let mut weak_policy = reveal_evidence.clone();
    weak_policy.policy.first.confirmation_budget = 1;
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            evidence: &weak_policy,
            ..exposure_request
        }
    )
    .is_err());
    assert!(mark_regtest_secret_exposure(
        &mut journal,
        7,
        ExposureRequest {
            secret: &[8u8; 32],
            ..exposure_request
        }
    )
    .is_err());
    assert_ne!(
        journal.load(trade_id).unwrap().unwrap().1["secret_exposure_possible"],
        true
    );
    let before = journal.load(trade_id).unwrap();
    assert!(matches!(
        mark_regtest_secret_exposure_with_backends(
            &mut journal,
            7,
            exposure_request,
            &electrum_first,
            &electrum_second,
        ),
        Err(StageFundingError::Backend),
    ));
    assert_eq!(journal.load(trade_id).unwrap(), before);
    assert_eq!(
        mark_regtest_secret_exposure(&mut journal, 7, exposure_request).unwrap(),
        8
    );
    assert_eq!(
        journal.load(trade_id).unwrap().unwrap().1["secret_exposure_possible"],
        true
    );
    assert!(mark_regtest_secret_exposure(&mut journal, 8, exposure_request).is_err());
    let mut maker_redeem_key = [0u8; 32];
    maker_redeem_key[31] = 11;
    let second_spend = ObservedSpendRequest {
        agreement: &agreement,
        ready: &ready,
        first_leg: false,
        refund: false,
        output: &second_output,
        current_path: &confirmed_second_path,
        local_identity: maker,
        now_utc: now,
        unsigned_tx: &second_redeem,
        local_fee_cap: 700,
    };
    let second_signature =
        sign_observed_regtest_htlc_spend(second_spend, &maker_redeem_key).unwrap();
    let (exposure_revision, resumed_second_redeem) = resume_regtest_second_redeem(
        &journal,
        &agreement,
        &second_output,
        &second_redeem,
        &second_signature,
    )
    .unwrap();
    assert_eq!(exposure_revision, 8);
    let mut signed_second_redeem = second_redeem.clone();
    signed_second_redeem.input[0].witness = Witness::from_slice(&[
        second_signature.to_vec(),
        vec![7u8; 32],
        vec![1u8],
        second.htlc.script().as_bytes().to_vec(),
    ]);
    second
        .htlc
        .verify_signed_spend(
            &signed_second_redeem,
            second_output.outpoint(),
            second_output.output(),
            false,
        )
        .unwrap();
    assert_eq!(resumed_second_redeem, signed_second_redeem);
    let (_, mut forged_second) = journal.load(trade_id).unwrap().unwrap();
    forged_second["queued_second_redeem"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "second_outpoint":second_output.outpoint().to_string(),
        "txid":signed_second_redeem.compute_txid().to_string(),
        "raw_hex":hex::encode(serialize(&signed_second_redeem)),
    });
    assert!(journal
        .commit(trade_id, exposure_revision, &forged_second, &[])
        .is_err());
    assert_eq!(
        queue_regtest_second_redeem(
            &mut journal,
            exposure_revision,
            &agreement,
            &second_output,
            &second_redeem,
            &second_signature,
        )
        .unwrap(),
        signed_second_redeem.compute_txid()
    );
    let queued_second = journal
        .pending(trade_id)
        .unwrap()
        .into_iter()
        .find(|action| {
            action.id == format!("second-redeem:{}", signed_second_redeem.compute_txid())
        })
        .unwrap();
    assert_eq!(queued_second.payload["type"], "BROADCAST_SECOND_REDEEM");
    assert_eq!(
        queued_second.payload["raw_hex"],
        hex::encode(serialize(&signed_second_redeem))
    );
    assert_ne!(
        journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
    let review_request = SecondRedeemDispatchRequest {
        agreement: &agreement,
        first_output: &first_output,
        second_output: &second_output,
        current_first: &confirmed_first_path,
        current_second: &confirmed_second_path,
        evidence: &reveal_evidence,
    };
    let (_, state_before_review) = journal.load(trade_id).unwrap().unwrap();
    let mut wrong_evidence = reveal_evidence.clone();
    wrong_evidence.first.tip = [99; 32];
    assert!(record_regtest_reveal_dispatch_review(
        &mut journal,
        SecondRedeemDispatchRequest {
            evidence: &wrong_evidence,
            ..review_request
        },
        now
    )
    .is_err());
    assert_eq!(
        journal.load(trade_id).unwrap().unwrap().1,
        state_before_review
    );
    let review = record_regtest_reveal_dispatch_review(&mut journal, review_request, now).unwrap();
    assert_eq!(review["action_id"], queued_second.id);
    assert_eq!(
        review["risk_evidence"],
        serde_json::to_value(&reveal_evidence).unwrap()
    );
    let (review_revision, review_state) = journal.load(trade_id).unwrap().unwrap();
    assert_eq!(review_state["reveal_dispatch_reviews"], json!([review]));
    assert_eq!(
        record_regtest_reveal_dispatch_review(&mut journal, review_request, now).unwrap(),
        review
    );
    assert_eq!(journal.load(trade_id).unwrap().unwrap().0, review_revision);
    for field in ["agreement_id", "action_id", "version", "risk_evidence"] {
        let mut bad = review_state.clone();
        bad["reveal_dispatch_reviews"][0][field] = json!("wrong");
        assert!(journal
            .commit(trade_id, review_revision, &bad, &[])
            .is_err());
    }
    let mut deleted = review_state.clone();
    deleted
        .as_object_mut()
        .unwrap()
        .remove("reveal_dispatch_reviews");
    assert!(journal
        .commit(trade_id, review_revision, &deleted, &[])
        .is_err());
    for path in [
        vec!["agreement_id"],
        vec!["action_id"],
        vec!["version"],
        vec!["evaluated_at_utc"],
        vec!["risk_evidence", "first", "profile"],
        vec!["risk_evidence", "policy", "latest_reveal"],
    ] {
        let mut invalid = review.clone();
        let mut target = &mut invalid;
        for key in &path[..path.len() - 1] {
            target = &mut target[*key];
        }
        target[path[path.len() - 1]] = json!("invalid");
        let mut append = review_state.clone();
        append["reveal_dispatch_reviews"]
            .as_array_mut()
            .unwrap()
            .push(invalid);
        assert!(journal
            .commit(trade_id, review_revision, &append, &[])
            .is_err());
    }
    let backup = journal.export_recovery(trade_id, &[55u8; 32]).unwrap();
    let mut recovered = Journal::memory().unwrap();
    recovered.import_recovery(&backup, &[55u8; 32]).unwrap();
    assert_eq!(
        recovered.load(trade_id).unwrap().unwrap().1["reveal_dispatch_reviews"],
        review_state["reveal_dispatch_reviews"]
    );
    assert!(record_regtest_reveal_dispatch_review(&mut recovered, review_request, now).is_err());
    let (recovery_revision, mut quarantined) = recovered.load(trade_id).unwrap().unwrap();
    quarantined["reveal_dispatch_reviews"]
        .as_array_mut()
        .unwrap()
        .push(review.clone());
    assert!(recovered
        .commit(trade_id, recovery_revision, &quarantined, &[])
        .is_err());
    let mut reveal_dispatch_policy = LocalRevealDispatchPolicy {
        reveal: reveal_evidence.policy.clone(),
        max_first_amount: first.amount,
        max_second_amount: second.amount,
        max_redeem_fee_sat: 1_000,
        first_fee_budget_sat: 1_000,
        second_fee_budget_sat: 1_000,
    };
    let before = journal.load(trade_id).unwrap().unwrap();
    let no_policy = poll_durable_regtest_queued_second_redeems(
        &mut journal,
        &limits,
        [&disconnected, &disconnected],
        None,
    )
    .unwrap();
    assert!(matches!(
        no_policy[0].status,
        RecoverySecondRedeemDispatchStatus::NoLocalPolicy
    ));
    assert_eq!(journal.load(trade_id).unwrap().unwrap(), before);
    let isolated = poll_durable_regtest_queued_second_redeems(
        &mut recovered,
        &limits,
        [&disconnected, &disconnected],
        Some(&reveal_dispatch_policy),
    )
    .unwrap();
    assert!(matches!(
        isolated[0].status,
        RecoverySecondRedeemDispatchStatus::RecoveryOnly
    ));
    reveal_dispatch_policy.max_redeem_fee_sat = 0;
    assert!(poll_durable_regtest_queued_second_redeems(
        &mut journal,
        &limits,
        [&disconnected, &disconnected],
        Some(&reveal_dispatch_policy)
    )
    .is_err());
    assert_eq!(journal.load(trade_id).unwrap().unwrap(), before);
    assert_eq!(
        recovered.load(trade_id).unwrap().unwrap().1["funding_input_locators"],
        journal.load(trade_id).unwrap().unwrap().1["funding_input_locators"]
    );
    assert_eq!(
        load_regtest_funding_input_locators(&recovered, &agreement).unwrap(),
        checked.recovery_locators()
    );
    assert_eq!(
        recovered.load(trade_id).unwrap().unwrap().1["recovery_only"],
        true
    );
    assert!(!recovered
        .has_unacked_action(
            trade_id,
            &format!("second-redeem:{}", signed_second_redeem.compute_txid()),
        )
        .unwrap());
    let recovered_observation = poll_durable_regtest_second_redeems(
        &mut recovered,
        &limits,
        [&disconnected, &disconnected],
    )
    .unwrap();
    assert!(matches!(
        recovered_observation[0].status,
        purity_swap_runtime::RecoverySecondRedeemStatus::Observed(Err(StageFundingError::Backend))
    ));
    assert_eq!(
        recovered.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
    let (queued_revision, mut forged_orphan) = journal.load(trade_id).unwrap().unwrap();
    forged_orphan["second_redeem_orphaned"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":signed_second_redeem.compute_txid().to_string(),
        "block_hash":"11".repeat(32),
    });
    assert!(journal
        .commit(trade_id, queued_revision, &forged_orphan, &[])
        .is_err());
    assert!(
        reconcile_queued_regtest_second_redeem(&mut journal, &agreement, &disconnected).is_err()
    );
    assert_eq!(
        journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
    assert!(journal.pending(trade_id).unwrap().iter().any(|action| {
        action.id == queued_second.id && action.payload == queued_second.payload
    }));
    assert!(
        reconcile_queued_regtest_second_redeem(&mut journal, &agreement, &disconnected).is_err()
    );
    let recovery =
        poll_durable_regtest_second_redeems(&mut journal, &limits, [&disconnected, &disconnected])
            .unwrap();
    assert_eq!(recovery.len(), 1);
    assert!(matches!(
        recovery[0].status,
        purity_swap_runtime::RecoverySecondRedeemStatus::Observed(Err(StageFundingError::Backend))
    ));
    assert!(queue_regtest_second_redeem(
        &mut journal,
        exposure_revision,
        &agreement,
        &second_output,
        &second_redeem,
        &second_signature,
    )
    .is_err());
    let (queued_second_revision, mut tampered_second) = journal.load(trade_id).unwrap().unwrap();
    tampered_second["queued_second_redeem"]["raw_hex"] = "00".into();
    assert!(journal
        .commit(trade_id, queued_second_revision, &tampered_second, &[])
        .is_err());
    let (_, mut invalid_second_confirmation) = journal.load(trade_id).unwrap().unwrap();
    invalid_second_confirmation["second_redeem_confirmation"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":"00".repeat(32),
        "block_hash":"11".repeat(32),
        "tip_hash":"22".repeat(32),
        "tip_height":"102",
        "confirmations":"1",
    });
    assert!(journal
        .commit(
            trade_id,
            queued_second_revision,
            &invalid_second_confirmation,
            &[]
        )
        .is_err());
    invalid_second_confirmation["second_redeem_confirmation"]["txid"] =
        signed_second_redeem.compute_txid().to_string().into();
    let confirmed_second_revision = journal
        .commit(
            trade_id,
            queued_second_revision,
            &invalid_second_confirmation,
            &[],
        )
        .unwrap();
    let (_, mut erased_second_confirmation) = journal.load(trade_id).unwrap().unwrap();
    erased_second_confirmation
        .as_object_mut()
        .unwrap()
        .remove("second_redeem_confirmation");
    assert!(journal
        .commit(
            trade_id,
            confirmed_second_revision,
            &erased_second_confirmation,
            &[]
        )
        .is_err());
    let mut wrong_redeem = second_redeem.clone();
    wrong_redeem.output[0].value = Amount::from_sat(wrong_redeem.output[0].value.to_sat() - 1);
    assert!(resume_regtest_second_redeem(
        &journal,
        &agreement,
        &second_output,
        &wrong_redeem,
        &second_signature,
    )
    .is_err());
    let observed_spend = SpendingObservation::from_transaction(
        second_output.outpoint(),
        TransactionObservation {
            transaction: signed_second_redeem.clone(),
            location: TransactionLocation::Mempool,
            tip: confirmed_second_path.tip_observation().clone(),
        },
    )
    .unwrap();
    assert_eq!(
        observe_regtest_redeem_secret(
            &agreement,
            second_output.outpoint(),
            second_output.output(),
            &observed_spend,
        )
        .unwrap(),
        [7u8; 32]
    );
    for variant in [
        "sequence",
        "outputs",
        "input_index",
        "single",
        "none",
        "anyonecanpay",
    ] {
        let mut external = signed_second_redeem.clone();
        let mut input_index = 0;
        let sighash_type = match variant {
            "single" => bitcoin::sighash::EcdsaSighashType::Single,
            "none" => bitcoin::sighash::EcdsaSighashType::None,
            "anyonecanpay" => bitcoin::sighash::EcdsaSighashType::AllPlusAnyoneCanPay,
            _ => bitcoin::sighash::EcdsaSighashType::All,
        };
        match variant {
            "sequence" => external.input[0].sequence = Sequence(0xfffffffc),
            "outputs" => {
                external.output[0].value =
                    Amount::from_sat(external.output[0].value.to_sat() - 1_000);
                external.output.push(TxOut {
                    value: Amount::from_sat(1_000),
                    script_pubkey: external.output[0].script_pubkey.clone(),
                });
            }
            "input_index" => {
                external.input.insert(
                    0,
                    TxIn {
                        previous_output: OutPoint::new(bitcoin::Txid::from_byte_array([5; 32]), 0),
                        script_sig: ScriptBuf::new(),
                        sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                        witness: Witness::new(),
                    },
                );
                input_index = 1;
            }
            _ => {}
        }
        let digest = bitcoin::sighash::SighashCache::new(&external)
            .p2wsh_signature_hash(
                input_index,
                &second.htlc.script(),
                second_output.output().value,
                sighash_type,
            )
            .unwrap();
        let secp = Secp256k1::new();
        let message = bitcoin::secp256k1::Message::from_digest(digest.to_byte_array());
        let signature =
            secp.sign_ecdsa(&message, &SecretKey::from_slice(&maker_redeem_key).unwrap());
        secp.verify_ecdsa(
            &message,
            &signature,
            &agreement.validated().terms()["second"]["redeem_pubkey"]
                .as_str()
                .unwrap()
                .parse::<PublicKey>()
                .unwrap()
                .inner,
        )
        .unwrap();
        let signature = bitcoin::ecdsa::Signature {
            signature,
            sighash_type,
        };
        external.input[input_index].witness = Witness::from_slice(&[
            signature.to_vec(),
            vec![7u8; 32],
            vec![1],
            second.htlc.script().into_bytes(),
        ]);
        assert!(second
            .htlc
            .verify_signed_spend(
                &external,
                second_output.outpoint(),
                second_output.output(),
                false
            )
            .is_err());
        let observed = SpendingObservation::from_transaction(
            second_output.outpoint(),
            TransactionObservation {
                transaction: external,
                location: TransactionLocation::Mempool,
                tip: confirmed_second_path.tip_observation().clone(),
            },
        )
        .unwrap();
        assert_eq!(
            observe_regtest_redeem_secret(
                &agreement,
                second_output.outpoint(),
                second_output.output(),
                &observed
            )
            .unwrap(),
            [7u8; 32],
            "public preimage must survive noncanonical peer template: {variant}"
        );
        let mut external_journal = Journal::memory().unwrap();
        let fresh_capabilities = |request: SecondFundingRequest<'_>| {
            (
                full_capabilities(request.current_first, request.now_utc),
                full_capabilities(request.current_second, request.now_utc),
            )
        };
        external_journal
            .commit(
                trade_id,
                0,
                &second_initial,
                &[Action {
                    id: participant_ready.id().into(),
                    payload: json!({"type":"READY","event":participant_ready.value()}),
                }],
            )
            .unwrap();
        let (first_capabilities, second_capabilities) = fresh_capabilities(second_request);
        stage_second_regtest_funding(
            &mut external_journal,
            1,
            SecondFundingRequest {
                first_capabilities,
                second_capabilities,
                ..second_request
            },
            &[owner_key],
            &owner_key,
        )
        .unwrap();
        let (_, mut state) = external_journal.load(trade_id).unwrap().unwrap();
        state["watch_cursors"] = caught_up_cursors(&later_first_path, &later_second_path);
        external_journal.commit(trade_id, 2, &state, &[]).unwrap();
        let (first_capabilities, second_capabilities) = fresh_capabilities(second_release_request);
        queue_second_regtest_funding(
            &mut external_journal,
            3,
            SecondFundingRequest {
                first_capabilities,
                second_capabilities,
                ..second_release_request
            },
        )
        .unwrap();
        let revision = external_journal.load(trade_id).unwrap().unwrap().0;
        let (revision, secret) = record_regtest_observed_secret(
            &mut external_journal,
            revision,
            &agreement,
            second_output.outpoint(),
            second_output.output(),
            &observed,
        )
        .unwrap();
        assert_eq!(secret, [7u8; 32]);
        let source_txid = observed.transaction.transaction.compute_txid();
        let (_, mut state) = external_journal.load(trade_id).unwrap().unwrap();
        assert_eq!(
            state["observed_secret"]["spending_txid"],
            source_txid.to_string()
        );
        state["watch_reorg_pending"]["second"] = true.into();
        let revision = external_journal
            .commit(trade_id, revision, &state, &[])
            .unwrap();
        let restored =
            load_regtest_observed_secret(&external_journal, &agreement, second_output.outpoint())
                .unwrap();
        assert_eq!(restored.secret, [7u8; 32]);
        assert_eq!(restored.source_txid, source_txid);
        let txid = queue_observed_regtest_first_redeem(
            &mut external_journal,
            revision,
            second_output.outpoint(),
            spend_request,
            &redeem_key,
        )
        .unwrap();
        let (_, state) = external_journal.load(trade_id).unwrap().unwrap();
        assert_eq!(state["queued_first_redeem"]["txid"], txid.to_string());
        assert_eq!(
            state["queued_first_redeem"]["source_txid"],
            source_txid.to_string()
        );
        assert_eq!(state["watch_reorg_pending"]["second"], true);
        assert_ne!(state["settled"], true);
        let package = external_journal
            .export_recovery(trade_id, &[94; 32])
            .unwrap();
        let mut imported = Journal::memory().unwrap();
        imported.import_recovery(&package, &[94; 32]).unwrap();
        assert_eq!(
            load_regtest_observed_secret(&imported, &agreement, second_output.outpoint())
                .unwrap()
                .secret,
            [7u8; 32]
        );
        assert_eq!(
            imported.load(trade_id).unwrap().unwrap().1["recovery_only"],
            true
        );
        assert!(imported.pending(trade_id).unwrap().is_empty());
    }
    let mut duplicate_input = observed_spend.clone();
    duplicate_input
        .transaction
        .transaction
        .input
        .push(signed_second_redeem.input[0].clone());
    assert!(observe_regtest_redeem_secret(
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &duplicate_input
    )
    .is_err());
    let mut wrong_input = observed_spend.clone();
    wrong_input.transaction.transaction.input[0]
        .previous_output
        .vout += 1;
    assert!(observe_regtest_redeem_secret(
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &wrong_input
    )
    .is_err());
    let mut wrong_profile = observed_spend.clone();
    wrong_profile.transaction.tip.profile = first.chain_profile.clone();
    assert!(observe_regtest_redeem_secret(
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &wrong_profile
    )
    .is_err());
    let mut invalid_spend = observed_spend.clone();
    invalid_spend.transaction.transaction.input[0].witness = Witness::from_slice(&[
        second_signature.to_vec(),
        vec![8u8; 32],
        vec![1u8],
        second.htlc.script().as_bytes().to_vec(),
    ]);
    assert!(observe_regtest_redeem_secret(
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &invalid_spend,
    )
    .is_err());
    let mut wrong_outpoint = observed_spend.clone();
    wrong_outpoint.outpoint.vout += 1;
    assert!(observe_regtest_redeem_secret(
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &wrong_outpoint,
    )
    .is_err());
    let mut wrong_amount = second_output.output().clone();
    wrong_amount.value = Amount::from_sat(second.amount + 1);
    assert!(observe_regtest_redeem_secret(
        &agreement,
        second_output.outpoint(),
        &wrong_amount,
        &observed_spend,
    )
    .is_err());
    let (_, mut cursor_state) = participant_journal.load(trade_id).unwrap().unwrap();
    cursor_state["secret_scan_cursor"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "second_outpoint":format!("{}:1", second_output.outpoint().txid),
        "funding_block_hash":confirmed_second_path.block_hash_at(102).unwrap(),
        "next_height":"103",
        "tip_height":"102",
        "tip_hash":confirmed_second_path.tip_observation().tip_hash,
    });
    assert!(participant_journal
        .commit(trade_id, 4, &cursor_state, &[])
        .is_err());
    cursor_state["secret_scan_cursor"]["second_outpoint"] =
        second_output.outpoint().to_string().into();
    cursor_state["secret_scan_cursor"]["next_height"] = "104".into();
    assert!(participant_journal
        .commit(trade_id, 4, &cursor_state, &[])
        .is_err());
    cursor_state["secret_scan_cursor"]["next_height"] = "103".into();
    cursor_state["funding_cancel_requested"] = true.into();
    cursor_state["funding_cancel_record"] = json!({
        "agreement_id": agreement.validated().agreement_id(),
        "funding_txid": second_output.outpoint().txid.to_string(),
        "requested_at_utc": agreement.validated().second_funding_utc().to_string(),
        "cutoff_utc": agreement.validated().second_funding_utc().to_string(),
    });
    assert_eq!(
        participant_journal
            .commit(trade_id, 4, &cursor_state, &[])
            .unwrap(),
        5
    );
    cursor_state["secret_scan_cursor"]["funding_block_hash"] = confirmed_second_path
        .block_hash_at(0)
        .unwrap()
        .to_string()
        .into();
    assert!(participant_journal
        .commit(trade_id, 5, &cursor_state, &[])
        .is_err());
    assert!(record_regtest_observed_secret(
        &mut participant_journal,
        5,
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &invalid_spend,
    )
    .is_err());
    let (secret_revision, recorded_secret) = record_regtest_observed_secret(
        &mut participant_journal,
        5,
        &agreement,
        second_output.outpoint(),
        second_output.output(),
        &observed_spend,
    )
    .unwrap();
    assert_eq!(secret_revision, 6);
    assert_eq!(recorded_secret, [7u8; 32]);
    let (_, observed_without_refund) = participant_journal.load(trade_id).unwrap().unwrap();
    assert_ne!(
        observed_without_refund["watch_reorg_pending"]["second"],
        true
    );
    let mut mature_second_blocks = confirmed_second.clone();
    for height in 103..=113 {
        let mut block = Block {
            header: mature_second_blocks.last().unwrap().header,
            txdata: vec![coinbase(height, 2, owner_script.clone())],
        };
        block.header.prev_blockhash = mature_second_blocks.last().unwrap().block_hash();
        block.header.time = 1_800_009_000 + (height - 103) as u32 * 600;
        block.header.merkle_root = block.compute_merkle_root().unwrap();
        block.header.nonce = 0;
        mature_second_blocks.push(block);
    }
    let refund_now = 1_800_013_000;
    let (mature_second_path, mature_second_tip) =
        path(&mature_second_blocks, &second.chain_profile, refund_now);
    assert!(second.htlc.refund_available(mature_second_tip.mtp));
    let mature_second_observation = TransactionObservation {
        transaction: second_observation.transaction.clone(),
        location: TransactionLocation::Confirmed {
            block: second_block.block_hash(),
            confirmations: 12,
        },
        tip: mature_second_tip.clone(),
    };
    let mature_second_output = confirmed_htlc(
        &mature_second_path,
        &mature_second_observation.transaction,
        102,
        0,
        refund_now,
        30,
    )
    .unwrap();
    let second_refund_tx = second
        .htlc
        .spend(
            mature_second_output.outpoint(),
            second.amount,
            second.refund_script.clone(),
            500,
            true,
        )
        .unwrap();
    assert!(matches!(
        queue_observed_regtest_refund_with(
            &mut participant_journal,
            secret_revision,
            ObservedSpendRequest {
                agreement: &agreement,
                ready: &ready,
                first_leg: false,
                refund: true,
                output: &mature_second_output,
                current_path: &mature_second_path,
                local_identity: participant,
                now_utc: refund_now,
                unsigned_tx: &second_refund_tx,
                local_fee_cap: 700,
            },
            |_, _, _| panic!("observed secret must block direct refund signing"),
        ),
        Err(StageFundingError::Binding(purity_swap::Error::Risk))
    ));
    assert!(matches!(
        queue_regtest_funding_cancel(
            &mut participant_journal,
            &agreement,
            secret_revision,
            &unavailable,
            owner_script.clone(),
            &[owner_key],
            LocalCancelFeePolicy {
                fee_sat: 3_000,
                max_fee_sat: 5_000,
                min_fee_increment_sat: 1_000,
            },
        ),
        Err(StageFundingError::State)
    ));
    let (_, mut recorded_state) = participant_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(
        recorded_state["observed_secret"]["secret_hex"],
        hex::encode([7u8; 32])
    );
    let recovered =
        load_regtest_observed_secret(&participant_journal, &agreement, second_output.outpoint())
            .unwrap();
    assert_eq!(recovered.secret, [7u8; 32]);
    assert_eq!(recovered.source_txid, signed_second_redeem.compute_txid());
    assert_eq!(recovered.location, "mempool");
    let (_, mut forged_queue) = participant_journal.load(trade_id).unwrap().unwrap();
    forged_queue["queued_first_redeem"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "first_outpoint":first_output.outpoint().to_string(),
        "source_txid":signed_second_redeem.compute_txid().to_string(),
        "txid":signed_redeem.compute_txid().to_string(),
        "raw_hex":hex::encode(serialize(&signed_redeem)),
    });
    assert!(participant_journal
        .commit(trade_id, secret_revision, &forged_queue, &[])
        .is_err());
    recorded_state
        .as_object_mut()
        .unwrap()
        .remove("observed_secret");
    assert!(participant_journal
        .commit(trade_id, secret_revision, &recorded_state, &[])
        .is_err());
    assert!(sign_observed_regtest_htlc_spend(
        ObservedSpendRequest {
            local_identity: participant,
            ..second_spend
        },
        &maker_redeem_key
    )
    .is_err());
    let disconnected_electrum = electrum_support::unavailable_electrum("purity", 1);
    let queued_txid = queue_observed_regtest_first_redeem(
        &mut participant_journal,
        secret_revision,
        second_output.outpoint(),
        spend_request,
        &redeem_key,
    )
    .unwrap();
    let (_, queued_state) = participant_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(
        queued_state["queued_first_redeem"]["txid"],
        queued_txid.to_string()
    );
    assert_eq!(
        queued_state["queued_first_redeem"]["source_txid"],
        signed_second_redeem.compute_txid().to_string()
    );
    assert!(participant_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .any(|action| {
            action.payload["type"] == "BROADCAST_REDEEM"
                && action.payload["txid"] == queued_txid.to_string()
                && action.payload["raw_hex"] == queued_state["queued_first_redeem"]["raw_hex"]
        }));
    assert!(participant_journal
        .import_recovery(&stale_participant_backup, &[93u8; 32])
        .is_err());
    let mut stale_participant = Journal::memory().unwrap();
    stale_participant
        .import_recovery(&stale_participant_backup, &[93u8; 32])
        .unwrap();
    let (_, stale_state) = stale_participant.load(trade_id).unwrap().unwrap();
    assert_eq!(stale_state["recovery_only"], true);
    assert_eq!(stale_state["funding_released"], true);
    assert!(stale_state.get("observed_secret").is_none());
    assert!(stale_state.get("queued_first_redeem").is_none());
    assert!(stale_state["recovery_pending_actions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|action| action["payload"]["type"] == "BROADCAST_FUNDING"));
    assert!(stale_participant.pending(trade_id).unwrap().is_empty());
    let (queued_revision, mut tampered_queue) =
        participant_journal.load(trade_id).unwrap().unwrap();
    tampered_queue
        .as_object_mut()
        .unwrap()
        .remove("queued_first_redeem");
    assert!(participant_journal
        .commit(trade_id, queued_revision, &tampered_queue, &[])
        .is_err());
    let (_, mut tampered_queue) = participant_journal.load(trade_id).unwrap().unwrap();
    tampered_queue["queued_first_redeem"]["source_txid"] =
        first_output.outpoint().txid.to_string().into();
    assert!(participant_journal
        .commit(trade_id, queued_revision, &tampered_queue, &[])
        .is_err());
    assert!(queue_observed_regtest_first_redeem(
        &mut participant_journal,
        secret_revision,
        second_output.outpoint(),
        spend_request,
        &redeem_key,
    )
    .is_err());
    let higher_fee_redeem = first
        .htlc
        .spend(
            first_output.outpoint(),
            first.amount,
            first.payout_script.clone(),
            600,
            false,
        )
        .unwrap();
    let replacement_request = ObservedSpendRequest {
        unsigned_tx: &higher_fee_redeem,
        ..spend_request
    };
    let replacement_policy = LocalRedeemReplacementPolicy {
        max_fee_sat: 650,
        min_fee_increment_sat: 50,
    };
    let before_replacement = participant_journal.load(trade_id).unwrap().unwrap().0;
    let replacement_txid = queue_observed_regtest_first_redeem_replacement(
        &mut participant_journal,
        before_replacement,
        second_output.outpoint(),
        replacement_request,
        replacement_policy,
        &redeem_key,
    )
    .unwrap();
    assert_ne!(replacement_txid, queued_txid);
    let (replacement_revision, replacement_state) =
        participant_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(replacement_revision, before_replacement + 1);
    assert_eq!(
        replacement_state["queued_first_redeem"]["txid"],
        queued_txid.to_string()
    );
    assert_eq!(
        replacement_state["first_redeem_replacements"][0]["txid"],
        replacement_txid.to_string()
    );
    assert_eq!(
        replacement_state["first_redeem_replacements"][0]["previous_txid"],
        queued_txid.to_string()
    );
    assert!(participant_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .any(|action| {
            action.id == format!("redeem:{replacement_txid}")
                && action.payload["raw_hex"]
                    == replacement_state["first_redeem_replacements"][0]["raw_hex"]
        }));
    let mut truncated = replacement_state.clone();
    truncated
        .as_object_mut()
        .unwrap()
        .remove("first_redeem_replacements");
    assert!(participant_journal
        .commit(trade_id, replacement_revision, &truncated, &[])
        .is_err());
    let lower_fee_redeem = first
        .htlc
        .spend(
            first_output.outpoint(),
            first.amount,
            first.payout_script.clone(),
            550,
            false,
        )
        .unwrap();
    assert!(queue_observed_regtest_first_redeem_replacement(
        &mut participant_journal,
        replacement_revision,
        second_output.outpoint(),
        ObservedSpendRequest {
            unsigned_tx: &lower_fee_redeem,
            ..spend_request
        },
        replacement_policy,
        &redeem_key,
    )
    .is_err());
    let (queued_revision, mut invalid_first_confirmation) =
        participant_journal.load(trade_id).unwrap().unwrap();
    invalid_first_confirmation["first_redeem_confirmation"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":first_output.outpoint().txid.to_string(),
        "block_hash":BlockHash::all_zeros().to_string(),
        "tip_hash":BlockHash::all_zeros().to_string(),
        "tip_height":"102",
        "confirmations":"1",
    });
    assert!(participant_journal
        .commit(trade_id, queued_revision, &invalid_first_confirmation, &[])
        .is_err());
    invalid_first_confirmation["first_redeem_confirmation"]["txid"] =
        queued_txid.to_string().into();
    let first_confirmation_revision = participant_journal
        .commit(trade_id, queued_revision, &invalid_first_confirmation, &[])
        .unwrap();
    invalid_first_confirmation
        .as_object_mut()
        .unwrap()
        .remove("first_redeem_confirmation");
    assert!(participant_journal
        .commit(
            trade_id,
            first_confirmation_revision,
            &invalid_first_confirmation,
            &[],
        )
        .is_err());
    let redeem_backup = participant_journal
        .export_recovery(trade_id, &[92u8; 32])
        .unwrap();
    let mut recovered_participant = Journal::memory().unwrap();
    recovered_participant
        .import_recovery(&redeem_backup, &[92u8; 32])
        .unwrap();
    let (recovered_redeem_revision, recovered_redeem_state) =
        recovered_participant.load(trade_id).unwrap().unwrap();
    assert_eq!(
        recovered_redeem_state["queued_first_redeem"]["txid"],
        queued_txid.to_string()
    );
    assert!(recovered_participant.pending(trade_id).unwrap().is_empty());
    assert!(queue_observed_regtest_first_redeem_with(
        &mut recovered_participant,
        recovered_redeem_revision,
        second_output.outpoint(),
        spend_request,
        |_, _, _| panic!("recovery-only must not invoke signer"),
    )
    .is_err());
    let refund_request = ObservedSpendRequest {
        agreement: &agreement,
        ready: &ready,
        first_leg: true,
        refund: true,
        output: &refund_output,
        current_path: &refund_path,
        local_identity: maker,
        now_utc: refund_now,
        unsigned_tx: &refund_tx,
        local_fee_cap: 700,
    };
    let original_revision = journal.load(trade_id).unwrap().unwrap().0;
    let (_, mut forged_refund_state) = journal.load(trade_id).unwrap().unwrap();
    forged_refund_state["refund_attempts"] = json!([{
        "agreement_id":agreement.validated().agreement_id(),
        "leg":"first",
        "outpoint":refund_output.outpoint().to_string(),
        "txid":signed_refund.compute_txid().to_string(),
        "raw_hex":hex::encode(serialize(&signed_refund)),
        "fee_sat":"700",
        "previous_txid":null,
    }]);
    assert!(journal
        .commit(trade_id, original_revision, &forged_refund_state, &[])
        .is_err());
    assert!(matches!(
        queue_observed_regtest_refund_with_backend(
            &mut journal,
            original_revision,
            refund_request,
            &disconnected_electrum,
            &refund_key,
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(queue_observed_regtest_refund(
        &mut journal,
        original_revision,
        ObservedSpendRequest {
            output: &first_output,
            current_path: &confirmed_first_path,
            now_utc: now,
            ..refund_request
        },
        &refund_key,
    )
    .is_err());
    let first_refund =
        queue_observed_regtest_refund(&mut journal, original_revision, refund_request, &refund_key)
            .unwrap();
    let (_, refund_state) = journal.load(trade_id).unwrap().unwrap();
    assert_eq!(refund_state["refund_attempts"].as_array().unwrap().len(), 1);
    assert_eq!(
        refund_state["refund_attempts"][0]["txid"],
        first_refund.to_string()
    );
    assert!(journal.pending(trade_id).unwrap().iter().any(|action| {
        action.id == format!("refund:{first_refund}")
            && action.payload["type"] == "BROADCAST_REFUND"
            && action.payload["raw_hex"] == refund_state["refund_attempts"][0]["raw_hex"]
    }));
    let mut higher_fee = signed_refund.clone();
    higher_fee.input[0].witness = Witness::new();
    let bumped_request = ObservedSpendRequest {
        unsigned_tx: &higher_fee,
        ..refund_request
    };
    let bumped_refund = queue_observed_regtest_refund(
        &mut journal,
        original_revision + 1,
        bumped_request,
        &refund_key,
    )
    .unwrap();
    let (refund_revision, refund_state) = journal.load(trade_id).unwrap().unwrap();
    assert_eq!(refund_state["refund_attempts"].as_array().unwrap().len(), 2);
    assert_eq!(
        refund_state["refund_attempts"][1]["txid"],
        bumped_refund.to_string()
    );
    assert_eq!(
        refund_state["refund_attempts"][1]["previous_txid"],
        first_refund.to_string()
    );
    assert!(run_regtest_refund_recovery_loop(
        &mut journal,
        &agreement,
        &disconnected,
        None,
        Duration::ZERO,
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    let mut malformed_confirmation = refund_state.clone();
    malformed_confirmation["refund_confirmed_blocks"] = json!({
        bumped_refund.to_string(): "not-a-block-hash"
    });
    assert!(journal
        .commit(trade_id, refund_revision, &malformed_confirmation, &[])
        .is_err());
    let mut forged_confirmation = refund_state.clone();
    forged_confirmation["refund_confirmed_blocks"] = json!({
        "11".repeat(32): "22".repeat(32)
    });
    assert!(journal
        .commit(trade_id, refund_revision, &forged_confirmation, &[])
        .is_err());
    let mut recorded_confirmation = refund_state.clone();
    recorded_confirmation["refund_confirmed_blocks"] = json!({
        first_refund.to_string(): "22".repeat(32)
    });
    journal
        .commit(trade_id, refund_revision, &recorded_confirmation, &[])
        .unwrap();
    let (refund_revision, mut refund_state) = journal.load(trade_id).unwrap().unwrap();
    refund_state["refund_confirmed_blocks"] = json!({});
    assert!(journal
        .commit(trade_id, refund_revision, &refund_state, &[])
        .is_err());
    refund_state["refund_confirmed_blocks"] = json!({
        first_refund.to_string(): "33".repeat(32)
    });
    assert!(journal
        .commit(trade_id, refund_revision, &refund_state, &[])
        .is_err());
    refund_state["refund_confirmed_blocks"] = json!({
        first_refund.to_string(): "22".repeat(32)
    });
    let unbound_profile = purity_chain_backends::RegtestRuntimeProfile::parse(
        &serde_json::to_vec(&json!({
            "profile_version":"1","chain":"purity","network":"regtest","runtime_enabled":true,
            "decimals":"8","max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":refund_request.current_path.block_hash_at(1).unwrap(),
                "genesis_hash":genesis_block(Network::Regtest).block_hash()}
        })).unwrap()
    ).unwrap();
    assert_ne!(
        unbound_profile.id(),
        agreement.validated().first().chain_profile
    );
    let unbound = purity_chain_backends::ElectrumBackend::from_runtime_profile(
        "tcp://127.0.0.1:1",
        &unbound_profile,
    )
    .unwrap();
    assert!(matches!(
        reconcile_queued_regtest_refund(&mut journal, &agreement, &unbound),
        Err(StageFundingError::Backend)
    ));
    let (after_fault_revision, mut after_fault_state) = journal.load(trade_id).unwrap().unwrap();
    assert!(after_fault_revision > refund_revision);
    assert_eq!(after_fault_state["watch_reorg_pending"]["first"], true);
    assert!(queue_observed_regtest_refund(
        &mut journal,
        after_fault_revision,
        refund_request,
        &refund_key,
    )
    .is_err());
    after_fault_state["refund_attempts"]
        .as_array_mut()
        .unwrap()
        .pop();
    assert!(journal
        .commit(trade_id, after_fault_revision, &after_fault_state, &[])
        .is_err());
    let recovery_package = journal.export_recovery(trade_id, &[91u8; 32]).unwrap();
    let mut recovered_journal = Journal::memory().unwrap();
    recovered_journal
        .import_recovery(&recovery_package, &[91u8; 32])
        .unwrap();
    let (recovered_revision, recovered_state) = recovered_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(recovered_state["recovery_only"], true);
    assert_eq!(
        recovered_state["refund_attempts"].as_array().unwrap().len(),
        2
    );
    assert!(recovered_journal.pending(trade_id).unwrap().is_empty());
    assert!(run_regtest_refund_recovery_loop(
        &mut recovered_journal,
        &agreement,
        &disconnected,
        None,
        Duration::from_millis(1),
        |_| panic!("recovery-only must not dispatch"),
    )
    .is_err());
    let mut refund_polls = 0;
    assert!(run_regtest_refund_recovery_loop(
        &mut journal,
        &agreement,
        &disconnected,
        None,
        Duration::from_millis(1),
        |result| {
            assert!(matches!(result, Err(StageFundingError::Backend)));
            refund_polls += 1;
            refund_polls == 2
        },
    )
    .is_err());
    assert_eq!(refund_polls, 2);
    assert!(queue_observed_regtest_refund_with(
        &mut recovered_journal,
        recovered_revision,
        bumped_request,
        |_, _, _| panic!("recovery-only must not invoke signer"),
    )
    .is_err());
    assert!(reconcile_queued_regtest_funding(&mut journal, &agreement, &disconnected).is_err());
    assert_eq!(
        journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["first"],
        true
    );
    assert!(run_regtest_funding_reconcile_loop(
        &mut journal,
        &agreement,
        &disconnected,
        Duration::ZERO,
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    assert!(matches!(
        advance_regtest_refund_recovery(&mut journal, &agreement, &disconnected, None, |_, _| {
            panic!("queued refund recovery must not sign again")
        }),
        Err(StageFundingError::Backend)
    ));
    let replacement_policy = LocalRefundReplacementPolicy {
        max_fee_sat: 700,
        min_fee_increment_sat: 100,
    };
    assert!(matches!(
        advance_regtest_refund_recovery_with_reprice(
            &mut journal,
            &agreement,
            &disconnected,
            replacement_policy,
            |_, _| panic!("queued refund recovery must not sign initial candidate"),
            |_, _, _| panic!("backend outage must not request a replacement"),
        ),
        Err(StageFundingError::Backend)
    ));
    assert!(run_regtest_refund_agent_loop_with_reprice(
        &mut journal,
        &agreement,
        &disconnected,
        replacement_policy,
        Duration::ZERO,
        (
            |_, _| panic!("zero interval must not sign initial candidate"),
            |_, _, _| panic!("zero interval must not sign replacement"),
        ),
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    assert!(run_regtest_refund_agent_loop(
        &mut journal,
        &agreement,
        &disconnected,
        None,
        Duration::ZERO,
        |_, _| panic!("zero interval must not prepare"),
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    let mut refund_agent_polls = 0;
    assert!(run_regtest_refund_agent_loop(
        &mut journal,
        &agreement,
        &disconnected,
        None,
        Duration::from_millis(1),
        |_, _| panic!("queued refund recovery must not sign again"),
        |result| {
            assert!(matches!(result, Err(StageFundingError::Backend)));
            refund_agent_polls += 1;
            refund_agent_polls == 2
        },
    )
    .is_err());
    assert_eq!(refund_agent_polls, 2);
    let (revision, mut state) = journal.load(trade_id).unwrap().unwrap();
    state["second_redeem_orphaned"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":signed_second_redeem.compute_txid().to_string(),
        "block_hash":"11".repeat(32),
    });
    let marker_revision = journal.commit(trade_id, revision, &state, &[]).unwrap();
    let mut removed = state.clone();
    removed
        .as_object_mut()
        .unwrap()
        .remove("second_redeem_orphaned");
    assert!(journal
        .commit(trade_id, marker_revision, &removed, &[])
        .is_err());
    state["second_redeem_orphaned"]["block_hash"] = "22".repeat(32).into();
    assert!(journal
        .commit(trade_id, marker_revision, &state, &[])
        .is_err());
    assert!(matches!(
        run_regtest_observed_secret_source_loop(
            &mut participant_journal,
            &agreement,
            second_output.outpoint(),
            &disconnected,
            Duration::ZERO,
            |_| panic!("zero interval must be rejected before polling"),
        ),
        Err(StageFundingError::State)
    ));
    let mut source_errors = 0;
    assert!(matches!(
        run_regtest_observed_secret_source_loop(
            &mut participant_journal,
            &agreement,
            second_output.outpoint(),
            &disconnected,
            Duration::from_millis(1),
            |result| {
                assert!(matches!(result, Err(StageFundingError::Backend)));
                source_errors += 1;
                source_errors == 2
            },
        ),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(source_errors, 2);
    assert_eq!(
        participant_journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
}

#[test]
fn taker_initiator_binds_btc_first_without_maker_role_assumptions() {
    let now = 1_800_000_001;
    let policy = local_policy();
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let sign = |mut body: Value, key_last: u8| {
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        let mut key = [0u8; 32];
        key[31] = key_last;
        purity_wire::sign(
            body,
            &key,
            &[0; 32],
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let mut order_body = events[0]["event"].clone();
    order_body["payload"]["initiator_party"] = "taker".into();
    let order = sign(order_body, 1);
    let mut take_body = events[1]["event"].clone();
    take_body["payload"]["order_id"] = order.id().into();
    take_body["payload"]["secret_hash"] =
        events[2]["event"]["payload"]["settlement"]["secret_hash"].clone();
    let take = sign(take_body, 2);
    let mut accept_body = events[2]["event"].clone();
    let accept_nonce = accept_body["nonce"].as_str().unwrap();
    let mut trade_data = Vec::new();
    trade_data.extend(hex::decode(order.id()).unwrap());
    trade_data.extend(hex::decode(take.id()).unwrap());
    trade_data.extend(hex::decode(accept_nonce).unwrap());
    let trade_id = hex::encode(purity_wire::tagged("Purity/Trade/v1", &trade_data));
    let payload = &mut accept_body["payload"];
    payload["order_id"] = order.id().into();
    payload["take_id"] = take.id().into();
    payload["trade_id"] = trade_id.clone().into();
    let terms = &mut payload["settlement"];
    terms["order_id"] = order.id().into();
    terms["take_id"] = take.id().into();
    terms["trade_id"] = trade_id.into();
    terms["initiator_party"] = "taker".into();
    let old_first = terms["first"].clone();
    terms["first"] = terms["second"].clone();
    terms["second"] = old_first;
    terms["first"]["refund_locktime"] = "1800007200".into();
    terms["second"]["refund_locktime"] = "1800003600".into();
    payload["agreement_id"] = purity_wire::digest("Purity/Settlement/v1", terms)
        .unwrap()
        .into();
    let accept = sign(accept_body, 1);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let mut taker_ready_body = events[7]["event"].clone();
    taker_ready_body["payload"]["trade_id"] = agreement.validated().trade_id().into();
    taker_ready_body["payload"]["agreement_id"] = agreement.validated().agreement_id().into();
    taker_ready_body["payload"]["sender_role"] = "Initiator".into();
    let taker_ready = sign(taker_ready_body, 2);
    let mut maker_ready_body = events[6]["event"].clone();
    maker_ready_body["payload"]["trade_id"] = agreement.validated().trade_id().into();
    maker_ready_body["payload"]["agreement_id"] = agreement.validated().agreement_id().into();
    maker_ready_body["payload"]["sender_role"] = "Participant".into();
    let maker_ready = sign(maker_ready_body, 1);
    let ready = agreement
        .validate_ready_pair(&taker_ready, &maker_ready, now)
        .unwrap();
    let first = agreement.validated().first();
    assert_eq!(first.amount, 100_000);
    let mut owner_key = [0u8; 32];
    owner_key[31] = 10;
    let owner = PublicKey::new(
        SecretKey::from_slice(&owner_key)
            .unwrap()
            .public_key(&Secp256k1::new()),
    );
    let owner_script = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().unwrap());
    let mut btc_blocks = blocks(3, owner_script.clone());
    let pur_blocks = blocks(4, owner_script.clone());
    let (btc_path, btc_tip) = path(&btc_blocks, &first.chain_profile, now);
    let (pur_path, _) = path(
        &pur_blocks,
        &agreement.validated().second().chain_profile,
        now,
    );
    let root = &btc_blocks[1].txdata[0];
    let outpoint = OutPoint::new(root.compute_txid(), 0);
    let proof = isolated_input(
        &btc_path,
        &pur_path,
        &btc_blocks[1].txdata[0],
        1,
        outpoint.vout,
    )
    .unwrap();
    let root_observation = TransactionObservation {
        transaction: root.clone(),
        location: TransactionLocation::Confirmed {
            block: btc_blocks[1].block_hash(),
            confirmations: 101,
        },
        tip: btc_tip.clone(),
    };
    let utxo = UtxoObservation::from_core(
        &root_observation,
        0,
        &serde_json::json!({
            "bestblock":btc_tip.tip_hash,
            "confirmations":101,
            "value":rpc_coin(root_observation.transaction.output[0].value.to_sat()),
            "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
        }),
        btc_tip,
    )
    .unwrap();
    let funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: outpoint,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(first.amount),
                script_pubkey: first.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(root.output[0].value.to_sat() - first.amount - 500),
                script_pubkey: owner_script.clone(),
            },
        ],
    };
    let checked = check_regtest_funding_inputs(
        &funding,
        &[utxo],
        &[proof],
        &FundingInputPolicy {
            intended_path: &btc_path,
            opposite_path: &pur_path,
            min_root_height: 0,
            min_root_depth: 100,
            now_utc: now,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    let request = FirstFundingRequest {
        agreement: &agreement,
        ready: &ready,
        inputs: &checked,
        funding: &funding,
        owned_change: &owner_script,
        local_identity: take.author(),
        now_utc: now,
        current_intended: &btc_path,
        current_opposite: &pur_path,
        required_root_depth: 101,
        local_fee_cap: 700,
        local_policy: &policy,
        first_capabilities: full_capabilities(&btc_path, now),
        second_capabilities: full_capabilities(&pur_path, now),
    };
    let amount_too_low = LocalFundingRiskPolicy {
        max_own_amount: first.amount - 1,
        ..policy
    };
    assert!(bind_first_regtest_funding(FirstFundingRequest {
        local_policy: &amount_too_low,
        ..request
    })
    .is_err());
    let no_root_minimum = LocalFundingRiskPolicy {
        min_root_depth: 0,
        ..policy
    };
    assert!(bind_first_regtest_funding(FirstFundingRequest {
        local_policy: &no_root_minimum,
        ..request
    })
    .is_err());
    assert!(bind_first_regtest_funding(FirstFundingRequest {
        second_capabilities: CoreCapabilities {
            confirmed_script_scan: false,
            ..full_capabilities(&pur_path, now)
        },
        ..request
    })
    .is_err());
    let headroom_too_strict = LocalFundingRiskPolicy {
        min_refund_headroom_seconds: 3_600,
        ..policy
    };
    assert!(bind_first_regtest_funding(FirstFundingRequest {
        local_policy: &headroom_too_strict,
        ..request
    })
    .is_err());
    assert_eq!(
        bind_first_regtest_funding(request).unwrap().funding_txid(),
        funding.compute_txid()
    );
    assert!(bind_first_regtest_funding(FirstFundingRequest {
        required_root_depth: 102,
        ..request
    })
    .is_err());
    assert!(bind_first_regtest_funding(FirstFundingRequest {
        local_identity: order.author(),
        ..request
    })
    .is_err());

    let first_signatures = purity_swap::sign_funding(
        &purity_swap::FundingIntent {
            contract: &first.htlc,
            amount: first.amount,
            prevouts: &[root.output[0].clone()],
            owned_change: owner_script.clone(),
            cpfp_reserve: first.cpfp_reserve,
            fee_cap: first.fee_cap,
        },
        &purity_swap::FundingSignRequest {
            unsigned_tx: funding.clone(),
        },
        &[owner_key],
        &owner_key,
    )
    .unwrap();
    let mut signed_first = funding.clone();
    signed_first.input[0].witness = Witness::from_slice(&[
        first_signatures[0].to_vec(),
        owner.inner.serialize().to_vec(),
    ]);
    let mut block = Block {
        header: btc_blocks.last().unwrap().header,
        txdata: vec![coinbase(102, 3, owner_script.clone()), signed_first.clone()],
    };
    block.header.prev_blockhash = btc_blocks.last().unwrap().block_hash();
    block.header.time += 600;
    block.txdata[0].input[0].witness = Witness::from_slice(&[[0u8; 32]]);
    let commitment = Block::compute_witness_commitment(&block.witness_root().unwrap(), &[0u8; 32]);
    block.txdata[0].output.push(TxOut {
        value: Amount::ZERO,
        script_pubkey: ScriptBuf::from_bytes(
            [
                vec![0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed],
                commitment.to_byte_array().to_vec(),
            ]
            .concat(),
        ),
    });
    block.header.merkle_root = block.compute_merkle_root().unwrap();
    block.header.nonce = 0;
    btc_blocks.push(block.clone());
    let (confirmed_btc_path, confirmed_btc_tip) = path(&btc_blocks, &first.chain_profile, now);
    let confirmed_funding = TransactionObservation {
        transaction: signed_first,
        location: TransactionLocation::Confirmed {
            block: block.block_hash(),
            confirmations: 1,
        },
        tip: confirmed_btc_tip.clone(),
    };
    let first_output = confirmed_htlc(
        &confirmed_btc_path,
        &confirmed_funding.transaction,
        102,
        0,
        now,
        30,
    )
    .unwrap();
    let mut notice_body = events[8]["event"].clone();
    notice_body["author_pubkey"] = take.author().into();
    notice_body["payload"]["trade_id"] = agreement.validated().trade_id().into();
    notice_body["payload"]["agreement_id"] = agreement.validated().agreement_id().into();
    notice_body["payload"]["txid"] = funding.compute_txid().to_string().into();
    notice_body["payload"]["vout"] = "0".into();
    notice_body["payload"]["amount"] = first.amount.to_string().into();
    notice_body["payload"]["script_hash"] =
        bitcoin::hashes::sha256::Hash::hash(first.htlc.script().as_bytes())
            .to_string()
            .into();
    notice_body["payload"]["ready_events"] =
        serde_json::json!([taker_ready.value(), maker_ready.value()]);
    let notice = sign(notice_body, 2);
    let second = agreement.validated().second();
    let pur_root = &pur_blocks[1].txdata[0];
    let pur_outpoint = OutPoint::new(pur_root.compute_txid(), 0);
    let second_funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: pur_outpoint,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(second.amount),
                script_pubkey: second.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(pur_root.output[0].value.to_sat() - second.amount - 500),
                script_pubkey: owner_script.clone(),
            },
        ],
    };
    let pur_proof = isolated_input(
        &pur_path,
        &confirmed_btc_path,
        &pur_blocks[1].txdata[0],
        1,
        pur_outpoint.vout,
    )
    .unwrap();
    let pur_root_observation = TransactionObservation {
        transaction: pur_root.clone(),
        location: TransactionLocation::Confirmed {
            block: pur_blocks[1].block_hash(),
            confirmations: 101,
        },
        tip: pur_path.tip_observation().clone(),
    };
    let pur_utxo = UtxoObservation::from_core(
        &pur_root_observation,
        0,
        &serde_json::json!({
            "bestblock":pur_path.tip_observation().tip_hash,
            "confirmations":101,
            "value":rpc_coin(pur_root_observation.transaction.output[0].value.to_sat()),
            "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
        }),
        pur_path.tip_observation().clone(),
    )
    .unwrap();
    let checked_second = check_regtest_funding_inputs(
        &second_funding,
        &[pur_utxo],
        &[pur_proof],
        &FundingInputPolicy {
            intended_path: &pur_path,
            opposite_path: &confirmed_btc_path,
            min_root_height: 0,
            min_root_depth: 100,
            now_utc: now,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    let second_request = SecondFundingRequest {
        agreement: &agreement,
        ready: &ready,
        first_notice: &notice,
        first_output: &first_output,
        inputs: &checked_second,
        funding: &second_funding,
        owned_change: &owner_script,
        local_identity: order.author(),
        now_utc: now,
        current_first: &confirmed_btc_path,
        current_second: &pur_path,
        required_root_depth: 101,
        min_first_confirmations: 1,
        local_fee_cap: 700,
        local_policy: &policy,
        first_capabilities: full_capabilities(&confirmed_btc_path, now),
        second_capabilities: full_capabilities(&pur_path, now),
    };
    assert_eq!(
        bind_second_regtest_funding(second_request)
            .unwrap()
            .first_outpoint(),
        first_output.outpoint()
    );
    assert!(bind_second_regtest_funding(SecondFundingRequest {
        local_identity: take.author(),
        ..second_request
    })
    .is_err());
    let mut maker_journal = Journal::memory().unwrap();
    maker_journal
        .commit(
            agreement.validated().trade_id(),
            0,
            &serde_json::json!({
                "ready_sent":true,
                "ready_event_id":maker_ready.id(),
                "ready_event":maker_ready.value(),
                "watch_installed":true,
                "watch_plan":watch_plan(&agreement, &confirmed_btc_path, &pur_path),
                "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
                "recovery_only":false
            }),
            &[Action {
                id: maker_ready.id().into(),
                payload: serde_json::json!({"type":"READY","event":maker_ready.value()}),
            }],
        )
        .unwrap();
    let staged = stage_second_regtest_funding(
        &mut maker_journal,
        1,
        second_request,
        &[owner_key],
        &owner_key,
    )
    .unwrap();
    assert_eq!(staged, second_funding.compute_txid());
    let (_, state) = maker_journal
        .load(agreement.validated().trade_id())
        .unwrap()
        .unwrap();
    assert_eq!(state["peer_ready_event_id"], taker_ready.id());
    assert_eq!(state["first_funding_notice_event_id"], notice.id());
    let trade_id = agreement.validated().trade_id();
    let mut released = state.clone();
    released["funding_released"] = true.into();
    maker_journal
        .commit(
            trade_id,
            2,
            &released,
            &[Action {
                id: format!("funding:{staged}"),
                payload: json!({
                    "type":"BROADCAST_FUNDING",
                    "txid":staged.to_string(),
                    "raw_hex":state["frozen_funding"]["raw_hex"],
                }),
            }],
        )
        .unwrap();
    let (risk_revision, mut paused) = maker_journal.load(trade_id).unwrap().unwrap();
    paused["watch_reorg_pending"]["first"] = true.into();
    let risk_revision = maker_journal
        .commit(trade_id, risk_revision, &paused, &[])
        .unwrap();
    assert!(maker_journal
        .with_pending_action(trade_id, &format!("funding:{staged}"), |_| {
            panic!("generic outbox must not send funding during chain risk pause")
        })
        .unwrap()
        .is_none());
    assert!(begin_regtest_funding_cancel_after_cutoff(
        &mut maker_journal,
        &agreement,
        risk_revision,
        agreement.validated().second_funding_utc() - 1,
    )
    .is_err());
    let mut cancelled = maker_journal.load(trade_id).unwrap().unwrap().1;
    cancelled["funding_cancel_requested"] = true.into();
    cancelled["funding_cancel_record"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "funding_txid":staged.to_string(),
        "requested_at_utc":agreement.validated().second_funding_utc().to_string(),
        "cutoff_utc":agreement.validated().second_funding_utc().to_string(),
    });
    let mut revision = maker_journal
        .commit(trade_id, risk_revision, &cancelled, &[])
        .unwrap();
    assert_eq!(revision, 5);
    assert_eq!(
        maker_journal.load(trade_id).unwrap().unwrap().1["funding_cancel_requested"],
        true
    );
    let mut rollback = maker_journal.load(trade_id).unwrap().unwrap().1;
    rollback["funding_cancel_requested"] = false.into();
    rollback
        .as_object_mut()
        .unwrap()
        .remove("funding_cancel_record");
    assert!(maker_journal
        .commit(trade_id, revision, &rollback, &[])
        .is_err());
    assert!(begin_regtest_funding_cancel_after_cutoff(
        &mut maker_journal,
        &agreement,
        revision,
        agreement.validated().second_funding_utc(),
    )
    .is_err());
    assert!(queue_second_regtest_funding(
        &mut maker_journal,
        revision,
        SecondFundingRequest {
            now_utc: agreement.validated().second_funding_utc(),
            ..second_request
        }
    )
    .is_err());
    assert!(maker_journal
        .with_pending_action(trade_id, &format!("funding:{staged}"), |_| {
            panic!("cancelled funding must not be dispatched")
        })
        .unwrap()
        .is_none());
    assert!(maker_journal
        .with_pending_action(trade_id, maker_ready.id(), |_| {
            panic!("cancelled READY must not be dispatched")
        })
        .unwrap()
        .is_none());
    assert_eq!(
        dispatch_pending_ready(&mut maker_journal, trade_id, |_| {
            panic!("cancelled READY transport must not be called")
        })
        .unwrap(),
        ReadyDispatchStatus::NoPending
    );
    assert!(maker_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|action| {
            action.payload["type"] != "BROADCAST_FUNDING" && action.payload["type"] != "READY"
        }));
    let unavailable = electrum_support::unavailable_electrum("purity", 1);
    assert!(matches!(
        advance_regtest_funding_recovery(&mut maker_journal, &agreement, &unavailable),
        Err(StageFundingError::Backend)
    ));
    assert_eq!(
        maker_journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
    let mut recovery_polls = 0;
    assert!(run_regtest_funding_recovery_loop(
        &mut maker_journal,
        &agreement,
        &unavailable,
        Duration::from_millis(1),
        |result| {
            assert!(matches!(result, Err(StageFundingError::Backend)));
            recovery_polls += 1;
            recovery_polls == 2
        },
    )
    .is_err());
    assert_eq!(recovery_polls, 2);
    assert!(matches!(
        reconcile_queued_regtest_funding(&mut maker_journal, &agreement, &unavailable),
        Err(StageFundingError::Backend)
    ));
    let (after_cancel_dispatch, state) = maker_journal.load(trade_id).unwrap().unwrap();
    assert_eq!(state["watch_reorg_pending"]["second"], true);
    assert_eq!(state["funding_cancel_requested"], true);
    assert!(maker_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .all(|action| action.id != format!("funding:{staged}")));
    revision = after_cancel_dispatch;
    assert!(queue_regtest_funding_cancel(
        &mut maker_journal,
        &agreement,
        revision,
        &unavailable,
        owner_script.clone(),
        &[owner_key],
        LocalCancelFeePolicy {
            fee_sat: 3_000,
            max_fee_sat: 5_000,
            min_fee_increment_sat: 1_000,
        },
    )
    .is_err());
    let (_, mut forged) = maker_journal.load(trade_id).unwrap().unwrap();
    let frozen: Transaction =
        deserialize(&hex::decode(forged["frozen_funding"]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let mut cancel = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: frozen.input[0].previous_output,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(pur_root.output[0].value.to_sat() - 3_000),
            script_pubkey: owner_script.clone(),
        }],
    };
    let signature = sign_funding_cancel(
        &CancelIntent {
            funding: &frozen,
            prevouts: &pur_root.output[..1],
            return_script: owner_script.clone(),
            min_fee_increment: 1_000,
            fee_cap: 5_000,
        },
        &CancelSignRequest {
            unsigned_tx: cancel.clone(),
        },
        &[owner_key],
    )
    .unwrap();
    cancel.input[0].witness = Witness::from_slice(&[
        signature[0].to_vec(),
        PublicKey::new(
            SecretKey::from_slice(&owner_key)
                .unwrap()
                .public_key(&Secp256k1::new()),
        )
        .inner
        .serialize()
        .to_vec(),
    ]);
    let cancel_txid = cancel.compute_txid();
    let raw = hex::encode(serialize(&cancel));
    forged["funding_cancel"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "original_txid":staged.to_string(),
        "txid":cancel_txid.to_string(),
        "raw_hex":raw,
        "fee_sat":"3000",
        "max_fee_sat":"5000",
        "min_fee_increment_sat":"1000",
    });
    assert!(maker_journal
        .commit(trade_id, revision, &forged, &[])
        .is_err());
    let mut tampered = forged.clone();
    tampered["funding_cancel"]["raw_hex"] = hex::encode(serialize(&frozen)).into();
    assert!(maker_journal
        .commit(
            trade_id,
            revision,
            &tampered,
            &[Action {
                id: format!("cancel:{cancel_txid}"),
                payload: json!({"type":"BROADCAST_CANCEL","txid":cancel_txid.to_string(),"raw_hex":raw}),
            }],
        )
        .is_err());
    maker_journal
        .commit(
            trade_id,
            revision,
            &forged,
            &[Action {
                id: format!("cancel:{cancel_txid}"),
                payload: json!({"type":"BROADCAST_CANCEL","txid":cancel_txid.to_string(),"raw_hex":raw}),
            }],
        )
        .unwrap();
    let backup = maker_journal
        .export_recovery(trade_id, &[94u8; 32])
        .unwrap();
    let mut recovery_only = Journal::memory().unwrap();
    recovery_only.import_recovery(&backup, &[94u8; 32]).unwrap();
    assert!(recovery_only.pending(trade_id).unwrap().is_empty());
    assert!(matches!(
        advance_regtest_funding_recovery(&mut recovery_only, &agreement, &unavailable),
        Err(StageFundingError::Backend)
    ));
    assert!(recovery_only.pending(trade_id).unwrap().is_empty());
    let (cancel_revision, cancel_state) = maker_journal.load(trade_id).unwrap().unwrap();
    let mut malformed_confirmation = cancel_state.clone();
    malformed_confirmation["funding_cancel_original_confirmed"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "original_txid":"00".repeat(32),
        "block_hash":"11".repeat(32),
        "tip_hash":"22".repeat(32),
        "tip_height":"102",
        "confirmations":"1",
    });
    assert!(maker_journal
        .commit(trade_id, cancel_revision, &malformed_confirmation, &[])
        .is_err());
    let mut confirmed = cancel_state.clone();
    confirmed["funding_cancel_original_confirmed"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "original_txid":staged.to_string(),
        "block_hash":"11".repeat(32),
        "tip_hash":"22".repeat(32),
        "tip_height":"102",
        "confirmations":"1",
    });
    let confirmed_revision = maker_journal
        .commit(trade_id, cancel_revision, &confirmed, &[])
        .unwrap();
    assert!(maker_journal
        .commit(trade_id, confirmed_revision, &cancel_state, &[])
        .is_err());
    let mut rewritten = confirmed.clone();
    rewritten["funding_cancel_original_confirmed"]["block_hash"] = "33".repeat(32).into();
    assert!(maker_journal
        .commit(trade_id, confirmed_revision, &rewritten, &[])
        .is_err());
    let mut invalid_funding_confirmation = confirmed.clone();
    invalid_funding_confirmation["funding_confirmation"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":"00".repeat(32),
        "block_hash":"11".repeat(32),
        "tip_hash":"22".repeat(32),
        "tip_height":"102",
        "confirmations":"1",
    });
    assert!(maker_journal
        .commit(
            trade_id,
            confirmed_revision,
            &invalid_funding_confirmation,
            &[]
        )
        .is_err());
    let mut funding_confirmed = confirmed.clone();
    funding_confirmed["funding_confirmation"] = json!({
        "agreement_id":agreement.validated().agreement_id(),
        "txid":staged.to_string(),
        "block_hash":"11".repeat(32),
        "tip_hash":"22".repeat(32),
        "tip_height":"102",
        "confirmations":"1",
    });
    let funding_confirmed_revision = maker_journal
        .commit(trade_id, confirmed_revision, &funding_confirmed, &[])
        .unwrap();
    assert!(matches!(
        advance_regtest_funding_recovery(&mut maker_journal, &agreement, &unavailable),
        Err(StageFundingError::Backend)
    ));
    assert!(run_regtest_funding_recovery_loop(
        &mut maker_journal,
        &agreement,
        &unavailable,
        Duration::ZERO,
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    assert!(maker_journal
        .commit(trade_id, funding_confirmed_revision, &confirmed, &[])
        .is_err());
    assert!(run_regtest_funding_cancel_loop(
        &mut maker_journal,
        &agreement,
        &unavailable,
        Duration::ZERO,
        |_| panic!("zero interval must not poll"),
    )
    .is_err());
    let mut attempts = 0;
    assert!(run_regtest_funding_cancel_loop(
        &mut maker_journal,
        &agreement,
        &unavailable,
        Duration::from_millis(1),
        |result| {
            attempts += 1;
            assert!(result.is_err());
            attempts == 2
        },
    )
    .is_err());
    assert_eq!(attempts, 2);
    assert!(maker_journal
        .pending(trade_id)
        .unwrap()
        .iter()
        .any(|action| action.id == format!("cancel:{cancel_txid}")));
    assert!(
        reconcile_queued_regtest_funding(&mut maker_journal, &agreement, &unavailable).is_err()
    );
    assert_eq!(
        maker_journal.load(trade_id).unwrap().unwrap().1["watch_reorg_pending"]["second"],
        true
    );
    let (revision, mut protected) = maker_journal.load(trade_id).unwrap().unwrap();
    protected["funding_cancel_confirmed_blocks"] = json!({});
    protected["funding_cancel_confirmed_blocks"][cancel_txid.to_string()] = "44".repeat(32).into();
    maker_journal
        .commit(trade_id, revision, &protected, &[])
        .unwrap();
}

#[test]
fn multi_input_funding_signing_is_atomic_across_callback_failure_and_final_guard() {
    let now = 1_800_000_001;
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |i: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[i]["event"])
                .unwrap()
                .as_bytes(),
            purity_wire::VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let take = verify(1);
    let accept = verify(2);
    let context = &order.value()["payload"]["context"];
    let limits = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let agreement = validate_signed_agreement(&order, &take, &accept, &limits).unwrap();
    let local_ready = verify(6);
    let ready = agreement
        .validate_ready_pair(&local_ready, &verify(7), now)
        .unwrap();
    let first = agreement.validated().first();
    let second = agreement.validated().second();
    let mut owner_key = [0; 32];
    owner_key[31] = 10;
    let owner = PublicKey::new(
        SecretKey::from_slice(&owner_key)
            .unwrap()
            .public_key(&Secp256k1::new()),
    );
    let owner_script = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().unwrap());
    let intended = blocks(1, owner_script.clone());
    let opposite = blocks(2, owner_script.clone());
    let (intended_path, tip) = path(&intended, &first.chain_profile, now);
    let (opposite_path, _) = path(&opposite, &second.chain_profile, now);
    let mut proofs = Vec::new();
    let mut observations = Vec::new();
    let mut inputs = Vec::new();
    for height in [1, 2] {
        let root = &intended[height].txdata[0];
        let outpoint = OutPoint::new(root.compute_txid(), 0);
        proofs.push(
            isolated_input(
                &intended_path,
                &opposite_path,
                &intended[height].txdata[0],
                height as u64,
                outpoint.vout,
            )
            .unwrap(),
        );
        let confirmed = TransactionObservation {
            transaction: root.clone(),
            location: TransactionLocation::Confirmed {
                block: intended[height].block_hash(),
                confirmations: 102 - height as u64,
            },
            tip: tip.clone(),
        };
        observations.push(
            UtxoObservation::from_core(
                &confirmed,
                0,
                &json!({
                    "bestblock":tip.tip_hash,
                    "confirmations":102 - height as u64,
                    "value":rpc_coin(root.output[0].value.to_sat()),
                    "scriptPubKey":{"hex":hex::encode(owner_script.as_bytes())}
                }),
                tip.clone(),
            )
            .unwrap(),
        );
        inputs.push(TxIn {
            previous_output: outpoint,
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        });
    }
    let total = observations.iter().map(|o| o.amount_sat).sum::<u64>();
    let funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: inputs,
        output: vec![
            TxOut {
                value: Amount::from_sat(first.amount),
                script_pubkey: first.htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(total - first.amount - 500),
                script_pubkey: owner_script.clone(),
            },
        ],
    };
    let checked = check_regtest_funding_inputs(
        &funding,
        &observations,
        &proofs,
        &FundingInputPolicy {
            intended_path: &intended_path,
            opposite_path: &opposite_path,
            min_root_height: 0,
            min_root_depth: 100,
            now_utc: now,
            max_age_seconds: 30,
        },
    )
    .unwrap();
    let policy = LocalFundingRiskPolicy {
        min_root_depth: 100,
        ..local_policy()
    };
    let request = FirstFundingRequest {
        agreement: &agreement,
        ready: &ready,
        inputs: &checked,
        funding: &funding,
        owned_change: &owner_script,
        local_identity: order.author(),
        now_utc: now,
        current_intended: &intended_path,
        current_opposite: &opposite_path,
        required_root_depth: 100,
        local_fee_cap: 700,
        local_policy: &policy,
        first_capabilities: full_capabilities(&intended_path, now),
        second_capabilities: full_capabilities(&opposite_path, now),
    };
    let trade = agreement.validated().trade_id();
    let initial = json!({
        "ready_sent":true,
        "ready_event_id":local_ready.id(),
        "ready_event":local_ready.value(),
        "watch_installed":true,
        "watch_plan":watch_plan(&agreement, &intended_path, &opposite_path),
        "signed_agreement_transcript":signed_transcript(&order, &take, &accept, now),
        "recovery_only":false
    });
    for (case, fail_at) in [
        ("wrong_second_key", None),
        ("second_witness", None),
        ("refusal", Some(0)),
        ("refusal", Some(1)),
        ("wrong_signature", Some(1)),
        ("wrong_sighash", Some(1)),
        ("high_s", Some(1)),
        ("panic", Some(1)),
        ("final_guard", None),
        ("success", None),
    ] {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("journal.sqlite");
        let mut journal = Journal::open(&file, &[9; 32]).unwrap();
        journal
            .commit(
                trade,
                0,
                &initial,
                &[Action {
                    id: local_ready.id().into(),
                    payload: json!({"type":"READY","event":local_ready.value()}),
                }],
            )
            .unwrap();
        let before = journal.load(trade).unwrap();
        let pending = serde_json::to_value(journal.pending(trade).unwrap()).unwrap();
        let mut calls = Vec::new();
        let mut guards = 0;
        let mut public_keys = [owner, owner];
        if case == "wrong_second_key" {
            let mut other = owner_key;
            other[31] = 11;
            public_keys[1] = PublicKey::new(
                SecretKey::from_slice(&other)
                    .unwrap()
                    .public_key(&Secp256k1::new()),
            );
        }
        let mut supplied = funding.clone();
        if case == "second_witness" {
            supplied.input[1].witness = Witness::from_slice(&[vec![7; 32]]);
        }
        let rejected_before_signer = matches!(case, "wrong_second_key" | "second_witness");
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            stage_first_regtest_funding_with_signer(
                &mut journal,
                1,
                FirstFundingRequest {
                    funding: &supplied,
                    ..request
                },
                &public_keys,
                owner,
                |intent, unsigned, index| {
                    calls.push(index);
                    assert_eq!(unsigned.unsigned_tx, funding);
                    assert!(unsigned
                        .unsigned_tx
                        .input
                        .iter()
                        .all(|i| i.witness.is_empty()));
                    let mut signatures = purity_swap::sign_funding(
                        intent,
                        unsigned,
                        &[owner_key, owner_key],
                        &owner_key,
                    )?;
                    if Some(index) == fail_at {
                        match case {
                            "refusal" => return Err(purity_swap::Error::Contract),
                            "panic" => panic!("fixture signer stopped on second input"),
                            "wrong_signature" => signatures.swap(0, 1),
                            "high_s" => {
                                let mut compact = signatures[index].signature.serialize_compact();
                                let mut borrow = 0i16;
                                for offset in (0..32).rev() {
                                    let difference = i16::from(
                                        bitcoin::secp256k1::constants::CURVE_ORDER[offset],
                                    ) - i16::from(compact[32 + offset])
                                        - borrow;
                                    compact[32 + offset] = difference.rem_euclid(256) as u8;
                                    borrow = i16::from(difference < 0);
                                }
                                assert_eq!(borrow, 0);
                                signatures[index].signature =
                                    bitcoin::secp256k1::ecdsa::Signature::from_compact(&compact)
                                        .unwrap();
                            }
                            "wrong_sighash" => {
                                signatures[index].sighash_type =
                                    bitcoin::sighash::EcdsaSighashType::None
                            }
                            _ => unreachable!(),
                        }
                    }
                    Ok(signatures[index])
                },
                |signed| {
                    guards += 1;
                    assert_eq!(signed.compute_txid(), funding.compute_txid());
                    for (index, input) in signed.input.iter().enumerate() {
                        let items = input.witness.iter().collect::<Vec<_>>();
                        assert_eq!(items.len(), 2);
                        assert_eq!(items[1], owner.to_bytes());
                        let signature = bitcoin::ecdsa::Signature::from_slice(items[0]).unwrap();
                        assert_eq!(
                            signature.sighash_type,
                            bitcoin::sighash::EcdsaSighashType::All
                        );
                        let hash = bitcoin::sighash::SighashCache::new(signed)
                            .p2wpkh_signature_hash(
                                index,
                                &checked.prevouts()[index].script_pubkey,
                                checked.prevouts()[index].value,
                                bitcoin::sighash::EcdsaSighashType::All,
                            )
                            .unwrap();
                        Secp256k1::verification_only()
                            .verify_ecdsa(
                                &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
                                &signature.signature,
                                &owner.inner,
                            )
                            .unwrap();
                    }
                    if case == "final_guard" {
                        Err(StageFundingError::Backend)
                    } else {
                        Ok(now + 1)
                    }
                },
            )
        }));
        assert_eq!(
            calls,
            if rejected_before_signer {
                vec![]
            } else if fail_at == Some(0) {
                vec![0]
            } else {
                vec![0, 1]
            },
            "{case}"
        );
        assert_eq!(
            guards,
            usize::from(fail_at.is_none() && !rejected_before_signer),
            "{case}"
        );
        if case == "panic" {
            assert!(result.is_err());
        } else if case == "success" {
            assert_eq!(result.unwrap().unwrap(), funding.compute_txid());
        } else if case == "final_guard" {
            assert!(matches!(result.unwrap(), Err(StageFundingError::Backend)));
        } else {
            assert!(matches!(
                result.unwrap(),
                Err(StageFundingError::Binding(purity_swap::Error::Contract))
            ));
        }
        drop(journal);
        let reopened = Journal::open(&file, &[9; 32]).unwrap();
        assert_eq!(
            serde_json::to_value(reopened.pending(trade).unwrap()).unwrap(),
            pending,
            "{case}"
        );
        if case == "success" {
            let (revision, state) = reopened.load(trade).unwrap().unwrap();
            assert_eq!(revision, 2);
            assert_eq!(state["funding_released"], false);
            assert_eq!(
                state["frozen_funding"]["txid"],
                funding.compute_txid().to_string()
            );
            let signed: Transaction = deserialize(
                &hex::decode(state["frozen_funding"]["raw_hex"].as_str().unwrap()).unwrap(),
            )
            .unwrap();
            assert!(signed.input.iter().all(|i| !i.witness.is_empty()));
            assert_eq!(
                state["funding_input_locators"]["inputs"]
                    .as_array()
                    .unwrap()
                    .len(),
                2
            );
        } else {
            assert_eq!(reopened.load(trade).unwrap(), before, "{case}");
        }
    }
}
