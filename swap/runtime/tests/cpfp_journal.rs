use bitcoin::{
    absolute,
    consensus::{deserialize, serialize},
    hashes::{sha256, Hash},
    secp256k1::{Secp256k1, SecretKey},
    transaction, Amount, OutPoint, PublicKey, ScriptBuf, Sequence, Transaction, TxIn, TxOut,
    Witness,
};
#[path = "support/electrum.rs"]
mod electrum_support;
use purity_swap::{sign_funding, FundingIntent, FundingSignRequest, Htlc};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits};
use purity_swap_runtime::{
    queue_regtest_funding_cpfp, reconcile_queued_regtest_funding_cpfp,
    run_regtest_funding_cpfp_loop, Action, Journal, LocalCpfpDispatchPolicy, LocalCpfpFeePolicy,
    StageFundingError,
};
use serde_json::{json, Value};
use std::time::Duration;

fn released_funding() -> (Journal, String, [u8; 32], Transaction) {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let ready = &events[6]["event"];
    let trade_id = ready["payload"]["trade_id"].as_str().unwrap().to_owned();
    let mut key = [0u8; 32];
    key[31] = 10;
    let secp = Secp256k1::new();
    let owner = PublicKey::new(SecretKey::from_slice(&key).unwrap().public_key(&secp));
    let owner_script = ScriptBuf::new_p2wpkh(&owner.wpubkey_hash().unwrap());
    let mut redeem_key = [0u8; 32];
    redeem_key[31] = 11;
    let mut refund_key = [0u8; 32];
    refund_key[31] = 12;
    let htlc = Htlc::new(
        sha256::Hash::hash(&[7u8; 32]).to_byte_array(),
        PublicKey::new(
            SecretKey::from_slice(&redeem_key)
                .unwrap()
                .public_key(&secp),
        ),
        PublicKey::new(
            SecretKey::from_slice(&refund_key)
                .unwrap()
                .public_key(&secp),
        ),
        1_800_000_000,
    )
    .unwrap();
    let previous_output = TxOut {
        value: Amount::from_sat(300_000),
        script_pubkey: owner_script.clone(),
    };
    let mut funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(bitcoin::Txid::from_byte_array([3; 32]), 0),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(100_000),
                script_pubkey: htlc.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(199_000),
                script_pubkey: owner_script,
            },
        ],
    };
    let signatures = sign_funding(
        &FundingIntent {
            contract: &htlc,
            amount: 100_000,
            prevouts: std::slice::from_ref(&previous_output),
            owned_change: funding.output[1].script_pubkey.clone(),
            cpfp_reserve: 10_000,
            fee_cap: 2_000,
        },
        &FundingSignRequest {
            unsigned_tx: funding.clone(),
        },
        &[key],
        &key,
    )
    .unwrap();
    funding.input[0].witness = Witness::from_slice(&[signatures[0].to_vec(), owner.to_bytes()]);
    let starts = ready["payload"]["observation_start"].as_array().unwrap();
    let watch_plan = json!({
        "agreement_id":ready["payload"]["agreement_id"],
        "first":{
            "chain_profile":starts[0]["chain_profile"],
            "script_pubkey":hex::encode(htlc.script_pubkey().as_bytes()),
            "from_height":"0",
            "from_block_hash":"22".repeat(32),
        },
        "second":{
            "chain_profile":starts[1]["chain_profile"],
            "script_pubkey":format!("0020{}", "33".repeat(32)),
            "from_height":"0",
            "from_block_hash":"44".repeat(32),
        },
    });
    let mut journal = Journal::memory().unwrap();
    let transcript = json!({
        "version":"1",
        "verified_at_utc":"1800000001",
        "future_tolerance_seconds":"0",
        "order":events[0]["event"],
        "take":events[1]["event"],
        "accept":events[2]["event"],
    });
    journal
        .commit(
            &trade_id,
            0,
            &json!({"ready_sent":true,"ready_event_id":ready["event_id"],"ready_event":ready,"watch_installed":true,"watch_plan":watch_plan,"signed_agreement_transcript":transcript}),
            &[Action {
                id: ready["event_id"].as_str().unwrap().to_owned(),
                payload: json!({"type":"READY","event":ready}),
            }],
        )
        .unwrap();
    let (_, mut state) = journal.load(&trade_id).unwrap().unwrap();
    state["frozen_funding"] = json!({
        "txid":funding.compute_txid().to_string(),
        "raw_hex":hex::encode(serialize(&funding)),
        "prevouts":[{
            "txid":funding.input[0].previous_output.txid.to_string(),
            "vout":"0",
            "amount_sat":"300000",
            "script_pubkey":hex::encode(previous_output.script_pubkey.as_bytes()),
        }],
    });
    state["staged_at_utc"] = "1800000000".into();
    state["funding_released"] = false.into();
    journal.commit(&trade_id, 1, &state, &[]).unwrap();
    assert!(queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        2,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 3_000,
            max_fee_sat: 5_000,
            min_net_amount: 190_000,
            min_fee_increment_sat: 500,
        },
    )
    .is_err());
    state["funding_released"] = true.into();
    journal
        .commit(
            &trade_id,
            2,
            &state,
            &[Action {
                id: format!("funding:{}", funding.compute_txid()),
                payload: json!({"type":"BROADCAST_FUNDING","txid":funding.compute_txid().to_string(),"raw_hex":hex::encode(serialize(&funding))}),
            }],
        )
        .unwrap();
    (journal, trade_id, key, funding)
}

