use purity_swap::{
    evaluate_reveal, evaluate_settlement, ChainEvidence, ChainRisk, RevealPolicy,
    SettlementChainEvidence, SettlementChainRisk, SettlementOutcome, SettlementPolicy,
};
fn risk() -> ChainRisk {
    ChainRisk {
        min_confirmations: 2,
        min_chainwork_delta: 5,
        mtp_advance: 20,
        mtp_lag: 20,
        confirmation_budget: 30,
        observation_budget: 10,
        reorg_margin: 20,
        fee_bump_margin: 10,
        max_age: 5,
        require_mempool: true,
        require_replacement: true,
    }
}
fn evidence(id: u8, t: u64) -> ChainEvidence {
    ChainEvidence {
        profile: [id; 32],
        tip: [id + 1; 32],
        funding_txid: [id + 2; 32],
        funding_vout: 0,
        observed_utc: 100,
        mtp: 100,
        refund_locktime: t,
        confirmations: 2,
        chainwork_delta: 5,
        unspent: true,
        mempool: true,
        replacement_reliable: true,
        fee_reserve_sufficient: true,
    }
}
#[test]
fn signed_reveal_floors_reject_missing_profiles_noncanonical_work_and_capability_downgrades() {
    use purity_swap::check_signed_reveal_chain_risk;
    use serde_json::json;
    let terms = json!({"risk":{"chains":[{"chain_profile":"chain-a","min_confirmations":"2",
        "min_chainwork_delta":"5","mtp_advance_seconds":"20","mtp_lag_seconds":"20",
        "confirmation_budget_seconds":"30","observation_budget_seconds":"10",
        "reorg_margin_seconds":"20","fee_bump_margin_seconds":"10",
        "required_observation":"mempool","require_replacement":true}]}});
    assert!(check_signed_reveal_chain_risk(&terms, "chain-a", &risk()).is_ok());
    assert!(check_signed_reveal_chain_risk(&terms, "chain-b", &risk()).is_err());
    let mut weaker = risk();
    weaker.min_chainwork_delta = 4;
    assert!(check_signed_reveal_chain_risk(&terms, "chain-a", &weaker).is_err());
    weaker = risk();
    weaker.require_mempool = false;
    assert!(check_signed_reveal_chain_risk(&terms, "chain-a", &weaker).is_err());
    weaker = risk();
    weaker.require_replacement = false;
    assert!(check_signed_reveal_chain_risk(&terms, "chain-a", &weaker).is_err());
    for value in [json!(5), json!("05"), json!("18446744073709551616")] {
        let mut wrong = terms.clone();
        wrong["risk"]["chains"][0]["min_chainwork_delta"] = value;
        assert!(check_signed_reveal_chain_risk(&wrong, "chain-a", &risk()).is_err());
    }
}
#[test]
fn reveal_budget_accounts_for_mtp_observation_rbf_and_freshness() {
    let p = RevealPolicy {
        first: risk(),
        second: risk(),
        latest_reveal: 120,
        max_clock_uncertainty: 2,
    };
    let a = evidence(1, 500);
    let b = evidence(5, 300);
    let proof = evaluate_reveal(&p, &a, &b, 100, 101).unwrap();
    assert_eq!(proof.first_tip, a.tip);
    let mut bad = b.clone();
    bad.mempool = false;
    assert!(evaluate_reveal(&p, &a, &bad, 100, 101).is_err());
    bad = b.clone();
    bad.replacement_reliable = false;
    assert!(evaluate_reveal(&p, &a, &bad, 100, 101).is_err());
    bad = b.clone();
    bad.mtp = 299;
    assert!(evaluate_reveal(&p, &a, &bad, 100, 101).is_err());
    assert!(evaluate_reveal(&p, &a, &b, 107, 108).is_err());
    assert!(evaluate_reveal(&p, &a, &b, 100, 110).is_err());
}

