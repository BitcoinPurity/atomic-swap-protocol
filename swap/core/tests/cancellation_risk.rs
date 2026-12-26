use bitcoin::{hashes::Hash, OutPoint, Txid};
use purity_swap::{
    evaluate_cancellation, CancellationEvidence, CancellationPolicy, SettlementChainRisk,
};

fn evidence() -> CancellationEvidence {
    CancellationEvidence {
        profile: [1; 32],
        tip: [2; 32],
        original_txid: [3; 32],
        cancel_txid: [4; 32],
        cancel_block: [5; 32],
        conflicting_inputs: vec![OutPoint::new(Txid::from_byte_array([6; 32]), 0)],
        confirmations: 2,
        chainwork_delta: {
            let mut w = [0; 32];
            w[31] = 10;
            w
        },
        recent_reorg_depth: 0,
        observed_utc: 100,
    }
}

#[test]
fn cancellation_risk_requires_positive_conflict_and_fresh_confirmed_work() {
    let policy = CancellationPolicy {
        chain: SettlementChainRisk {
            min_confirmations: 2,
            min_chainwork_delta: 10,
            max_recent_reorg_depth: 0,
            max_age: 10,
        },
        max_clock_uncertainty: 2,
    };
    let e = evidence();
    let reviewed = evaluate_cancellation(&policy, &e, 100, 102).unwrap();
    assert_eq!(reviewed.evidence, e);
    for mutation in 0..9 {
        let mut bad = e.clone();
        match mutation {
            0 => bad.conflicting_inputs.clear(),
            1 => bad.conflicting_inputs.push(bad.conflicting_inputs[0]),
            2 => bad.cancel_txid = bad.original_txid,
            3 => bad.cancel_block = [0; 32],
            4 => bad.confirmations = 1,
            5 => bad.chainwork_delta = [0; 32],
            6 => bad.recent_reorg_depth = 1,
            7 => bad.observed_utc = 103,
            _ => bad.observed_utc = 91,
        }
        assert!(
            evaluate_cancellation(&policy, &bad, 100, 102).is_err(),
            "mutation {mutation}"
        );
    }
    assert!(evaluate_cancellation(&policy, &e, 101, 100).is_err());
    assert!(evaluate_cancellation(&policy, &e, 100, 103).is_err());
    let mut invalid = policy.clone();
    invalid.chain.min_confirmations = 0;
    assert!(evaluate_cancellation(&invalid, &e, 100, 102).is_err());
    invalid = policy.clone();
    invalid.chain.max_age = 0;
    assert!(evaluate_cancellation(&invalid, &e, 100, 102).is_err());
}

#[test]
fn cancellation_risk_uses_full_width_work_and_checked_clock_interval() {
    let mut e = evidence();
    e.chainwork_delta = [1; 32];
    let policy = CancellationPolicy {
        chain: SettlementChainRisk {
            min_confirmations: 1,
            min_chainwork_delta: u128::MAX,
            max_recent_reorg_depth: 0,
            max_age: 1,
        },
        max_clock_uncertainty: 0,
    };
    assert!(evaluate_cancellation(&policy, &e, 100, 100).is_ok());
    assert!(evaluate_cancellation(&policy, &e, u64::MAX, u64::MAX).is_err());
    for field in ["profile", "tip", "original", "cancel"] {
        let mut bad = e.clone();
        match field {
            "profile" => bad.profile = [0; 32],
            "tip" => bad.tip = [0; 32],
            "original" => bad.original_txid = [0; 32],
            _ => bad.cancel_txid = [0; 32],
        }
        assert!(evaluate_cancellation(&policy, &bad, 100, 100).is_err());
    }
}
