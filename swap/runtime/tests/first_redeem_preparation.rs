#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use bitcoin::{
    hashes::Hash,
    secp256k1::{Secp256k1, SecretKey},
    OutPoint, PublicKey, ScriptBuf, Txid, Witness,
};
use purity_chain_backends::{
    ElectrumBackend, FeeEstimate, FeeObservation, ObservationSource, RegtestRuntimeProfile,
    TipObservation,
};
use purity_swap::{ApprovedAssetLimits, Htlc};
use purity_swap_runtime::{
    advance_recovered_regtest_first_redeem_with_quote, persist_signed_agreement_transcript,
    prepare_regtest_first_redeem_with_electrum, quote_regtest_first_redeem_fee,
    recover_signed_agreement_transcript, FirstRedeemFeeQuoteRequest, Journal,
    LocalFirstRedeemFeeQuotePolicy, StageFundingError,
};
use purity_wire::VerifyTime;
use serde_json::{json, Value};

fn policy() -> LocalFirstRedeemFeeQuotePolicy {
    LocalFirstRedeemFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 1000,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    }
}

#[test]
fn first_redeem_quote_accounts_for_the_full_secret_witness_and_rejects_stale_quotes() {
    let secp = Secp256k1::new();
    let redeem = PublicKey::new(SecretKey::from_slice(&[1; 32]).unwrap().public_key(&secp));
    let refund = PublicKey::new(SecretKey::from_slice(&[2; 32]).unwrap().public_key(&secp));
    let htlc = Htlc::new([3; 32], redeem, refund, 1_800_000_000).unwrap();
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
            sat_per_kvb: 2000,
        }),
        tip: tip.clone(),
    };
    let outpoint = OutPoint::new(Txid::from_byte_array([4; 32]), 0);
    let destination = ScriptBuf::new_p2wpkh(&bitcoin::WPubkeyHash::from_byte_array([5; 20]));
    let request = FirstRedeemFeeQuoteRequest {
        observation: &quote,
        current_tip: &tip,
        htlc: &htlc,
        outpoint,
        amount_sat: 20_000,
        destination: &destination,
        policy: policy(),
        now_utc: 1_800_000_020,
    };
    let descendants = purity_chain_backends::MempoolPackageObservation {
        modified_descendant_fee_sat: 100,
        tip: tip.clone(),
        fee: purity_chain_backends::MempoolPackageFee {
            base_fee_sat: 100,
            descendant_fee_sat: 100,
            descendant_count: 1,
        },
    };
    let replacement = purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
        quote: request,
        previous_fee_sat: 100,
        min_fee_increment_sat: 50,
        package: &descendants,
    };
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(replacement)
            .unwrap()
            .is_some()
    );
    let mut local_priority = descendants.clone();
    local_priority.modified_descendant_fee_sat = 990;
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                package: &local_priority,
                ..replacement
            }
        )
        .is_err()
    );
    local_priority.modified_descendant_fee_sat = -10000;
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                package: &local_priority,
                ..replacement
            }
        )
        .unwrap()
        .is_some()
    );
    let later_package = purity_chain_backends::MempoolPackageObservation {
        tip: TipObservation {
            observed_at_utc: request.now_utc + 1,
            ..tip.clone()
        },
        ..descendants.clone()
    };
    let later_request = purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
        package: &later_package,
        ..replacement
    };
    assert!(matches!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(later_request),
        Err(StageFundingError::Backend)
    ));
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                quote: FirstRedeemFeeQuoteRequest {
                    now_utc: request.now_utc + 1,
                    ..request
                },
                ..later_request
            }
        )
        .unwrap()
        .is_some()
    );
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                min_fee_increment_sat: 999,
                ..replacement
            }
        )
        .is_err()
    );
    assert_eq!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                min_fee_increment_sat: 800,
                ..replacement
            }
        )
        .unwrap(),
        None
    );
    let pinned = purity_chain_backends::MempoolPackageObservation {
        fee: purity_chain_backends::MempoolPackageFee {
            descendant_fee_sat: 990,
            descendant_count: 2,
            ..descendants.fee.clone()
        },
        ..descendants.clone()
    };
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                package: &pinned,
                ..replacement
            }
        )
        .is_err()
    );
    let wrong_package = purity_chain_backends::MempoolPackageObservation {
        tip: TipObservation {
            mtp: tip.mtp + 1,
            ..tip.clone()
        },
        ..descendants.clone()
    };
    assert!(
        purity_swap_runtime::quote_regtest_first_redeem_replacement_fee(
            purity_swap_runtime::FirstRedeemReplacementFeeQuoteRequest {
                package: &wrong_package,
                ..replacement
            }
        )
        .is_err()
    );
    let fee = quote_regtest_first_redeem_fee(request).unwrap();
    let mut maximum = htlc
        .spend(outpoint, 20_000, destination.clone(), 1, false)
        .unwrap();
    maximum.input[0].witness = Witness::from_slice(&[
        vec![0; 73],
        vec![0; 32],
        vec![1],
        htlc.script().as_bytes().to_vec(),
    ]);
    assert_eq!(fee, ((maximum.vsize() as u64) * 2000).div_ceil(1000));
    let electrum_tip = TipObservation {
        source: ObservationSource::Electrum,
        ..tip.clone()
    };
    let electrum_quote = FeeObservation {
        tip: electrum_tip.clone(),
        ..quote.clone()
    };
    assert_eq!(
        quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
            observation: &electrum_quote,
            current_tip: &electrum_tip,
            ..request
        })
        .unwrap(),
        fee
    );
    assert!(matches!(
        quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
            observation: &electrum_quote,
            ..request
        }),
        Err(StageFundingError::Backend)
    ));
    assert!(quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
        now_utc: 1_800_000_041,
        ..request
    })
    .is_err());
    assert!(quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
        policy: LocalFirstRedeemFeeQuotePolicy {
            max_fee_sat: 1,
            ..policy()
        },
        ..request
    })
    .is_err());
    let missing = FeeObservation {
        estimate: None,
        ..quote.clone()
    };
    assert!(quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
        observation: &missing,
        ..request
    })
    .is_err());
    let wrong = FeeObservation {
        tip: TipObservation {
            tip_hash: "33".repeat(32),
            ..tip.clone()
        },
        ..quote.clone()
    };
    assert!(quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
        observation: &wrong,
        ..request
    })
    .is_err());
    let overflow = FeeObservation {
        estimate: Some(FeeEstimate {
            sat_per_kvb: u64::MAX,
            ..quote.estimate.clone().unwrap()
        }),
        tip: tip.clone(),
    };
    assert!(quote_regtest_first_redeem_fee(FirstRedeemFeeQuoteRequest {
        observation: &overflow,
        ..request
    })
    .is_err());
}