#[test]
fn cpfp_queue_is_owned_fee_bounded_and_append_only() {
    let (mut journal, trade_id, key, funding) = released_funding();
    let policy = LocalCpfpFeePolicy {
        fee_sat: 3_000,
        max_fee_sat: 5_000,
        min_net_amount: 190_000,
        min_fee_increment_sat: 500,
    };
    let mut wrong_key = key;
    wrong_key[31] = 13;
    assert!(queue_regtest_funding_cpfp(&mut journal, &trade_id, 3, &wrong_key, policy).is_err());
    assert!(queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        3,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 6_000,
            ..policy
        }
    )
    .is_err());
    let txid = queue_regtest_funding_cpfp(&mut journal, &trade_id, 3, &key, policy).unwrap();
    let (revision, state) = journal.load(&trade_id).unwrap().unwrap();
    let attempts = state["funding_cpfp_attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 1);
    let child: Transaction =
        deserialize(&hex::decode(attempts[0]["raw_hex"].as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(child.compute_txid(), txid);
    assert_eq!(
        child.input[0].previous_output,
        OutPoint::new(funding.compute_txid(), 1)
    );
    assert_eq!(
        child.output[0].script_pubkey,
        funding.output[1].script_pubkey
    );
    assert_eq!(child.output[0].value.to_sat(), 196_000);
    assert!(journal
        .pending(&trade_id)
        .unwrap()
        .iter()
        .any(|action| action.id == format!("cpfp:{txid}")
            && action.payload["raw_hex"] == attempts[0]["raw_hex"]));
    let mut removed = state.clone();
    removed["funding_cpfp_attempts"] = json!([]);
    assert!(journal.commit(&trade_id, revision, &removed, &[]).is_err());
    let mut tampered = state.clone();
    tampered["funding_cpfp_attempts"][0]["raw_hex"] = state["frozen_funding"]["raw_hex"].clone();
    assert!(journal.commit(&trade_id, revision, &tampered, &[]).is_err());
    assert!(queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        revision,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 3_200,
            ..policy
        }
    )
    .is_err());
    let replacement = queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        revision,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 3_500,
            ..policy
        },
    )
    .unwrap();
    assert_ne!(replacement, txid);
    let (_, state) = journal.load(&trade_id).unwrap().unwrap();
    assert_eq!(state["funding_cpfp_attempts"].as_array().unwrap().len(), 2);
    assert_eq!(
        state["funding_cpfp_attempts"][1]["previous_txid"],
        txid.to_string()
    );
}

#[test]
fn cpfp_confirmation_hint_is_exact_and_never_rolled_back() {
    let (mut journal, trade_id, key, _) = released_funding();
    let txid = queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        3,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 3_000,
            max_fee_sat: 5_000,
            min_net_amount: 190_000,
            min_fee_increment_sat: 500,
        },
    )
    .unwrap();
    let (revision, state) = journal.load(&trade_id).unwrap().unwrap();
    let mut wrong_txid = state.clone();
    wrong_txid["funding_cpfp_confirmed_blocks"] = json!({"11".repeat(32): "22".repeat(32)});
    assert!(journal
        .commit(&trade_id, revision, &wrong_txid, &[])
        .is_err());
    let mut wrong_hash = state.clone();
    wrong_hash["funding_cpfp_confirmed_blocks"] = json!({txid.to_string(): "invalid"});
    assert!(journal
        .commit(&trade_id, revision, &wrong_hash, &[])
        .is_err());
    let mut confirmed = state;
    confirmed["funding_cpfp_confirmed_blocks"] = json!({txid.to_string(): "22".repeat(32)});
    let confirmed_revision = journal
        .commit(&trade_id, revision, &confirmed, &[])
        .unwrap();
    assert!(queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        confirmed_revision,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 4_000,
            max_fee_sat: 5_000,
            min_net_amount: 190_000,
            min_fee_increment_sat: 500,
        },
    )
    .is_err());
    confirmed["funding_cpfp_confirmed_blocks"] = json!({});
    assert!(journal
        .commit(&trade_id, confirmed_revision, &confirmed, &[])
        .is_err());
    confirmed["funding_cpfp_confirmed_blocks"] = json!({txid.to_string(): "33".repeat(32)});
    assert!(journal
        .commit(&trade_id, confirmed_revision, &confirmed, &[])
        .is_err());
}

