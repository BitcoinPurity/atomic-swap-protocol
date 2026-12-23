#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use purity_swap_runtime::LocalRevealDispatchPolicy;
use serde_json::{json, Value};

fn policy() -> Value {
    let risk = json!({"min_confirmations":1,"min_chainwork_delta":1,
        "mtp_advance":1,"mtp_lag":1,"confirmation_budget":1,
        "observation_budget":1,"reorg_margin":1,"fee_bump_margin":1,
        "max_age":30,"require_mempool":true,"require_replacement":true});
    json!({"reveal":{"first":risk,"second":risk,"latest_reveal":1000,
        "max_clock_uncertainty":1},"max_first_amount":10000,
        "max_second_amount":10000,"max_redeem_fee_sat":1000,
        "first_fee_budget_sat":1000,"second_fee_budget_sat":1000})
}

#[test]
fn second_preparation_cycle_checks_policy_before_rpc_and_never_reads_draft_secrets() {
    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{
        poll_durable_regtest_recovery_cycle_with_swap_preparation, Journal,
        LocalRecoveryDispatchPolicies, LocalSecondRedeemPreparationPolicy,
        LocalSwapPreparationPolicies, RecoverySecondRedeemStatus,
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
    let unavailable = unavailable_electrum("purity", 1);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let before = journal.load("draft").unwrap();
    let empty = BTreeMap::new();
    let first = BTreeMap::new();
    let mut second = BTreeMap::new();
    let mut local: LocalSecondRedeemPreparationPolicy = serde_json::from_value(json!({
        "reveal_policy":policy(),"quote_policy":{"target_blocks":2,"max_fee_sat":1000,
        "min_net_amount_sat":546,"max_quote_age_seconds":31}}))
    .unwrap();
    second.insert("draft".into(), local.clone());
    let dispatch = LocalRecoveryDispatchPolicies::default();
    assert!(poll_durable_regtest_recovery_cycle_with_swap_preparation(
        &mut journal,
        &assets,
        [&unavailable, &unavailable],
        1,
        &dispatch,
        &LocalSwapPreparationPolicies {
            refunds: &empty,
            refund_replacements: &empty,
            first_redeems: &first,
            first_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeems: &second
        },
        |_, _, _, _| panic!("draft must not sign"),
        |_| panic!("invalid policy must not read a secret")
    )
    .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    local.quote_policy.max_quote_age_seconds = 30;
    second.insert("draft".into(), local);
    let cycle = poll_durable_regtest_recovery_cycle_with_swap_preparation(
        &mut journal,
        &assets,
        [&unavailable, &unavailable],
        1,
        &dispatch,
        &LocalSwapPreparationPolicies {
            refunds: &empty,
            refund_replacements: &empty,
            first_redeems: &first,
            first_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeem_replacements: &std::collections::BTreeMap::new(),
            second_redeems: &second,
        },
        |_, _, _, _| panic!("draft must not sign"),
        |_| panic!("draft must not read a secret"),
    )
    .unwrap();
    assert!(matches!(
        cycle.observations.second_redeems[0].status,
        RecoverySecondRedeemStatus::NotReady
    ));
    assert_eq!(journal.load("draft").unwrap(), before);
}

#[test]
fn recovery_policy_validation_precedes_observation_and_preserves_draft_state() {
    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{
        poll_durable_regtest_recovery_cycle_with_dispatch_policies, Journal,
        LocalRecoveryDispatchPolicies, RecoverySecondRedeemDispatchStatus,
    };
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
    let unavailable = unavailable_electrum("purity", 1);
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("draft", 0, &json!({"stage":"draft"}), &[])
        .unwrap();
    let before = journal.load("draft").unwrap();
    let mut policies = LocalRecoveryDispatchPolicies {
        reveal: Some(serde_json::from_value(policy()).unwrap()),
        ..Default::default()
    };
    policies.reveal.as_mut().unwrap().max_redeem_fee_sat = 0;
    assert!(poll_durable_regtest_recovery_cycle_with_dispatch_policies(
        &mut journal,
        &assets,
        [&unavailable, &unavailable],
        1,
        &policies
    )
    .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    policies.reveal.as_mut().unwrap().max_redeem_fee_sat = 1000;
    let cycle = poll_durable_regtest_recovery_cycle_with_dispatch_policies(
        &mut journal,
        &assets,
        [&unavailable, &unavailable],
        1,
        &policies,
    )
    .unwrap();
    assert!(matches!(
        cycle.second_redeem_dispatches[0].status,
        RecoverySecondRedeemDispatchStatus::NotReady
    ));
    assert_eq!(journal.load("draft").unwrap(), before);
}

#[test]
fn local_reveal_policy_requires_bounded_explicit_risk_and_fee_budgets() {
    let good: LocalRevealDispatchPolicy = serde_json::from_value(policy()).unwrap();
    assert!(good.is_valid());
    for field in [
        "max_first_amount",
        "max_second_amount",
        "max_redeem_fee_sat",
        "first_fee_budget_sat",
        "second_fee_budget_sat",
    ] {
        for value in [0, 2_100_000_000_000_001u64] {
            let mut bad = policy();
            bad[field] = json!(value);
            assert!(!serde_json::from_value::<LocalRevealDispatchPolicy>(bad)
                .unwrap()
                .is_valid());
        }
    }
    for leg in ["first", "second"] {
        for field in ["min_confirmations", "confirmation_budget", "max_age"] {
            let mut bad = policy();
            bad["reveal"][leg][field] = json!(0);
            assert!(!serde_json::from_value::<LocalRevealDispatchPolicy>(bad)
                .unwrap()
                .is_valid());
        }
    }
    let mut bad = policy();
    bad["second_fee_budget_sat"] = json!(999);
    assert!(!serde_json::from_value::<LocalRevealDispatchPolicy>(bad)
        .unwrap()
        .is_valid());
    for path in [vec![], vec!["reveal"], vec!["reveal", "first"]] {
        let mut bad = policy();
        let mut target = &mut bad;
        for key in path {
            target = &mut target[key];
        }
        target["unexpected"] = json!(true);
        assert!(serde_json::from_value::<LocalRevealDispatchPolicy>(bad).is_err());
    }
}

#[test]
fn second_redeem_preparation_rejects_invalid_policy_and_unfunded_state_without_signing() {
    use purity_chain_backends::{ElectrumBackend, RegtestRuntimeProfile};
    use purity_swap::ApprovedAssetLimits;
    use purity_swap_runtime::{
        advance_recovered_regtest_second_redeem_with_quote,
        dispatch_queued_regtest_second_redeem_with_electrum, persist_signed_agreement_transcript,
        recover_signed_agreement_transcript, Journal, LocalSecondRedeemPreparationPolicy,
        RedeemDispatchStatus, StageFundingError,
    };
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let context = &vectors[0]["event"]["payload"]["context"];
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
    let trade = vectors[2]["event"]["payload"]["trade_id"].as_str().unwrap();
    let mut journal = Journal::memory().unwrap();
    journal.commit(trade, 0, &json!({}), &[]).unwrap();
    persist_signed_agreement_transcript(
        &mut journal,
        trade,
        [
            &vectors[0]["event"],
            &vectors[1]["event"],
            &vectors[2]["event"],
        ],
        &assets,
        purity_wire::VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let agreement = recover_signed_agreement_transcript(&journal, trade, &assets).unwrap();
    let backend = unavailable_electrum("purity", 1);
    let mut preparation: LocalSecondRedeemPreparationPolicy = serde_json::from_value(json!({
        "reveal_policy":policy(), "quote_policy":{"target_blocks":2,"max_fee_sat":1000,
        "min_net_amount_sat":546,"max_quote_age_seconds":30}
    }))
    .unwrap();
    assert!(preparation.is_valid());
    let profile = RegtestRuntimeProfile::parse(
        &serde_json::to_vec(&json!({
            "profile_version":"1","chain":"purity","network":"regtest","runtime_enabled":true,
            "decimals":"8","max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":"11".repeat(32),
                "genesis_hash":bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).block_hash()}
        }))
        .unwrap(),
    )
    .unwrap();
    let electrum = ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &profile).unwrap();
    let before = journal.load(trade).unwrap();
    preparation.quote_policy.max_quote_age_seconds = 31;
    assert!(matches!(
        advance_recovered_regtest_second_redeem_with_quote(
            &mut journal,
            &agreement,
            [&backend, &backend],
            &preparation,
            &[7; 32],
            |_, _, _| panic!("invalid policy must not sign")
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    assert_eq!(journal.load(trade).unwrap(), before);
    assert!(matches!(
        advance_recovered_regtest_second_redeem_with_quote(
            &mut journal,
            &agreement,
            [&electrum, &electrum],
            &preparation,
            &[7; 32],
            |_, _, _| panic!("invalid Electrum policy must not sign")
        ),
        Err(StageFundingError::LocalPolicy)
    ));
    preparation.quote_policy.max_quote_age_seconds = 30;
    assert!(matches!(
        advance_recovered_regtest_second_redeem_with_quote(
            &mut journal,
            &agreement,
            [&backend, &backend],
            &preparation,
            &[7; 32],
            |_, _, _| panic!("unfunded state must not sign")
        ),
        Err(StageFundingError::State)
    ));
    assert!(matches!(
        advance_recovered_regtest_second_redeem_with_quote(
            &mut journal,
            &agreement,
            [&electrum, &electrum],
            &preparation,
            &[7; 32],
            |_, _, _| panic!("unfunded Electrum state must not sign")
        ),
        Err(StageFundingError::State)
    ));
    assert_eq!(journal.load(trade).unwrap(), before);
    assert_eq!(journal.load(trade).unwrap(), before);
    assert_eq!(
        dispatch_queued_regtest_second_redeem_with_electrum(
            &mut journal,
            &agreement,
            [&electrum, &electrum],
            &preparation.reveal_policy,
            |_| panic!("no candidate to approve"),
        )
        .unwrap(),
        RedeemDispatchStatus::NoPending,
    );
}
