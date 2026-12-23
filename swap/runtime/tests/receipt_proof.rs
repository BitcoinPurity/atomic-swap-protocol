#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;

use bitcoin::{
    absolute, hashes::Hash, transaction, Amount, BlockHash, OutPoint, ScriptBuf, Sequence,
    Transaction, TxIn, TxOut, Witness,
};
use purity_chain_backends::{
    ObservationSource, TipObservation, TransactionLocation, TransactionObservation,
};
use purity_swap::{
    validate_signed_agreement, ApprovedAssetLimits, SettlementChainRisk, SettlementPolicy,
    SignedAgreement,
};
use purity_swap_runtime::{verify_regtest_receipt, RegtestReceiptLegProof, RegtestReceiptRequest};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

struct Leg {
    funding: TransactionObservation,
    redeem: TransactionObservation,
    redeem_block_mtp: u64,
}
fn leg(term: &purity_swap::ValidatedLeg, key: u8, refund: bool, fee: u64) -> Leg {
    let funding = Transaction {
        version: transaction::Version::TWO,
        lock_time: absolute::LockTime::ZERO,
        input: vec![TxIn {
            previous_output: OutPoint::new(bitcoin::Txid::from_byte_array([key; 32]), 0),
            script_sig: ScriptBuf::new(),
            sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
            witness: Witness::new(),
        }],
        output: vec![TxOut {
            value: Amount::from_sat(term.amount),
            script_pubkey: term.htlc.script_pubkey(),
        }],
    };
    let outpoint = OutPoint::new(funding.compute_txid(), 0);
    let mut redeem = term
        .htlc
        .spend(
            outpoint,
            term.amount,
            if refund {
                term.refund_script.clone()
            } else {
                term.payout_script.clone()
            },
            fee,
            refund,
        )
        .unwrap();
    let mut secret_key = [0; 32];
    secret_key[31] = key;
    let sig =
        bitcoin::ecdsa::Signature::sighash_all(bitcoin::secp256k1::Secp256k1::new().sign_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(
                term.htlc.sighash(&redeem, term.amount).unwrap(),
            ),
            &bitcoin::secp256k1::SecretKey::from_slice(&secret_key).unwrap(),
        ));
    redeem.input[0].witness = if refund {
        Witness::from_slice(&[sig.to_vec(), vec![], term.htlc.script().into_bytes()])
    } else {
        Witness::from_slice(&[
            sig.to_vec(),
            vec![7; 32],
            vec![1],
            term.htlc.script().into_bytes(),
        ])
    };
    let tip = TipObservation {
        profile: term.chain_profile.clone(),
        tip_hash: BlockHash::from_byte_array([key.wrapping_add(12); 32]).to_string(),
        height: 12,
        mtp: 1_800_000_000 - 6 * 600,
        block_time: 1_800_000_000,
        chainwork: format!("{:064x}", 26),
        observed_at_utc: 1_800_000_001,
        source: ObservationSource::Electrum,
    };
    Leg {
        funding: TransactionObservation {
            transaction: funding,
            location: TransactionLocation::Confirmed {
                block: BlockHash::from_byte_array([key.wrapping_add(1); 32]),
                confirmations: 12,
            },
            tip: tip.clone(),
        },
        redeem: TransactionObservation {
            transaction: redeem,
            location: TransactionLocation::Confirmed {
                block: BlockHash::from_byte_array([key.wrapping_add(2); 32]),
                confirmations: 11,
            },
            tip,
        },
        redeem_block_mtp: 1_800_000_000 - 11 * 600,
    }
}
impl Leg {
    fn proof(&self) -> RegtestReceiptLegProof<'_> {
        RegtestReceiptLegProof {
            funding: &self.funding,
            redeem: &self.redeem,
            funding_height: 1,
            redeem_height: 2,
            redeem_block_mtp: self.redeem_block_mtp,
            funding_vout: 0,
        }
    }
}
#[test]
fn receipt_rejects_legacy_local_chain_evidence() {
    let (order, agreement, mut first, second, policy) = fixture();
    first.funding.tip.source = ObservationSource::LocalCoreRpc;
    first.redeem.tip.source = ObservationSource::LocalCoreRpc;
    assert!(verify_regtest_receipt(&RegtestReceiptRequest {
        agreement: &agreement,
        order: &order,
        first: first.proof(),
        second: second.proof(),
        policy: &policy,
        recent_reorg_depth: [0, 0],
        utc_lower: 1_800_000_001,
        utc_upper: 1_800_000_001,
    })
    .is_err());
}
fn fixture() -> (VerifiedEvent, SignedAgreement, Leg, Leg, SettlementPolicy) {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let verify = |i: usize| {
        purity_wire::verify(
            &purity_wire::canonical(&events[i]["event"]).unwrap(),
            VerifyTime {
                now: 1_800_000_001,
                future_tolerance: 0,
            },
        )
        .unwrap()
    };
    let order = verify(0);
    let context = &order.value()["payload"]["context"];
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
    let agreement = validate_signed_agreement(&order, &verify(1), &verify(2), &assets).unwrap();
    let terms = agreement.validated();
    let first_key = (30..=33)
        .find(|n| {
            let mut k = [0; 32];
            k[31] = *n;
            let s = bitcoin::secp256k1::SecretKey::from_slice(&k).unwrap();
            bitcoin::PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
                &bitcoin::secp256k1::Secp256k1::new(),
                &s,
            ))
            .to_string()
                == terms.terms()["first"]["redeem_pubkey"].as_str().unwrap()
        })
        .unwrap();
    let first = leg(terms.first(), first_key, false, 500);
    let second = leg(terms.second(), 11, false, 500);
    let risk = SettlementChainRisk {
        min_confirmations: 3,
        min_chainwork_delta: 6,
        max_recent_reorg_depth: 0,
        max_age: 30,
    };
    (
        order,
        agreement,
        first,
        second,
        SettlementPolicy {
            first: risk.clone(),
            second: risk,
            max_clock_uncertainty: 0,
        },
    )
}
#[test]
fn receipts_bind_confirmed_redeems_and_inclusion_block_mtp() {
    let (order, agreement, first, second, policy) = fixture();
    let receipt = verify_regtest_receipt(&RegtestReceiptRequest {
        agreement: &agreement,
        order: &order,
        first: first.proof(),
        second: second.proof(),
        policy: &policy,
        recent_reorg_depth: [0, 0],
        utc_lower: 1_800_000_001,
        utc_upper: 1_800_000_001,
    })
    .unwrap();
    let body = receipt.body();
    assert_eq!(
        body["first"]["redeem_txid"],
        first.redeem.transaction.compute_txid().to_string()
    );
    assert_eq!(
        body["first"]["block_mtp"],
        first.redeem_block_mtp.to_string()
    );
    assert_ne!(body["first"]["block_mtp"], first.redeem.tip.mtp.to_string());
    assert_eq!(
        receipt.receipt_id(),
        purity_wire::digest("Purity/Receipt/v1", body).unwrap()
    );
}
#[test]
fn no_receipt_for_mempool_refund_wrong_chain_or_stale_evidence() {
    for case in 0..7 {
        let (order, agreement, mut first, second, policy) = fixture();
        match case {
            0 => first.redeem.location = TransactionLocation::Mempool,
            1 => first = leg(agreement.validated().first(), 12, true, 500),
            2 => first.redeem.tip.profile = second.redeem.tip.profile.clone(),
            3 => {
                let key = (30..=33)
                    .find(|n| {
                        let mut k = [0; 32];
                        k[31] = *n;
                        bitcoin::PublicKey::new(bitcoin::secp256k1::PublicKey::from_secret_key(
                            &bitcoin::secp256k1::Secp256k1::new(),
                            &bitcoin::secp256k1::SecretKey::from_slice(&k).unwrap(),
                        ))
                        .to_string()
                            == agreement.validated().terms()["first"]["redeem_pubkey"]
                                .as_str()
                                .unwrap()
                    })
                    .unwrap();
                first = leg(agreement.validated().first(), key, false, 1001);
            }
            4 => first.funding.location = first.redeem.location.clone(),
            5 => first.redeem_block_mtp = first.redeem.tip.mtp + 1,
            _ => first.redeem.tip.observed_at_utc -= 1,
        }
        assert!(verify_regtest_receipt(&RegtestReceiptRequest {
            agreement: &agreement,
            order: &order,
            first: first.proof(),
            second: second.proof(),
            policy: &policy,
            recent_reorg_depth: [0, 0],
            utc_lower: 1_800_000_001,
            utc_upper: 1_800_000_001
        })
        .is_err());
    }
    let (order, agreement, first, second, policy) = fixture();
    assert!(verify_regtest_receipt(&RegtestReceiptRequest {
        agreement: &agreement,
        order: &order,
        first: first.proof(),
        second: second.proof(),
        policy: &policy,
        recent_reorg_depth: [0, 0],
        utc_lower: 1_800_000_032,
        utc_upper: 1_800_000_032
    })
    .is_err());
}

