use purity_chain_backends::{
    classify_transaction_error, HistoryMode, LookupFailure, ObservationSource, SpendingObservation,
    TipObservation, TransactionLocation, TransactionObservation, UtxoAvailability, UtxoObservation,
};
use std::str::FromStr;

#[test]
fn core_transaction_errors_are_not_promoted_to_global_absence() {
    assert_eq!(
        classify_transaction_error(
            -5,
            "No such mempool transaction. Use -txindex or provide a block hash to enable blockchain transaction queries. Use gettransaction for wallet transactions.",
            false,
            HistoryMode::BlockHint,
            false,
        ),
        LookupFailure::NotIndexed,
    );
    assert_eq!(
        classify_transaction_error(
            -5,
            "No such mempool transaction. Blockchain transactions are still in the process of being indexed. Use gettransaction for wallet transactions.",
            false,
            HistoryMode::TxIndex,
            false,
        ),
        LookupFailure::NotIndexed,
    );
    assert_eq!(
        classify_transaction_error(
            -5,
            "No such mempool or blockchain transaction. Use gettransaction for wallet transactions.",
            false,
            HistoryMode::TxIndex,
            false,
        ),
        LookupFailure::NotFound,
    );
    assert_eq!(
        classify_transaction_error(
            -5,
            "No such mempool or blockchain transaction. Use gettransaction for wallet transactions.",
            false,
            HistoryMode::Unknown,
            false,
        ),
        LookupFailure::Unavailable,
    );
    assert_eq!(
        classify_transaction_error(
            -5,
            "No such transaction found in the provided block. Use gettransaction for wallet transactions.",
            true,
            HistoryMode::Unknown,
            true,
        ),
        LookupFailure::NotFound,
    );
    assert_eq!(
        classify_transaction_error(
            -5,
            "Block hash not found",
            true,
            HistoryMode::TxIndex,
            false
        ),
        LookupFailure::Stale,
    );
    assert_eq!(
        classify_transaction_error(-1, "Block not available", true, HistoryMode::TxIndex, true),
        LookupFailure::Pruned,
    );
    assert_eq!(
        classify_transaction_error(-1, "Block not available", true, HistoryMode::TxIndex, false),
        LookupFailure::Unavailable,
    );
    assert_eq!(
        classify_transaction_error(
            -5,
            "unknown localized text",
            false,
            HistoryMode::TxIndex,
            false
        ),
        LookupFailure::Unavailable,
    );
}

#[test]
fn returned_transaction_must_match_requested_txid_and_location() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding = &vectors["transactions"][0];
    let txid = bitcoin::Txid::from_str(funding["txid"].as_str().unwrap()).unwrap();
    let block = bitcoin::BlockHash::from_str(&"11".repeat(32)).unwrap();
    let tip = TipObservation {
        profile: "btc-regtest".into(),
        tip_hash: "22".repeat(32),
        height: 101,
        mtp: 1000,
        block_time: 1010,
        chainwork: "00".repeat(31) + "01",
        observed_at_utc: 1020,
        source: ObservationSource::LocalCoreRpc,
    };
    let response = serde_json::json!({
        "txid":txid.to_string(), "hex":funding["raw_hex"],
        "blockhash":block.to_string(), "confirmations":2,
        "in_active_chain":true
    });
    let observed =
        TransactionObservation::from_core(txid, Some(block), &response, tip.clone()).unwrap();
    assert_eq!(
        observed.location,
        TransactionLocation::Confirmed {
            block,
            confirmations: 2
        }
    );
    assert_eq!(observed.tip, tip);
    assert_eq!(
        TransactionObservation::from_core(txid, None, &response, tip.clone())
            .unwrap()
            .location,
        TransactionLocation::Confirmed {
            block,
            confirmations: 2
        }
    );
    let mut mismatch = response.clone();
    mismatch["hex"] = vectors["transactions"][1]["raw_hex"].clone();
    assert_eq!(
        TransactionObservation::from_core(txid, Some(block), &mismatch, tip.clone()).unwrap_err(),
        LookupFailure::Unavailable
    );
    let mut orphan = response.clone();
    orphan["in_active_chain"] = false.into();
    orphan["confirmations"] = (-1).into();
    assert_eq!(
        TransactionObservation::from_core(txid, Some(block), &orphan, tip.clone())
            .unwrap()
            .location,
        TransactionLocation::Orphaned { block }
    );
    let mut contradictory = orphan.clone();
    contradictory["confirmations"] = 2.into();
    assert_eq!(
        TransactionObservation::from_core(txid, Some(block), &contradictory, tip.clone())
            .unwrap_err(),
        LookupFailure::Unavailable
    );
    let unhinted_orphan = serde_json::json!({
        "txid":txid.to_string(), "hex":funding["raw_hex"],
        "blockhash":block.to_string(), "confirmations":0
    });
    assert_eq!(
        TransactionObservation::from_core(txid, None, &unhinted_orphan, tip.clone())
            .unwrap()
            .location,
        TransactionLocation::Orphaned { block }
    );
    let mut contradictory = unhinted_orphan.clone();
    contradictory["in_active_chain"] = true.into();
    assert_eq!(
        TransactionObservation::from_core(txid, None, &contradictory, tip.clone()).unwrap_err(),
        LookupFailure::Unavailable
    );
    let mut bad_block = response;
    bad_block["blockhash"] = "33".repeat(32).into();
    assert_eq!(
        TransactionObservation::from_core(txid, Some(block), &bad_block, tip).unwrap_err(),
        LookupFailure::Unavailable
    );
}

