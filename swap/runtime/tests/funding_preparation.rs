use bitcoin::{
    absolute,
    hashes::Hash,
    secp256k1::{Secp256k1, SecretKey},
    transaction, Amount, OutPoint, PublicKey, ScriptBuf, Sequence, Transaction, TxIn, TxOut,
    Witness,
};
use purity_chain_backends::{FeeEstimate, FeeObservation, ObservationSource, TipObservation};
use purity_swap::Htlc;
use purity_swap_runtime::{
    quote_regtest_funding_fee, FundingFeeQuoteRequest, LocalFundingFeeQuotePolicy,
};

fn fixtures() -> (
    Htlc,
    Transaction,
    Vec<TxOut>,
    ScriptBuf,
    TipObservation,
    FeeObservation,
) {
    let secp = Secp256k1::new();
    let pubkey = |n| {
        let mut k = [0; 32];
        k[31] = n;
        PublicKey::new(SecretKey::from_slice(&k).unwrap().public_key(&secp))
    };
    let contract = Htlc::new([7; 32], pubkey(10), pubkey(20), 1800003600).unwrap();
    let change = ScriptBuf::new_p2wpkh(&pubkey(10).wpubkey_hash().unwrap());
    let tx = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint {
                txid: bitcoin::Txid::from_byte_array([1; 32]),
                vout: 0,
            },
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![
            TxOut {
                value: Amount::from_sat(100_000),
                script_pubkey: contract.script_pubkey(),
            },
            TxOut {
                value: Amount::from_sat(1546),
                script_pubkey: change.clone(),
            },
        ],
    };
    let prevouts = vec![TxOut {
        value: Amount::from_sat(120_000),
        script_pubkey: change.clone(),
    }];
    let tip = TipObservation {
        profile: "pur-regtest".into(),
        tip_hash: "11".repeat(32),
        height: 123,
        mtp: 1800000000,
        block_time: 1800000010,
        chainwork: "22".repeat(32),
        observed_at_utc: 1800000010,
        source: ObservationSource::Electrum,
    };
    let observation = FeeObservation {
        estimate: Some(FeeEstimate {
            requested_blocks: 2,
            blocks: 2,
            sat_per_kvb: 1001,
        }),
        tip: tip.clone(),
    };
    (contract, tx, prevouts, change, tip, observation)
}
fn policy() -> LocalFundingFeeQuotePolicy {
    LocalFundingFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 10_000,
        max_quote_age_seconds: 30,
    }
}