#[test]
fn valid_dual_signatures_cannot_assert_another_settlement() {
    let (order, agreement, first, second, policy) = fixture();
    let verified = verify_regtest_receipt(&RegtestReceiptRequest {
        agreement: &agreement,
        order: &order,
        first: first.proof(),
        second: second.proof(),
        policy: &policy,
        recent_reorg_depth: [0, 0],
        utc_lower: 1_800_000_001,
        utc_upper: 1_800_000_001,
    })
    .unwrap();
    let sign = |body: &Value, key: u8| {
        let mut secret = [0; 32];
        secret[31] = key;
        let pair = bitcoin::secp256k1::Keypair::from_seckey_slice(
            &bitcoin::secp256k1::Secp256k1::new(),
            &secret,
        )
        .unwrap();
        purity_wire::sign(json!({"protocol":"purity-order","protocol_version":"1","message_type":"TRADE_RECEIPT",
            "network_context":order.value()["network_context"],"author_pubkey":pair.x_only_public_key().0.to_string(),
            "created_at":"1800000001","expires_at":"1800000300","nonce":format!("{:064x}",key),"extensions":[],
            "payload":{"receipt_id":purity_wire::digest("Purity/Receipt/v1",body).unwrap(),"receipt_body":body}}),
            &secret,&[0;32],VerifyTime {now:1_800_000_001,future_tolerance:0}).unwrap()
    };
    let maker = sign(verified.body(), 1);
    let taker = sign(verified.body(), 2);
    verified.validate_pair(&maker, &taker).unwrap();
    assert!(verified.validate_pair(&maker, &maker).is_err());
    let mut other = verified.body().clone();
    let mut key = [0; 32];
    key[31] = 3;
    other["taker_pubkey"] =
        bitcoin::secp256k1::Keypair::from_seckey_slice(&bitcoin::secp256k1::Secp256k1::new(), &key)
            .unwrap()
            .x_only_public_key()
            .0
            .to_string()
            .into();
    assert!(verified
        .validate_pair(&sign(&other, 1), &sign(&other, 3))
        .is_err());
    for field in ["redeem_txid", "funding_txid", "block_hash"] {
        let mut forged = verified.body().clone();
        forged["first"][field] = "11".repeat(32).into();
        assert!(verified
            .validate_pair(&sign(&forged, 1), &sign(&forged, 2))
            .is_err());
    }
}

