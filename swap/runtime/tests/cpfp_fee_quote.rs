#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use bitcoin::{consensus::deserialize, Transaction};
use purity_chain_backends::{
    FeeEstimate, FeeObservation, MempoolAncestorPackageFee, MempoolAncestorPackageObservation,
    ObservationSource, TipObservation,
};
use purity_swap_runtime::{
    quote_regtest_funding_cpfp_fee, CpfpFeeQuoteRequest, LocalCpfpFeeQuotePolicy, StageFundingError,
};

#[test]
fn cpfp_quote_covers_ancestors_and_conservative_child_and_skips_sufficient_parent() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(vectors["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let tip = TipObservation {
        profile: "purity-regtest".into(),
        tip_hash: "11".repeat(32),
        height: 123,
        mtp: 1800000001,
        block_time: 1800000002,
        chainwork: "22".repeat(32),
        observed_at_utc: 1800000010,
        source: ObservationSource::LocalCoreRpc,
    };
    let mut quote = FeeObservation {
        estimate: Some(FeeEstimate {
            requested_blocks: 2,
            blocks: 2,
            sat_per_kvb: 40000,
        }),
        tip: tip.clone(),
    };
    let mut package = MempoolAncestorPackageObservation {
        fee: MempoolAncestorPackageFee {
            base_fee_sat: 1000,
            base_vsize: funding.vsize() as u64,
            ancestor_fee_sat: 1500,
            ancestor_vsize: funding.vsize() as u64 + 100,
            ancestor_count: 2,
        },
        tip: tip.clone(),
    };
    let policy = LocalCpfpFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 20000,
        min_fee_increment_sat: 1000,
        min_net_amount: 546,
        max_quote_age_seconds: 30,
    };
    let result = quote_regtest_funding_cpfp_fee(CpfpFeeQuoteRequest {
        observation: &quote,
        current_tip: &tip,
        funding: &funding,
        change_vout: 1,
        package: &package,
        policy,
        now_utc: 1800000020,
    })
    .unwrap()
    .unwrap();
    let child = bitcoin::Transaction {
        version: bitcoin::transaction::Version::TWO,
        lock_time: bitcoin::absolute::LockTime::ZERO,
        input: vec![bitcoin::TxIn {
            previous_output: bitcoin::OutPoint::new(funding.compute_txid(), 1),
            script_sig: bitcoin::ScriptBuf::new(),
            sequence: bitcoin::Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: bitcoin::Witness::from_slice(&[vec![0; 73], vec![0; 33]]),
        }],
        output: vec![bitcoin::TxOut {
            value: bitcoin::Amount::from_sat(546),
            script_pubkey: funding.output[1].script_pubkey.clone(),
        }],
    };
    assert_eq!(
        result.fee_sat,
        40 * (package.fee.ancestor_vsize + child.vsize() as u64) - 1500
    );
    assert!(result.fee_sat >= 40 * child.vsize() as u64);
    let call =
        |quote: &FeeObservation, package: &MempoolAncestorPackageObservation, policy, now| {
            quote_regtest_funding_cpfp_fee(CpfpFeeQuoteRequest {
                observation: quote,
                current_tip: &tip,
                funding: &funding,
                change_vout: 1,
                package,
                policy,
                now_utc: now,
            })
        };
    assert!(matches!(
        call(
            &quote,
            &package,
            LocalCpfpFeeQuotePolicy {
                max_fee_sat: 1,
                ..policy
            },
            1800000020
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    assert!(call(&quote, &package, policy, 1800000041).is_err());
    package.tip.tip_hash = "33".repeat(32);
    assert!(call(&quote, &package, policy, 1800000020).is_err());
    package.tip = tip.clone();
    package.fee.base_vsize += 1;
    assert!(call(&quote, &package, policy, 1800000020).is_err());
    package.fee.base_vsize -= 1;
    quote.estimate = None;
    assert!(matches!(
        call(&quote, &package, policy, 1800000020),
        Err(StageFundingError::LocalPolicy)
    ));
    quote.estimate = Some(FeeEstimate {
        requested_blocks: 2,
        blocks: 2,
        sat_per_kvb: u64::MAX,
    });
    assert!(call(&quote, &package, policy, 1800000020).is_err());
    quote.estimate.as_mut().unwrap().sat_per_kvb = 1000;
    assert!(call(&quote, &package, policy, 1800000020)
        .unwrap()
        .is_none());
}

#[test]
fn cpfp_cycle_preparation_validates_policy_and_never_signs_unfunded_drafts() {
    use bitcoin::{
        secp256k1::{Secp256k1, SecretKey},
        PublicKey,
    };

    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{
        poll_durable_regtest_recovery_cycle, Journal, LocalCpfpPreparationPolicy,
    };
    use std::collections::BTreeMap;
    let base = "11".repeat(32);
    let quote = "22".repeat(32);
    let assets = ApprovedAssetLimits {
        base_asset_profile: &base,
        quote_asset_profile: &quote,
        base_chain_profile: &base,
        quote_chain_profile: &quote,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let backend = unavailable_electrum("purity", 1);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &serde_json::json!({"stage":"draft"}), &[])
        .unwrap();
    let before = journal.load("draft").unwrap();
    let mut cycle =
        poll_durable_regtest_recovery_cycle(&mut journal, &assets, [&backend, &backend], 1)
            .unwrap();
    let mut key = [0u8; 32];
    key[31] = 10;
    let mut policy = LocalCpfpPreparationPolicy {
        quote_policy: LocalCpfpFeeQuotePolicy {
            target_blocks: 2,
            max_fee_sat: 20000,
            min_fee_increment_sat: 500,
            min_net_amount: 546,
            max_quote_age_seconds: 31,
        },
        change_pubkey: PublicKey::new(
            SecretKey::from_slice(&key)
                .unwrap()
                .public_key(&Secp256k1::new()),
        ),
    };
    let mut policies = BTreeMap::from([("draft".into(), policy.clone())]);
    assert!(cycle
        .prepare_cpfps(
            &mut journal,
            &assets,
            [&backend, &backend],
            &policies,
            |_, _, _| panic!("invalid policy must not sign")
        )
        .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    assert!(cycle.cpfp_preparations.is_empty());
    policy.quote_policy.max_quote_age_seconds = 30;
    policies.insert("draft".into(), policy.clone());
    cycle
        .prepare_cpfps(
            &mut journal,
            &assets,
            [&backend, &backend],
            &policies,
            |_, _, _| panic!("draft must not sign"),
        )
        .unwrap();
    assert_eq!(journal.load("draft").unwrap(), before);
    assert_eq!(cycle.safety_paused_trades, 0);
    assert!(cycle.cpfp_preparations.is_empty());
    policy.change_pubkey.compressed = false;
    policies.insert("draft".into(), policy);
    assert!(cycle
        .prepare_cpfps(
            &mut journal,
            &assets,
            [&backend, &backend],
            &policies,
            |_, _, _| panic!("invalid pubkey must not sign")
        )
        .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
}

#[test]
fn cpfp_replacement_quote_requires_a_new_target_and_full_descendant_coverage() {
    use purity_chain_backends::{MempoolPackageFee, MempoolPackageObservation};
    use purity_swap_runtime::{
        quote_regtest_funding_cpfp_replacement_fee, CpfpReplacementFeeQuoteRequest,
    };
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/htlc.json")).unwrap();
    let funding: Transaction =
        deserialize(&hex::decode(vectors["transactions"][0]["raw_hex"].as_str().unwrap()).unwrap())
            .unwrap();
    let tip = TipObservation {
        profile: "purity-regtest".into(),
        tip_hash: "11".repeat(32),
        height: 123,
        mtp: 1800000001,
        block_time: 1800000002,
        chainwork: "22".repeat(32),
        observed_at_utc: 1800000010,
        source: ObservationSource::LocalCoreRpc,
    };
    let mut quote = FeeObservation {
        estimate: Some(FeeEstimate {
            requested_blocks: 2,
            blocks: 2,
            sat_per_kvb: 40000,
        }),
        tip: tip.clone(),
    };
    let ancestors = MempoolAncestorPackageObservation {
        fee: MempoolAncestorPackageFee {
            base_fee_sat: 1000,
            base_vsize: funding.vsize() as u64,
            ancestor_fee_sat: 1000,
            ancestor_vsize: funding.vsize() as u64,
            ancestor_count: 1,
        },
        tip: tip.clone(),
    };
    let mut descendants = MempoolPackageObservation {
        modified_descendant_fee_sat: 3000,
        fee: MempoolPackageFee {
            base_fee_sat: 3000,
            descendant_fee_sat: 3000,
            descendant_count: 1,
        },
        tip: tip.clone(),
    };
    let policy = LocalCpfpFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 20000,
        min_fee_increment_sat: 500,
        min_net_amount: 546,
        max_quote_age_seconds: 30,
    };
    let call = |q: &FeeObservation, d: &MempoolPackageObservation, previous, previous_step| {
        quote_regtest_funding_cpfp_replacement_fee(CpfpReplacementFeeQuoteRequest {
            quote: CpfpFeeQuoteRequest {
                observation: q,
                current_tip: &tip,
                funding: &funding,
                change_vout: 1,
                package: &ancestors,
                policy,
                now_utc: 1800000020,
            },
            previous_fee_sat: previous,
            previous_min_fee_increment_sat: previous_step,
            descendants: d,
        })
    };
    let priced = call(&quote, &descendants, 3000, 1000).unwrap().unwrap();
    assert!(priced.fee_sat >= 4000 && priced.fee_sat <= 20000);
    assert_eq!(priced.min_fee_increment_sat, 1000);
    descendants.modified_descendant_fee_sat = 19900;
    assert!(matches!(
        call(&quote, &descendants, 3000, 1000),
        Err(StageFundingError::LocalPolicy)
    ));
    descendants.modified_descendant_fee_sat = -10000;
    assert!(call(&quote, &descendants, 3000, 1000).unwrap().is_some());
    descendants.modified_descendant_fee_sat = 3000;

    quote.estimate.as_mut().unwrap().sat_per_kvb = 10000;
    assert!(call(&quote, &descendants, 3000, 1000).unwrap().is_none());
    quote.estimate.as_mut().unwrap().sat_per_kvb = 40000;
    descendants.fee.descendant_fee_sat = 19500;
    descendants.fee.descendant_count = 2;
    assert!(matches!(
        call(&quote, &descendants, 3000, 1000),
        Err(StageFundingError::LocalPolicy)
    ));
    descendants.fee.descendant_fee_sat = 3000;
    descendants.fee.descendant_count = 1;
    descendants.tip.tip_hash = "33".repeat(32);
    assert!(matches!(
        call(&quote, &descendants, 3000, 1000),
        Err(StageFundingError::Backend)
    ));
    descendants.tip = tip.clone();
    descendants.fee.base_fee_sat = 3001;
    assert!(call(&quote, &descendants, 3000, 1000).is_err());
    assert!(call(&quote, &descendants, u64::MAX, 1000).is_err());
}
