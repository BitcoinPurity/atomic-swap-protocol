#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use bitcoin::{
    absolute, hashes::Hash, transaction, Amount, OutPoint, ScriptBuf, Sequence, Transaction, TxIn,
    TxOut, Txid, Witness,
};
use purity_chain_backends::{
    FeeEstimate, FeeObservation, MempoolPackageFee, MempoolPackageObservation, ObservationSource,
    TipObservation,
};
use purity_swap_runtime::{
    quote_regtest_funding_cancel_fee, CancelFeeQuoteRequest, LocalCancelFeeQuotePolicy,
    PreviousCancelFee, StageFundingError,
};

fn fixture() -> (
    Transaction,
    Vec<TxOut>,
    ScriptBuf,
    TipObservation,
    FeeObservation,
) {
    let input_script = ScriptBuf::new_p2wpkh(&bitcoin::WPubkeyHash::from_byte_array([2; 20]));
    let return_script = input_script.clone();
    let funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(Txid::from_byte_array([1; 32]), 0),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(19_000),
            script_pubkey: ScriptBuf::new_p2wsh(&bitcoin::WScriptHash::from_byte_array([3; 32])),
        }],
    };
    let prevouts = vec![TxOut {
        value: Amount::from_sat(20_000),
        script_pubkey: input_script,
    }];
    let tip = TipObservation {
        profile: "purity-regtest".into(),
        tip_hash: "11".repeat(32),
        height: 123,
        mtp: 1_800_000_001,
        block_time: 1_800_000_002,
        chainwork: "22".repeat(32),
        observed_at_utc: 1_800_000_010,
        source: ObservationSource::LocalCoreRpc,
    };
    let quote = FeeObservation {
        estimate: Some(FeeEstimate {
            requested_blocks: 2,
            blocks: 2,
            sat_per_kvb: 2_000,
        }),
        tip: tip.clone(),
    };
    (funding, prevouts, return_script, tip, quote)
}

fn policy() -> LocalCancelFeeQuotePolicy {
    LocalCancelFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 10_000,
        min_fee_increment_sat: 100,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    }
}

fn request<'a>(
    inputs: (
        &'a FeeObservation,
        &'a TipObservation,
        &'a Transaction,
        &'a [TxOut],
        &'a ScriptBuf,
    ),
    package: Option<&'a MempoolPackageObservation>,
    previous_cancel: Option<PreviousCancelFee>,
    policy: LocalCancelFeeQuotePolicy,
    now_utc: u64,
) -> CancelFeeQuoteRequest<'a> {
    let (observation, current_tip, funding, prevouts, return_script) = inputs;
    CancelFeeQuoteRequest {
        observation,
        current_tip,
        funding,
        prevouts,
        return_script,
        package,
        previous_cancel,
        policy,
        now_utc,
    }
}

#[test]
fn cancel_quote_covers_original_and_descendant_package_and_previous_candidate() {
    let (funding, prevouts, return_script, tip, quote) = fixture();
    let package = MempoolPackageObservation {
        modified_descendant_fee_sat: 4500,
        fee: MempoolPackageFee {
            base_fee_sat: 1_000,
            descendant_fee_sat: 4_500,
            descendant_count: 2,
        },
        tip: tip.clone(),
    };
    let request = CancelFeeQuoteRequest {
        observation: &quote,
        current_tip: &tip,
        funding: &funding,
        prevouts: &prevouts,
        return_script: &return_script,
        package: Some(&package),
        previous_cancel: Some(PreviousCancelFee {
            fee_sat: 4_800,
            min_fee_increment_sat: 500,
        }),
        policy: policy(),
        now_utc: 1_800_000_020,
    };
    let result = quote_regtest_funding_cancel_fee(request).unwrap();
    assert_eq!(result.fee_sat, 5_300);
    assert_eq!(result.max_fee_sat, 10_000);
    assert_eq!(result.min_fee_increment_sat, 100);
}