#[test]
fn funding_quote_accepts_only_electrum_even_when_legacy_sources_match() {
    let (contract, tx, prevouts, change, tip, observation) = fixtures();
    let request = FundingFeeQuoteRequest {
        contract: &contract,
        amount_sat: 100_000,
        cpfp_reserve_sat: 1000,
        unsigned_tx: &tx,
        prevouts: &prevouts,
        owned_change: &change,
        observation: &observation,
        current_tip: &tip,
        now_utc: 1800000010,
        signed_fee_cap_sat: 20_000,
    };
    assert!(quote_regtest_funding_fee(request, policy()).is_ok());
    for source in [
        ObservationSource::LocalCoreRpc,
        ObservationSource::BrowserHeaderProof,
    ] {
        let legacy_tip = TipObservation {
            source,
            ..tip.clone()
        };
        let legacy = FeeObservation {
            estimate: observation.estimate.clone(),
            tip: legacy_tip.clone(),
        };
        assert!(quote_regtest_funding_fee(
            FundingFeeQuoteRequest {
                observation: &legacy,
                ..request
            },
            policy()
        )
        .is_err());
        assert!(quote_regtest_funding_fee(
            FundingFeeQuoteRequest {
                observation: &legacy,
                current_tip: &legacy_tip,
                ..request
            },
            policy()
        )
        .is_err());
    }
}
#[test]
fn funding_quote_uses_max_signed_weight_and_keeps_cpfp_reserve() {
    let (contract, tx, prevouts, change, tip, observation) = fixtures();
    let request = FundingFeeQuoteRequest {
        contract: &contract,
        amount_sat: 100_000,
        cpfp_reserve_sat: 1000,
        unsigned_tx: &tx,
        prevouts: &prevouts,
        owned_change: &change,
        observation: &observation,
        current_tip: &tip,
        now_utc: 1800000010,
        signed_fee_cap_sat: 20_000,
    };
    let fee = quote_regtest_funding_fee(request, policy()).unwrap();
    let mut max_signed = tx.clone();
    max_signed.input[0].witness = Witness::from_slice(&[vec![0; 73], vec![0; 33]]);
    assert_eq!(fee, ((max_signed.vsize() as u64) * 1001).div_ceil(1000));
    assert!(fee < 20_000 - 1546);
    let mut multi = tx.clone();
    let mut second = multi.input[0].clone();
    second.previous_output.vout = 1;
    multi.input.push(second);
    let prevouts = vec![prevouts[0].clone(); 2];
    let fee = quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            unsigned_tx: &multi,
            prevouts: &prevouts,
            ..request
        },
        policy(),
    )
    .unwrap();
    for input in &mut multi.input {
        input.witness = Witness::from_slice(&[vec![0; 73], vec![0; 33]]);
    }
    assert_eq!(fee, ((multi.vsize() as u64) * 1001).div_ceil(1000));
}
#[test]
fn funding_quote_rejects_missing_stale_wrong_tip_unaffordable_and_oversized_values() {
    let (contract, tx, prevouts, change, tip, observation) = fixtures();
    let request = FundingFeeQuoteRequest {
        contract: &contract,
        amount_sat: 100_000,
        cpfp_reserve_sat: 1000,
        unsigned_tx: &tx,
        prevouts: &prevouts,
        owned_change: &change,
        observation: &observation,
        current_tip: &tip,
        now_utc: 1800000010,
        signed_fee_cap_sat: 20_000,
    };
    let mut missing = observation.clone();
    missing.estimate = None;
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            observation: &missing,
            ..request
        },
        policy()
    )
    .is_err());
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            now_utc: 1800000041,
            ..request
        },
        policy()
    )
    .is_err());
    let mut changed = observation.clone();
    changed.tip.tip_hash = "33".repeat(32);
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            observation: &changed,
            ..request
        },
        policy()
    )
    .is_err());
    assert!(quote_regtest_funding_fee(
        request,
        LocalFundingFeeQuotePolicy {
            max_fee_sat: 1,
            ..policy()
        }
    )
    .is_err());
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            signed_fee_cap_sat: 1,
            ..request
        },
        policy()
    )
    .is_err());
    let mut rich = prevouts.clone();
    rich[0].value = Amount::from_sat(u64::MAX);
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            prevouts: &rich,
            ..request
        },
        policy()
    )
    .is_err());
    let mut poor = prevouts.clone();
    poor[0].value = Amount::from_sat(101_550);
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            prevouts: &poor,
            ..request
        },
        policy()
    )
    .is_err());
    let mut high = observation.clone();
    high.estimate.as_mut().unwrap().sat_per_kvb = u64::MAX;
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            observation: &high,
            ..request
        },
        policy()
    )
    .is_err());
    for invalid in [
        LocalFundingFeeQuotePolicy {
            target_blocks: 0,
            ..policy()
        },
        LocalFundingFeeQuotePolicy {
            max_quote_age_seconds: 0,
            ..policy()
        },
    ] {
        assert!(quote_regtest_funding_fee(request, invalid).is_err());
    }
}
#[test]
fn funding_quote_rejects_malleable_inputs_changed_contract_and_duplicate_outpoints() {
    let (contract, tx, prevouts, change, tip, observation) = fixtures();
    let request = FundingFeeQuoteRequest {
        contract: &contract,
        amount_sat: 100_000,
        cpfp_reserve_sat: 1000,
        unsigned_tx: &tx,
        prevouts: &prevouts,
        owned_change: &change,
        observation: &observation,
        current_tip: &tip,
        now_utc: 1800000010,
        signed_fee_cap_sat: 20_000,
    };
    let mut legacy = prevouts.clone();
    legacy[0].script_pubkey = ScriptBuf::new();
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            prevouts: &legacy,
            ..request
        },
        policy()
    )
    .is_err());
    let mut changed = tx.clone();
    changed.output[0].script_pubkey = change.clone();
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            unsigned_tx: &changed,
            ..request
        },
        policy()
    )
    .is_err());
    let mut duplicated = tx.clone();
    duplicated.input.push(tx.input[0].clone());
    let doubled = vec![prevouts[0].clone(); 2];
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            unsigned_tx: &duplicated,
            prevouts: &doubled,
            ..request
        },
        policy()
    )
    .is_err());
    let mut unsigned = tx.clone();
    unsigned.input[0].sequence = Sequence::MAX;
    assert!(quote_regtest_funding_fee(
        FundingFeeQuoteRequest {
            unsigned_tx: &unsigned,
            ..request
        },
        policy()
    )
    .is_err());
}