#[test]
fn local_work_minimum_can_require_several_mainnet_blocks() {
    let block = 1u128 << 78;
    let mut chain = risk();
    chain.min_chainwork_delta = 3 * block;
    let policy = RevealPolicy {
        first: chain.clone(),
        second: chain,
        latest_reveal: 120,
        max_clock_uncertainty: 2,
    };
    let mut first = evidence(1, 500);
    let mut second = evidence(5, 300);
    first.chainwork_delta = 3 * block;
    second.chainwork_delta = 3 * block;
    assert!(evaluate_reveal(&policy, &first, &second, 100, 101).is_ok());
    second.chainwork_delta = block;
    assert!(evaluate_reveal(&policy, &first, &second, 100, 101).is_err());

    let chain = SettlementChainRisk {
        min_confirmations: 7,
        min_chainwork_delta: 3 * block,
        max_recent_reorg_depth: 1,
        max_age: 5,
    };
    let policy = SettlementPolicy {
        first: chain.clone(),
        second: chain,
        max_clock_uncertainty: 2,
    };
    let mut first = settlement_evidence(1, false);
    let mut second = settlement_evidence(5, false);
    first.chainwork_delta[16..].copy_from_slice(&(3 * block).to_be_bytes());
    second.chainwork_delta = first.chainwork_delta;
    assert!(evaluate_settlement(&policy, &first, &second, 100, 101).is_ok());
    second.chainwork_delta[16..].copy_from_slice(&block.to_be_bytes());
    assert!(evaluate_settlement(&policy, &first, &second, 100, 101).is_err());
}

fn settlement_evidence(id: u8, refund: bool) -> SettlementChainEvidence {
    let mut chainwork_delta = [0u8; 32];
    chainwork_delta[31] = 100;
    SettlementChainEvidence {
        profile: [id; 32],
        tip: [id + 1; 32],
        funding_txid: [id + 2; 32],
        funding_vout: 0,
        spending_txid: [id + 3; 32],
        spending_block: [id + 4; 32],
        refund,
        confirmations: 8,
        chainwork_delta,
        recent_reorg_depth: 0,
        observed_utc: 100,
    }
}

#[test]
fn settlement_review_requires_same_branch_and_both_chain_risk_floors() {
    let chain = SettlementChainRisk {
        min_confirmations: 7,
        min_chainwork_delta: 80,
        max_recent_reorg_depth: 1,
        max_age: 5,
    };
    let policy = SettlementPolicy {
        first: chain.clone(),
        second: chain,
        max_clock_uncertainty: 2,
    };
    let first = settlement_evidence(1, false);
    let second = settlement_evidence(5, false);
    let review = evaluate_settlement(&policy, &first, &second, 100, 101).unwrap();
    assert_eq!(review.outcome, SettlementOutcome::Redeemed);
    assert_eq!(review.first.spending_txid, first.spending_txid);
    assert_eq!(review.second.tip, second.tip);

    let mut changed = second.clone();
    changed.refund = true;
    assert!(evaluate_settlement(&policy, &first, &changed, 100, 101).is_err());
    changed = second.clone();
    changed.confirmations = 6;
    assert!(evaluate_settlement(&policy, &first, &changed, 100, 101).is_err());
    changed = second.clone();
    changed.chainwork_delta[31] = 79;
    assert!(evaluate_settlement(&policy, &first, &changed, 100, 101).is_err());
    changed = second.clone();
    changed.recent_reorg_depth = 2;
    assert!(evaluate_settlement(&policy, &first, &changed, 100, 101).is_err());
    changed = second.clone();
    changed.observed_utc = 95;
    assert!(evaluate_settlement(&policy, &first, &changed, 100, 101).is_err());
    assert!(evaluate_settlement(&policy, &first, &second, 100, 103).is_err());
    assert!(evaluate_settlement(&policy, &first, &second, 106, 106).is_err());

    let refunded = evaluate_settlement(
        &policy,
        &settlement_evidence(1, true),
        &settlement_evidence(5, true),
        100,
        101,
    )
    .unwrap();
    assert_eq!(refunded.outcome, SettlementOutcome::Refunded);
}