#[test]
fn gettxout_null_is_unknown_and_positive_result_must_match_raw_output() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding = &vectors["transactions"][0];
    let txid = bitcoin::Txid::from_str(funding["txid"].as_str().unwrap()).unwrap();
    let block = bitcoin::BlockHash::from_str(&"11".repeat(32)).unwrap();
    let tip = TipObservation {
        profile: "btc-regtest".into(),
        tip_hash: "22".repeat(32),
        height: 101,
        mtp: 1000,
        block_time: 1010,
        chainwork: "00".repeat(31) + "01",
        observed_at_utc: 1020,
        source: ObservationSource::LocalCoreRpc,
    };
    let transaction = TransactionObservation::from_core(
        txid,
        Some(block),
        &serde_json::json!({"txid":txid.to_string(),"hex":funding["raw_hex"],"blockhash":block.to_string(),"confirmations":1,"in_active_chain":true}),
        tip.clone(),
    )
    .unwrap();
    let output = serde_json::json!({
        "bestblock":tip.tip_hash, "confirmations":1,
        "value":0.001, "scriptPubKey":{"hex":vectors["script_pubkey"]}
    });
    let unspent = UtxoObservation::from_core(&transaction, 0, &output, tip.clone()).unwrap();
    assert_eq!(unspent.availability, UtxoAvailability::Unspent);
    assert_eq!(unspent.amount_sat, 100000);
    let mut bad_amount = output.clone();
    bad_amount["value"] = serde_json::json!(0.00099);
    assert_eq!(
        UtxoObservation::from_core(&transaction, 0, &bad_amount, tip.clone()).unwrap_err(),
        LookupFailure::Unavailable
    );
    assert_eq!(
        UtxoObservation::from_core(&transaction, 0, &serde_json::Value::Null, tip.clone())
            .unwrap()
            .availability,
        UtxoAvailability::Unknown
    );
    let mut bad = output.clone();
    bad["scriptPubKey"]["hex"] = "0014deadbeef".into();
    assert_eq!(
        UtxoObservation::from_core(&transaction, 0, &bad, tip.clone()).unwrap_err(),
        LookupFailure::Unavailable
    );
    bad = output;
    bad["bestblock"] = "33".repeat(32).into();
    assert_eq!(
        UtxoObservation::from_core(&transaction, 0, &bad, tip).unwrap_err(),
        LookupFailure::Stale
    );
}

#[test]
fn live_known_output_requires_positive_exact_unspent_response() {
    let tip = TipObservation {
        profile: "btc-regtest".into(),
        tip_hash: "22".repeat(32),
        height: 101,
        mtp: 1000,
        block_time: 1010,
        chainwork: "00".repeat(31) + "01",
        observed_at_utc: 1020,
        source: ObservationSource::LocalCoreRpc,
    };
    let outpoint = bitcoin::OutPoint::new(bitcoin::Txid::from_str(&"11".repeat(32)).unwrap(), 0);
    let output = bitcoin::TxOut {
        value: bitcoin::Amount::from_sat(100_000),
        script_pubkey: bitcoin::ScriptBuf::from_hex("0014aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
            .unwrap(),
    };
    let response = serde_json::json!({
        "bestblock":tip.tip_hash,"confirmations":1,"value":0.001,
        "scriptPubKey":{"hex":hex::encode(output.script_pubkey.as_bytes())}
    });
    let observed =
        UtxoObservation::from_known_output(outpoint, &output, &response, tip.clone()).unwrap();
    assert_eq!(observed.availability, UtxoAvailability::Unspent);
    assert_eq!(observed.amount_sat, 100_000);
    assert_eq!(
        UtxoObservation::from_known_output(
            outpoint,
            &output,
            &serde_json::Value::Null,
            tip.clone()
        )
        .unwrap_err(),
        LookupFailure::Unavailable
    );
    for bad in [
        serde_json::json!({"bestblock":tip.tip_hash,"confirmations":1,"value":0.00099999,"scriptPubKey":{"hex":hex::encode(output.script_pubkey.as_bytes())}}),
        serde_json::json!({"bestblock":tip.tip_hash,"confirmations":1,"value":0.001,"scriptPubKey":{"hex":"0014bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}),
        serde_json::json!({"bestblock":tip.tip_hash,"confirmations":0,"value":0.001,"scriptPubKey":{"hex":hex::encode(output.script_pubkey.as_bytes())}}),
    ] {
        assert_eq!(
            UtxoObservation::from_known_output(outpoint, &output, &bad, tip.clone()).unwrap_err(),
            LookupFailure::Unavailable
        );
    }
}

#[test]
fn spending_evidence_requires_the_exact_previous_outpoint() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let redeem = &vectors["transactions"][1];
    let txid = bitcoin::Txid::from_str(redeem["txid"].as_str().unwrap()).unwrap();
    let tip = TipObservation {
        profile: "btc-regtest".into(),
        tip_hash: "22".repeat(32),
        height: 101,
        mtp: 1000,
        block_time: 1010,
        chainwork: "00".repeat(31) + "01",
        observed_at_utc: 1020,
        source: ObservationSource::LocalCoreRpc,
    };
    let transaction = TransactionObservation::from_core(
        txid,
        None,
        &serde_json::json!({"txid":txid.to_string(),"hex":redeem["raw_hex"]}),
        tip,
    )
    .unwrap();
    let funding =
        bitcoin::Txid::from_str(vectors["transactions"][0]["txid"].as_str().unwrap()).unwrap();
    let correct = bitcoin::OutPoint::new(funding, 0);
    assert_eq!(
        SpendingObservation::from_transaction(correct, transaction.clone())
            .unwrap()
            .outpoint,
        correct
    );
    assert_eq!(
        SpendingObservation::from_transaction(bitcoin::OutPoint::new(funding, 1), transaction)
            .unwrap_err(),
        LookupFailure::Unavailable
    );
}