#[test]
fn cancel_quote_uses_conservative_signed_size_and_fails_closed_on_stale_data() {
    let (funding, prevouts, return_script, tip, mut quote) = fixture();
    quote.estimate.as_mut().unwrap().sat_per_kvb = 100_000;
    let quote_policy = LocalCancelFeeQuotePolicy {
        max_fee_sat: 20_000,
        ..policy()
    };
    let fee = quote_regtest_funding_cancel_fee(request(
        (&quote, &tip, &funding, &prevouts, &return_script),
        None,
        None,
        quote_policy,
        1_800_000_020,
    ))
    .unwrap();
    let mut max_cancel = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: funding.input.clone(),
        output: vec![TxOut {
            value: Amount::from_sat(546),
            script_pubkey: return_script.clone(),
        }],
    };
    max_cancel.input[0].witness = Witness::from_slice(&[vec![0; 73], vec![0; 33]]);
    assert_eq!(fee.fee_sat, (max_cancel.vsize() as u64) * 100);
    quote.estimate = None;
    assert!(matches!(
        quote_regtest_funding_cancel_fee(request(
            (&quote, &tip, &funding, &prevouts, &return_script),
            None,
            None,
            quote_policy,
            1_800_000_020,
        )),
        Err(StageFundingError::Backend)
    ));
    quote.estimate = Some(FeeEstimate {
        requested_blocks: 2,
        blocks: 2,
        sat_per_kvb: 2_000,
    });
    assert!(matches!(
        quote_regtest_funding_cancel_fee(request(
            (&quote, &tip, &funding, &prevouts, &return_script),
            None,
            None,
            quote_policy,
            1_800_000_041,
        )),
        Err(StageFundingError::Backend)
    ));
    let mut wrong_tip = tip.clone();
    wrong_tip.tip_hash = "33".repeat(32);
    assert!(matches!(
        quote_regtest_funding_cancel_fee(request(
            (&quote, &wrong_tip, &funding, &prevouts, &return_script),
            None,
            None,
            quote_policy,
            1_800_000_020,
        )),
        Err(StageFundingError::Backend)
    ));
}

#[test]
fn cancel_quote_rejects_unaffordable_package_and_mismatched_package_tip() {
    let (funding, prevouts, return_script, tip, quote) = fixture();
    let mut package = MempoolPackageObservation {
        modified_descendant_fee_sat: 9950,
        fee: MempoolPackageFee {
            base_fee_sat: 1_000,
            descendant_fee_sat: 9_950,
            descendant_count: 2,
        },
        tip: tip.clone(),
    };
    assert!(matches!(
        quote_regtest_funding_cancel_fee(request(
            (&quote, &tip, &funding, &prevouts, &return_script),
            Some(&package),
            None,
            policy(),
            1_800_000_020,
        )),
        Err(StageFundingError::LocalPolicy)
    ));
    package.fee.descendant_fee_sat = 4_500;
    package.tip.tip_hash = "44".repeat(32);
    assert!(matches!(
        quote_regtest_funding_cancel_fee(request(
            (&quote, &tip, &funding, &prevouts, &return_script),
            Some(&package),
            None,
            policy(),
            1_800_000_020,
        )),
        Err(StageFundingError::Backend)
    ));
}