#[test]
fn invalid_policy_and_missing_participant_funding_never_call_signer() {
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
    let before = journal.load(trade).unwrap();
    for increment in [0, 1001] {
        assert!(matches!(
            purity_swap_runtime::reprice_recovered_regtest_first_redeem_with_quote(
                &mut journal,
                &agreement,
                &backend,
                purity_swap_runtime::LocalFirstRedeemReplacementQuotePolicy {
                    quote_policy: policy(),
                    min_fee_increment_sat: increment
                },
                |_, _, _| panic!("invalid replacement must not sign")
            ),
            Err(StageFundingError::LocalPolicy)
        ));
        assert_eq!(journal.load(trade).unwrap(), before);
    }
    assert!(
        purity_swap_runtime::reprice_recovered_regtest_first_redeem_with_quote(
            &mut journal,
            &agreement,
            &backend,
            purity_swap_runtime::LocalFirstRedeemReplacementQuotePolicy {
                quote_policy: policy(),
                min_fee_increment_sat: 50
            },
            |_, _, _| panic!("draft replacement must not sign")
        )
        .is_err()
    );
    assert_eq!(journal.load(trade).unwrap(), before);

    for invalid in [
        LocalFirstRedeemFeeQuotePolicy {
            target_blocks: 0,
            ..policy()
        },
        LocalFirstRedeemFeeQuotePolicy {
            max_quote_age_seconds: 31,
            ..policy()
        },
        LocalFirstRedeemFeeQuotePolicy {
            max_fee_sat: 0,
            ..policy()
        },
        LocalFirstRedeemFeeQuotePolicy {
            min_net_amount_sat: 0,
            ..policy()
        },
    ] {
        assert!(matches!(
            advance_recovered_regtest_first_redeem_with_quote(
                &mut journal,
                &agreement,
                &backend,
                invalid,
                |_, _, _| panic!("invalid policy must not sign")
            ),
            Err(StageFundingError::LocalPolicy)
        ));
        assert_eq!(journal.load(trade).unwrap(), before);
    }
    assert!(matches!(
        advance_recovered_regtest_first_redeem_with_quote(
            &mut journal,
            &agreement,
            &backend,
            policy(),
            |_, _, _| panic!("unfunded draft must not sign")
        ),
        Err(StageFundingError::State)
    ));
    let anchor = "11".repeat(32);
    let profile = RegtestRuntimeProfile::parse(
        &serde_json::to_vec(&json!({
            "profile_version":"1","chain":"purity","network":"regtest","runtime_enabled":true,
            "decimals":"8","max_money":"2100000000000000",
            "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
            "identity":{"anchor_height":"1","anchor_hash":anchor,
                "genesis_hash":bitcoin::blockdata::constants::genesis_block(bitcoin::Network::Regtest).block_hash()}
        }))
        .unwrap(),
    )
    .unwrap();
    let electrum = ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &profile).unwrap();
    for (policy, invalid) in [
        (policy(), false),
        (
            LocalFirstRedeemFeeQuotePolicy {
                target_blocks: 0,
                ..policy()
            },
            true,
        ),
    ] {
        let result = prepare_regtest_first_redeem_with_electrum(
            &mut journal,
            &agreement,
            &electrum,
            policy,
            |_, _, _| panic!("unfunded draft must not sign"),
        );
        if invalid {
            assert!(matches!(result, Err(StageFundingError::LocalPolicy)));
        } else {
            assert!(matches!(result, Err(StageFundingError::State)));
        }
        assert_eq!(journal.load(trade).unwrap(), before);
    }
    assert_eq!(journal.load(trade).unwrap(), before);
}

