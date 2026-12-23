#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    advance_recovered_regtest_refund_with_quote, persist_signed_agreement_transcript,
    poll_durable_regtest_recovery_cycle_with_refund_preparation,
    poll_durable_regtest_recovery_cycle_with_refund_signing, recover_signed_agreement_transcript,
    reprice_recovered_regtest_refund_with_quote, Journal, LocalRecoveryDispatchPolicies,
    LocalRefundFeeQuotePolicy, StageFundingError,
};
use purity_wire::VerifyTime;
use serde_json::{json, Value};

#[test]
fn invalid_quote_policy_and_unfunded_state_never_call_signer_or_change_journal() {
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
    let trade_id = vectors[2]["event"]["payload"]["trade_id"].as_str().unwrap();
    let mut journal = Journal::memory().unwrap();
    journal.commit(trade_id, 0, &json!({}), &[]).unwrap();
    persist_signed_agreement_transcript(
        &mut journal,
        trade_id,
        [
            &vectors[0]["event"],
            &vectors[1]["event"],
            &vectors[2]["event"],
        ],
        &assets,
        VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let agreement = recover_signed_agreement_transcript(&journal, trade_id, &assets).unwrap();
    let backend = unavailable_electrum("purity", 1);
    let policy = LocalRefundFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 1000,
        min_fee_increment_sat: 100,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    };
    let before = journal.load(trade_id).unwrap();
    for invalid in [
        LocalRefundFeeQuotePolicy {
            target_blocks: 0,
            ..policy
        },
        LocalRefundFeeQuotePolicy {
            max_fee_sat: 0,
            ..policy
        },
        LocalRefundFeeQuotePolicy {
            max_fee_sat: 2_100_000_000_000_001,
            ..policy
        },
        LocalRefundFeeQuotePolicy {
            min_net_amount_sat: 0,
            ..policy
        },
        LocalRefundFeeQuotePolicy {
            min_fee_increment_sat: 1001,
            ..policy
        },
        LocalRefundFeeQuotePolicy {
            max_quote_age_seconds: 0,
            ..policy
        },
        LocalRefundFeeQuotePolicy {
            max_quote_age_seconds: 31,
            ..policy
        },
    ] {
        assert!(matches!(
            advance_recovered_regtest_refund_with_quote(
                &mut journal,
                &agreement,
                &backend,
                invalid,
                |_, _, _| panic!("invalid policy must not reach signer")
            ),
            Err(StageFundingError::LocalPolicy)
        ));
        assert_eq!(journal.load(trade_id).unwrap(), before);
    }
    assert!(matches!(
        advance_recovered_regtest_refund_with_quote(
            &mut journal,
            &agreement,
            &backend,
            policy,
            |_, _, _| panic!("unfunded draft must not reach signer")
        ),
        Err(StageFundingError::State)
    ));
    assert_eq!(journal.load(trade_id).unwrap(), before);
    for increment in [0, 100] {
        let result = reprice_recovered_regtest_refund_with_quote(
            &mut journal,
            &agreement,
            &backend,
            LocalRefundFeeQuotePolicy {
                min_fee_increment_sat: increment,
                ..policy
            },
            |_, _, _| panic!("no candidate must not reach replacement signer"),
        );
        assert!(matches!(
            (increment, result),
            (0, Err(StageFundingError::LocalPolicy)) | (100, Err(StageFundingError::State))
        ));
        assert_eq!(journal.load(trade_id).unwrap(), before);
    }
}

#[test]
fn unified_refund_policy_rejects_invalid_authorization_before_observation() {
    let base_profile = "11".repeat(32);
    let quote_profile = "22".repeat(32);
    let assets = ApprovedAssetLimits {
        base_asset_profile: "base-asset",
        quote_asset_profile: "quote-asset",
        base_chain_profile: &base_profile,
        quote_chain_profile: &quote_profile,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let base = unavailable_electrum("purity", 1);
    let quote = unavailable_electrum("bitcoin", 2);
    let mut journal = Journal::memory().unwrap();
    journal.commit("draft", 0, &json!({}), &[]).unwrap();
    let before = journal.load("draft").unwrap();
    let policies = std::collections::BTreeMap::from([(
        "draft".into(),
        LocalRefundFeeQuotePolicy {
            target_blocks: 0,
            max_fee_sat: 1000,
            min_fee_increment_sat: 1,
            min_net_amount_sat: 546,
            max_quote_age_seconds: 30,
        },
    )]);
    let dispatch = LocalRecoveryDispatchPolicies {
        funding: None,
        cpfp: None,
        reveal: None,
    };
    assert!(poll_durable_regtest_recovery_cycle_with_refund_preparation(
        &mut journal,
        &assets,
        [&base, &quote],
        1,
        &dispatch,
        &policies,
        |_, _, _, _| panic!("invalid authorization must not sign"),
    )
    .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    let replacement_policies = std::collections::BTreeMap::from([(
        "draft".into(),
        LocalRefundFeeQuotePolicy {
            target_blocks: 2,
            min_fee_increment_sat: 0,
            ..*policies.get("draft").unwrap()
        },
    )]);
    assert!(poll_durable_regtest_recovery_cycle_with_refund_signing(
        &mut journal,
        &assets,
        [&base, &quote],
        1,
        &dispatch,
        &std::collections::BTreeMap::new(),
        &replacement_policies,
        |_, _, _, _| panic!("invalid replacement authorization must not sign"),
    )
    .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    let cycle = poll_durable_regtest_recovery_cycle_with_refund_preparation(
        &mut journal,
        &assets,
        [&base, &quote],
        1,
        &dispatch,
        &std::collections::BTreeMap::new(),
        |_, _, _, _| panic!("default must not sign"),
    )
    .unwrap();
    assert_eq!(cycle.refunds.len(), 1);
    assert!(matches!(
        cycle.refunds[0].status,
        purity_swap_runtime::RecoveryRefundStatus::NotReady
    ));
    assert_eq!(journal.load("draft").unwrap(), before);
}