#[test]
fn cancel_preparation_policy_rejects_invalid_limits_before_chain_or_signer_access() {
    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{
        advance_recovered_regtest_cancel_with_quote, persist_signed_agreement_transcript,
        recover_signed_agreement_transcript, reprice_recovered_regtest_cancel_with_quote, Journal,
    };
    let events: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let context = &events[0]["event"]["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let mut journal = Journal::memory().unwrap();
    let trade = events[2]["event"]["payload"]["trade_id"].as_str().unwrap();
    journal
        .commit(trade, 0, &serde_json::json!({"stage":"draft"}), &[])
        .unwrap();
    persist_signed_agreement_transcript(
        &mut journal,
        trade,
        [
            &events[0]["event"],
            &events[1]["event"],
            &events[2]["event"],
        ],
        &assets,
        purity_wire::VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let agreement = recover_signed_agreement_transcript(&journal, trade, &assets).unwrap();
    let before = journal.load(agreement.validated().trade_id()).unwrap();
    let backend = unavailable_electrum("purity", 1);
    let mut local = policy();
    local.max_quote_age_seconds = 31;
    assert!(matches!(
        advance_recovered_regtest_cancel_with_quote(
            &mut journal,
            &agreement,
            &backend,
            ScriptBuf::new(),
            local,
            |_, _| panic!("invalid policy must not sign")
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    local.max_quote_age_seconds = 30;
    assert!(advance_recovered_regtest_cancel_with_quote(
        &mut journal,
        &agreement,
        &backend,
        ScriptBuf::new(),
        local,
        |_, _| panic!("unfunded draft must not sign")
    )
    .is_err());
    local.max_quote_age_seconds = 31;
    assert!(matches!(
        reprice_recovered_regtest_cancel_with_quote(
            &mut journal,
            &agreement,
            &backend,
            ScriptBuf::new(),
            local,
            |_, _| panic!("invalid replacement policy must not sign")
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    local.max_quote_age_seconds = 30;
    assert!(reprice_recovered_regtest_cancel_with_quote(
        &mut journal,
        &agreement,
        &backend,
        ScriptBuf::new(),
        local,
        |_, _| panic!("replacement without an initial candidate must not sign")
    )
    .is_err());
    assert_eq!(
        journal.load(agreement.validated().trade_id()).unwrap(),
        before
    );
}

#[test]
fn unified_cancel_policy_validation_precedes_all_actions_and_drafts_never_sign() {
    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{
        poll_durable_regtest_recovery_cycle_with_cancel_policies,
        poll_durable_regtest_recovery_cycle_with_cancel_preparation, Journal,
        LocalCancelPreparationPolicy, LocalRecoveryDispatchPolicies, LocalSwapPreparationPolicies,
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
    let empty = BTreeMap::new();
    let first = BTreeMap::new();
    let second = BTreeMap::new();
    let preparation = LocalSwapPreparationPolicies {
        refunds: &empty,
        refund_replacements: &empty,
        first_redeems: &first,
        first_redeem_replacements: &std::collections::BTreeMap::new(),
        second_redeem_replacements: &std::collections::BTreeMap::new(),
        second_redeems: &second,
    };
    let mut cancels = BTreeMap::new();
    let (_, _, script, _, _) = fixture();
    let mut local = LocalCancelPreparationPolicy {
        quote_policy: policy(),
        return_script: script,
    };
    local.quote_policy.max_quote_age_seconds = 31;
    cancels.insert("draft".into(), local.clone());
    assert!(poll_durable_regtest_recovery_cycle_with_cancel_preparation(
        &mut journal,
        &assets,
        [&backend, &backend],
        1,
        &LocalRecoveryDispatchPolicies::default(),
        &preparation,
        &cancels,
        |_, _, _, _| panic!("draft must not sign HTLC"),
        |_| panic!("draft must not read secret"),
        |_, _, _| panic!("invalid cancel policy must not sign")
    )
    .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    local.quote_policy.max_quote_age_seconds = 30;
    cancels.insert("draft".into(), local);
    let cycle = poll_durable_regtest_recovery_cycle_with_cancel_preparation(
        &mut journal,
        &assets,
        [&backend, &backend],
        1,
        &LocalRecoveryDispatchPolicies::default(),
        &preparation,
        &cancels,
        |_, _, _, _| panic!("draft must not sign HTLC"),
        |_| panic!("draft must not read secret"),
        |_, _, _| panic!("draft must not sign cancel"),
    )
    .unwrap();
    assert_eq!(cycle.safety_paused_trades, 0);
    assert_eq!(journal.load("draft").unwrap(), before);
    let mut replacements = cancels.clone();
    replacements
        .get_mut("draft")
        .unwrap()
        .quote_policy
        .max_quote_age_seconds = 31;
    assert!(poll_durable_regtest_recovery_cycle_with_cancel_policies(
        &mut journal,
        &assets,
        [&backend, &backend],
        1,
        &LocalRecoveryDispatchPolicies::default(),
        &preparation,
        &cancels,
        &replacements,
        |_, _, _, _| panic!("invalid replacement must precede every action"),
        |_| panic!("invalid replacement must not read secrets"),
        |_, _, _| panic!("invalid replacement must not sign initial cancel"),
        |_, _, _| panic!("invalid replacement must not sign replacement"),
    )
    .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    replacements
        .get_mut("draft")
        .unwrap()
        .quote_policy
        .max_quote_age_seconds = 30;
    let cycle = poll_durable_regtest_recovery_cycle_with_cancel_policies(
        &mut journal,
        &assets,
        [&backend, &backend],
        1,
        &LocalRecoveryDispatchPolicies::default(),
        &preparation,
        &BTreeMap::new(),
        &replacements,
        |_, _, _, _| panic!("draft must not sign HTLC"),
        |_| panic!("draft must not read secret"),
        |_, _, _| panic!("replacement authorization must not create initial cancel"),
        |_, _, _| panic!("draft must not sign replacement"),
    )
    .unwrap();
    assert_eq!(cycle.safety_paused_trades, 0);
    assert_eq!(journal.load("draft").unwrap(), before);
}

#[test]
fn cancel_quote_separates_economic_fees_from_signed_local_admission_floor() {
    let (funding, prevouts, return_script, tip, quote) = fixture();
    let mut package = MempoolPackageObservation {
        fee: MempoolPackageFee {
            base_fee_sat: 1000,
            descendant_fee_sat: 1500,
            descendant_count: 2,
        },
        modified_descendant_fee_sat: 11500,
        tip: tip.clone(),
    };
    let call = |package: &MempoolPackageObservation, policy| {
        quote_regtest_funding_cancel_fee(request(
            (&quote, &tip, &funding, &prevouts, &return_script),
            Some(package),
            None,
            policy,
            1800000020,
        ))
    };
    assert!(matches!(
        call(&package, policy()),
        Err(StageFundingError::LocalPolicy)
    ));
    package.modified_descendant_fee_sat = -8500;
    let priced = call(&package, policy()).unwrap();
    assert_eq!(priced.fee_sat, 1600);
    assert_eq!(package.fee.descendant_fee_sat, 1500);
    let capped = LocalCancelFeeQuotePolicy {
        max_fee_sat: 1599,
        ..policy()
    };
    assert!(call(&package, capped).is_err());
}