#[test]
fn unified_first_redeem_policy_is_validated_before_observation_and_drafts_do_not_sign() {
    let base_profile = "11".repeat(32);
    let quote_profile = "22".repeat(32);
    let assets = ApprovedAssetLimits {
        base_asset_profile: "base",
        quote_asset_profile: "quote",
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
    let mut policies = std::collections::BTreeMap::from([(
        "draft".into(),
        LocalFirstRedeemFeeQuotePolicy {
            target_blocks: 0,
            ..policy()
        },
    )]);
    let empty = std::collections::BTreeMap::new();
    let dispatch = purity_swap_runtime::LocalRecoveryDispatchPolicies::default();
    assert!(
        purity_swap_runtime::poll_durable_regtest_recovery_cycle_with_htlc_preparation(
            &mut journal,
            &assets,
            [&base, &quote],
            1,
            &dispatch,
            &empty,
            &empty,
            &policies,
            |_, _, _, _| panic!("invalid first redeem policy must not sign")
        )
        .is_err()
    );
    assert_eq!(journal.load("draft").unwrap(), before);
    policies.insert("draft".into(), policy());
    let cycle = purity_swap_runtime::poll_durable_regtest_recovery_cycle_with_htlc_preparation(
        &mut journal,
        &assets,
        [&base, &quote],
        1,
        &dispatch,
        &empty,
        &empty,
        &policies,
        |_, _, _, _| panic!("draft must not sign"),
    )
    .unwrap();
    assert!(matches!(
        cycle.first_redeems[0].status,
        purity_swap_runtime::RecoveryFirstRedeemStatus::NotReady
    ));
    assert_eq!(journal.load("draft").unwrap(), before);
}

#[test]
fn replacement_cycle_rejects_invalid_policy_before_effects_and_skips_drafts() {
    let base_profile = "11".repeat(32);
    let quote_profile = "22".repeat(32);
    let assets = ApprovedAssetLimits {
        base_asset_profile: "base",
        quote_asset_profile: "quote",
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
    let empty = std::collections::BTreeMap::new();
    let mut replacements = std::collections::BTreeMap::from([(
        "draft".into(),
        purity_swap_runtime::LocalFirstRedeemReplacementQuotePolicy {
            quote_policy: policy(),
            min_fee_increment_sat: 0,
        },
    )]);
    let dispatch = purity_swap_runtime::LocalRecoveryDispatchPolicies::default();
    let mut cycle = purity_swap_runtime::poll_durable_regtest_recovery_cycle(
        &mut journal,
        &assets,
        [&base, &quote],
        1,
    )
    .unwrap();
    assert!(cycle
        .reprice_first_redeems(
            &mut journal,
            &assets,
            [&base, &quote],
            &replacements,
            |_, _, _, _| panic!("invalid policy must not sign")
        )
        .is_err());
    assert_eq!(journal.load("draft").unwrap(), before);
    replacements.get_mut("draft").unwrap().min_fee_increment_sat = 100;
    cycle
        .reprice_first_redeems(
            &mut journal,
            &assets,
            [&base, &quote],
            &replacements,
            |_, _, _, _| panic!("draft must not sign"),
        )
        .unwrap();
    assert!(cycle.first_redeem_replacements.is_empty());
    replacements.get_mut("draft").unwrap().min_fee_increment_sat = 0;
    assert!(
        purity_swap_runtime::poll_durable_regtest_recovery_cycle_with_swap_preparation(
            &mut journal,
            &assets,
            [&base, &quote],
            1,
            &dispatch,
            &purity_swap_runtime::LocalSwapPreparationPolicies {
                refunds: &empty,
                refund_replacements: &empty,
                first_redeems: &std::collections::BTreeMap::new(),
                first_redeem_replacements: &replacements,
                second_redeem_replacements: &std::collections::BTreeMap::new(),
                second_redeems: &std::collections::BTreeMap::new(),
            },
            |_, _, _, _| panic!("invalid dispatch policy must not sign"),
            |_| panic!("invalid policy must not fetch secret"),
        )
        .is_err()
    );
    assert_eq!(journal.load("draft").unwrap(), before);
}