#[test]
fn cpfp_loop_rejects_zero_interval_and_persists_backend_pause() {
    let (mut journal, trade_id, key, _) = released_funding();
    queue_regtest_funding_cpfp(
        &mut journal,
        &trade_id,
        3,
        &key,
        LocalCpfpFeePolicy {
            fee_sat: 3_000,
            max_fee_sat: 5_000,
            min_net_amount: 546,
            min_fee_increment_sat: 500,
        },
    )
    .unwrap();
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |index: usize| {
        purity_wire::verify(
            serde_json::to_string(&events[index]["event"])
                .unwrap()
                .as_bytes(),
            purity_wire::VerifyTime {
                now: 1_800_000_001,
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
    let backend = electrum_support::unavailable_electrum("purity", 1);
    let policy = LocalCpfpDispatchPolicy {
        max_fee_sat: 5_000,
        min_fee_increment_sat: 500,
    };
    let quote_policy = purity_swap_runtime::LocalCpfpFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 5000,
        min_net_amount: 546,
        min_fee_increment_sat: 500,
        max_quote_age_seconds: 30,
    };
    let owner = PublicKey::new(
        SecretKey::from_slice(&key)
            .unwrap()
            .public_key(&Secp256k1::new()),
    );
    let unchanged = journal.load(&trade_id).unwrap();
    assert!(matches!(
        purity_swap_runtime::reprice_recovered_regtest_cpfp_with_quote(
            &mut journal,
            &agreement,
            &backend,
            &owner,
            purity_swap_runtime::LocalCpfpFeeQuotePolicy {
                max_quote_age_seconds: 31,
                ..quote_policy
            },
            |_, _| panic!("invalid replacement policy must not sign")
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    assert_eq!(journal.load(&trade_id).unwrap(), unchanged);
    assert!(matches!(
        purity_swap_runtime::advance_recovered_regtest_cpfp_with_quote(
            &mut journal,
            &agreement,
            &backend,
            &owner,
            purity_swap_runtime::LocalCpfpFeeQuotePolicy {
                max_quote_age_seconds: 31,
                ..quote_policy
            },
            |_, _| panic!("invalid CPFP policy must not sign")
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    assert!(matches!(
        purity_swap_runtime::advance_recovered_regtest_cpfp_with_quote(
            &mut journal,
            &agreement,
            &backend,
            &owner,
            quote_policy,
            |_, _| panic!("existing CPFP must not quote or sign")
        )
        .unwrap(),
        purity_swap_runtime::FundingCpfpPreparationStatus::ExistingCandidate
    ));
    assert_eq!(journal.load(&trade_id).unwrap(), unchanged);
    let before = journal.load(&trade_id).unwrap().unwrap();
    let disabled = purity_swap_runtime::poll_durable_regtest_queued_cpfps(
        &mut journal,
        &limits,
        [&backend, &backend],
        None,
    )
    .unwrap();
    assert!(matches!(
        disabled[0].status,
        purity_swap_runtime::RecoveryCpfpDispatchStatus::NoLocalPolicy
    ));
    assert_eq!(journal.load(&trade_id).unwrap().unwrap(), before);
    let backup = journal.export_recovery(&trade_id, &[59u8; 32]).unwrap();
    let mut recovered = Journal::memory().unwrap();
    recovered.import_recovery(&backup, &[59u8; 32]).unwrap();
    let isolated = purity_swap_runtime::poll_durable_regtest_queued_cpfps(
        &mut recovered,
        &limits,
        [&backend, &backend],
        Some(policy),
    )
    .unwrap();
    assert!(matches!(
        isolated[0].status,
        purity_swap_runtime::RecoveryCpfpDispatchStatus::RecoveryOnly
    ));
    assert!(recovered.pending(&trade_id).unwrap().is_empty());
    let offline = purity_swap_runtime::poll_durable_regtest_queued_cpfps(
        &mut journal,
        &limits,
        [&backend, &backend],
        Some(policy),
    )
    .unwrap();
    assert!(matches!(
        offline[0].status,
        purity_swap_runtime::RecoveryCpfpDispatchStatus::Dispatched(Err(
            StageFundingError::Backend
        ))
    ));
    assert!(matches!(
        reconcile_queued_regtest_funding_cpfp(&mut journal, &agreement, &backend),
        Err(StageFundingError::Backend)
    ));
    let (_, observed) = journal.load(&trade_id).unwrap().unwrap();
    assert_eq!(observed["watch_reorg_pending"]["first"], true);
    assert_eq!(
        observed["funding_cpfp_attempts"].as_array().unwrap().len(),
        1
    );
    assert!(matches!(
        run_regtest_funding_cpfp_loop(
            &mut journal,
            &agreement,
            &backend,
            policy,
            Duration::ZERO,
            |_| true,
        ),
        Err(StageFundingError::State)
    ));
    assert!(matches!(
        run_regtest_funding_cpfp_loop(
            &mut journal,
            &agreement,
            &backend,
            policy,
            Duration::from_millis(1),
            |result| {
                assert!(matches!(result, Err(StageFundingError::Backend)));
                true
            },
        ),
        Err(StageFundingError::Backend)
    ));
    let (_, state) = journal.load(&trade_id).unwrap().unwrap();
    assert_eq!(state["watch_reorg_pending"]["first"], true);
}