#[test]
fn signed_risk_floors_and_local_confirmation_work_policy_are_required() {
    for case in 0..4 {
        let (order, agreement, first, second, mut policy) = fixture();
        match case {
            0 => policy.first.min_confirmations = 0,
            1 => policy.first.min_confirmations = 12,
            2 => policy.second.min_chainwork_delta = 23,
            _ => policy.max_clock_uncertainty = 0,
        }
        assert!(verify_regtest_receipt(&RegtestReceiptRequest {
            agreement: &agreement,
            order: &order,
            first: first.proof(),
            second: second.proof(),
            policy: &policy,
            recent_reorg_depth: [0, 0],
            utc_lower: 1_800_000_001,
            utc_upper: if case == 3 {
                1_800_000_002
            } else {
                1_800_000_001
            }
        })
        .is_err());
    }
}

#[test]
fn live_receipt_rejects_wrong_electrum_profile_without_consent_or_mutation() {
    let (order, agreement, first, second, policy) = fixture();
    let directory = tempfile::tempdir().unwrap();
    let mut journal = purity_swap_runtime::Journal::create_guarded(
        &directory.path().join("journal.sqlite"),
        &[41; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(
            &directory.path().join("checkpoint.sqlite"),
        )
        .unwrap(),
    )
    .unwrap();
    let backend = unavailable_electrum("purity", 1);
    let request = purity_swap_runtime::RegtestSettlementReviewRequest {
        agreement: &agreement,
        first_outpoint: OutPoint::new(first.funding.transaction.compute_txid(), 0),
        second_outpoint: OutPoint::new(second.funding.transaction.compute_txid(), 0),
        first_backend: &backend,
        second_backend: &backend,
        policy: &policy,
        recent_reorg_depth: [0, 0],
        clock_uncertainty_seconds: 0,
    };
    assert!(matches!(
        purity_swap_runtime::review_public_trade_receipt_pair(&request, &order, &mut journal),
        Err(purity_swap_runtime::StageFundingError::State)
    ));
    let result = purity_swap_runtime::observe_regtest_receipt(&request, &order, &mut journal);
    assert!(matches!(
        result,
        Err(purity_swap_runtime::StageFundingError::Backend)
    ));
    for (key, ttl) in [
        ([0; 32], 300),
        ([1; 32], 0),
        ([1; 32], 3601),
        ([1; 32], 300),
    ] {
        let mut calls = 0;
        assert!(purity_swap_runtime::prepare_local_receipt_proposal(
            &request,
            &order,
            &mut journal,
            &key,
            ttl,
            |_| {
                calls += 1;
                true
            }
        )
        .is_err());
        assert_eq!(calls, 0);
    }
    assert!(journal
        .load(agreement.validated().trade_id())
        .unwrap()
        .is_none());
    assert!(journal
        .pending(agreement.validated().trade_id())
        .unwrap()
        .is_empty());
}
