#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use purity_chain_backends::ElectrumBackend;
use purity_swap::{ApprovedAssetLimits, SignedAgreement};
use purity_swap_runtime::{
    persist_signed_agreement_transcript, recover_signed_agreement_transcript,
    reprice_recovered_regtest_second_redeem_with_quote, Journal, LocalFirstRedeemFeeQuotePolicy,
    LocalSecondRedeemReplacementQuotePolicy, StageFundingError,
};
use purity_wire::VerifyTime;
use serde_json::{json, Value};

fn draft() -> (Journal, SignedAgreement, ElectrumBackend) {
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
        VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let agreement = recover_signed_agreement_transcript(&journal, trade, &assets).unwrap();
    let backend = unavailable_electrum("purity", 1);
    (journal, agreement, backend)
}

fn policy() -> LocalSecondRedeemReplacementQuotePolicy {
    LocalSecondRedeemReplacementQuotePolicy {
        quote_policy: LocalFirstRedeemFeeQuotePolicy {
            target_blocks: 2,
            max_fee_sat: 1000,
            min_net_amount_sat: 546,
            max_quote_age_seconds: 30,
        },
        min_fee_increment_sat: 100,
    }
}

#[test]
fn invalid_second_redeem_replacement_policy_never_queries_or_signs() {
    let (mut journal, agreement, backend) = draft();
    let before = journal.load(agreement.validated().trade_id()).unwrap();
    for increment in [0, 1001] {
        assert!(matches!(
            reprice_recovered_regtest_second_redeem_with_quote(
                &mut journal,
                &agreement,
                &backend,
                LocalSecondRedeemReplacementQuotePolicy {
                    min_fee_increment_sat: increment,
                    ..policy()
                },
                |_, _, _| panic!("invalid policy must not sign")
            ),
            Err(StageFundingError::LocalPolicy)
        ));
        assert_eq!(
            journal.load(agreement.validated().trade_id()).unwrap(),
            before
        );
    }
}

#[test]
fn private_or_unfunded_second_redeem_cannot_create_a_replacement() {
    let (mut journal, agreement, backend) = draft();
    let before = journal.load(agreement.validated().trade_id()).unwrap();
    assert!(matches!(
        reprice_recovered_regtest_second_redeem_with_quote(
            &mut journal,
            &agreement,
            &backend,
            policy(),
            |_, _, _| panic!("unfunded trade must not sign")
        ),
        Err(StageFundingError::State)
    ));
    assert_eq!(
        journal.load(agreement.validated().trade_id()).unwrap(),
        before
    );
}

#[test]
fn second_replacement_cycle_rejects_invalid_policy_before_any_effect() {
    use purity_swap_runtime::{
        poll_durable_regtest_queued_second_redeems_with_replacements,
        poll_durable_regtest_recovery_cycle, Error,
    };
    use std::collections::BTreeMap;
    let (mut journal, agreement, backend) = draft();
    let context = &agreement.validated().terms()["context"];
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
    let before = journal.load(agreement.validated().trade_id()).unwrap();
    let mut policies = BTreeMap::new();
    policies.insert(
        agreement.validated().trade_id().to_owned(),
        LocalSecondRedeemReplacementQuotePolicy {
            min_fee_increment_sat: 0,
            ..policy()
        },
    );
    assert!(matches!(
        poll_durable_regtest_queued_second_redeems_with_replacements(
            &mut journal,
            &assets,
            [&backend, &backend],
            None,
            &policies
        ),
        Err(Error::Conflict)
    ));
    let preparation = purity_swap_runtime::LocalSwapPreparationPolicies {
        refunds: &BTreeMap::new(),
        refund_replacements: &BTreeMap::new(),
        first_redeems: &BTreeMap::new(),
        first_redeem_replacements: &BTreeMap::new(),
        second_redeem_replacements: &policies,
        second_redeems: &BTreeMap::new(),
    };
    assert!(matches!(
        purity_swap_runtime::poll_durable_regtest_recovery_cycle_with_swap_preparation(
            &mut journal,
            &assets,
            [&backend, &backend],
            128,
            &purity_swap_runtime::LocalRecoveryDispatchPolicies::default(),
            &preparation,
            |_, _, _, _| panic!("invalid policy must not sign"),
            |_| panic!("replacement must not request a secret"),
        ),
        Err(Error::Conflict)
    ));
    let mut cycle =
        poll_durable_regtest_recovery_cycle(&mut journal, &assets, [&backend, &backend], 128)
            .unwrap();
    assert!(matches!(
        cycle.reprice_second_redeems(
            &mut journal,
            &assets,
            [&backend, &backend],
            &policies,
            |_, _, _, _| panic!("invalid policy must not sign")
        ),
        Err(Error::Conflict)
    ));
    policies
        .get_mut(agreement.validated().trade_id())
        .unwrap()
        .min_fee_increment_sat = 100;
    cycle
        .reprice_second_redeems(
            &mut journal,
            &assets,
            [&backend, &backend],
            &policies,
            |_, _, _, _| panic!("draft must not sign"),
        )
        .unwrap();
    assert!(cycle.second_redeem_replacements.is_empty());
    assert_eq!(
        journal.load(agreement.validated().trade_id()).unwrap(),
        before
    );
}
