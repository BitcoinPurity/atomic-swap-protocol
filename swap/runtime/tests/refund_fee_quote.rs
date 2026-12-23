use bitcoin::{
    hashes::Hash,
    secp256k1::{Secp256k1, SecretKey},
    OutPoint, PublicKey, ScriptBuf, Txid,
};
use purity_chain_backends::{FeeEstimate, FeeObservation, ObservationSource, TipObservation};
use purity_swap::Htlc;
use purity_swap_runtime::{
    quote_regtest_refund_fee, LocalRefundFeeQuotePolicy, RefundFeeQuoteRequest, StageFundingError,
};

fn fixture() -> (Htlc, TipObservation, FeeObservation, OutPoint, ScriptBuf) {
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
            sat_per_kvb: 2_000,
        }),
        tip: tip.clone(),
    };
    let outpoint = OutPoint::new(Txid::from_byte_array([4; 32]), 0);
    let destination = ScriptBuf::new_p2wpkh(&bitcoin::WPubkeyHash::from_byte_array([5; 20]));
    (htlc, tip, quote, outpoint, destination)
}

fn policy() -> LocalRefundFeeQuotePolicy {
    LocalRefundFeeQuotePolicy {
        target_blocks: 2,
        max_fee_sat: 1_000,
        min_fee_increment_sat: 100,
        min_net_amount_sat: 546,
        max_quote_age_seconds: 30,
    }
}

fn request<'a>(
    inputs: (
        &'a FeeObservation,
        &'a TipObservation,
        &'a Htlc,
        OutPoint,
        &'a ScriptBuf,
    ),
    amount_sat: u64,
    previous_fee_sat: Option<u64>,
    policy: LocalRefundFeeQuotePolicy,
    now_utc: u64,
) -> RefundFeeQuoteRequest<'a> {
    let (quote, tip, htlc, outpoint, destination) = inputs;
    RefundFeeQuoteRequest {
        observation: quote,
        current_tip: tip,
        htlc,
        outpoint,
        amount_sat,
        destination,
        previous_fee_sat,
        policy,
        now_utc,
    }
}

#[test]
fn refund_quote_requires_the_selected_source_and_accepts_electrum() {
    let (htlc, mut tip, quote, outpoint, destination) = fixture();
    tip.source = ObservationSource::Electrum;
    let fee = |quote| {
        quote_regtest_refund_fee(request(
            (quote, &tip, &htlc, outpoint, &destination),
            20_000,
            None,
            policy(),
            1_800_000_020,
        ))
    };
    assert!(matches!(fee(&quote), Err(StageFundingError::Backend)));
    let indexed = FeeObservation {
        tip: tip.clone(),
        estimate: quote.estimate.clone(),
    };
    assert!(fee(&indexed).is_ok());
}

#[test]
fn refund_quote_uses_conservative_witness_size_and_local_cap() {
    let (htlc, tip, quote, outpoint, destination) = fixture();
    let fee = quote_regtest_refund_fee(request(
        (&quote, &tip, &htlc, outpoint, &destination),
        20_000,
        None,
        policy(),
        1_800_000_020,
    ))
    .unwrap();
    let mut max_spend = htlc.spend(outpoint, 20_000, destination, 1, true).unwrap();
    max_spend.input[0].witness =
        bitcoin::Witness::from_slice(&[vec![0; 73], Vec::new(), htlc.script().as_bytes().to_vec()]);
    let expected = ((max_spend.vsize() as u64) * 2_000).div_ceil(1_000);
    assert_eq!(fee, expected);
    assert!(htlc
        .spend(
            outpoint,
            20_000,
            max_spend.output[0].script_pubkey.clone(),
            fee,
            true
        )
        .is_ok());
}

#[test]
fn refund_quote_fails_closed_on_missing_stale_or_wrong_chain_estimate() {
    let (htlc, tip, mut quote, outpoint, destination) = fixture();
    quote.estimate = None;
    assert!(matches!(
        quote_regtest_refund_fee(request(
            (&quote, &tip, &htlc, outpoint, &destination),
            20_000,
            None,
            policy(),
            1_800_000_020
        )),
        Err(StageFundingError::Backend)
    ));
    quote.estimate = Some(FeeEstimate {
        requested_blocks: 2,
        blocks: 2,
        sat_per_kvb: 2_000,
    });
    assert!(matches!(
        quote_regtest_refund_fee(request(
            (&quote, &tip, &htlc, outpoint, &destination),
            20_000,
            None,
            policy(),
            1_800_000_041
        )),
        Err(StageFundingError::Backend)
    ));
    quote.tip.tip_hash = "33".repeat(32);
    assert!(matches!(
        quote_regtest_refund_fee(request(
            (&quote, &tip, &htlc, outpoint, &destination),
            20_000,
            None,
            policy(),
            1_800_000_020
        )),
        Err(StageFundingError::Backend)
    ));
    quote.tip = tip.clone();
    quote.estimate.as_mut().unwrap().requested_blocks = 6;
    assert!(quote_regtest_refund_fee(request(
        (&quote, &tip, &htlc, outpoint, &destination),
        20_000,
        None,
        policy(),
        1_800_000_020
    ))
    .is_err());
    quote.estimate.as_mut().unwrap().requested_blocks = 2;
    quote.estimate.as_mut().unwrap().blocks = 3;
    assert!(quote_regtest_refund_fee(request(
        (&quote, &tip, &htlc, outpoint, &destination),
        20_000,
        None,
        policy(),
        1_800_000_020
    ))
    .is_err());
}

#[test]
fn refund_quote_respects_replacement_increment_and_rejects_unfunded_fee() {
    let (htlc, tip, mut quote, outpoint, destination) = fixture();
    assert_eq!(
        quote_regtest_refund_fee(request(
            (&quote, &tip, &htlc, outpoint, &destination),
            2_000,
            Some(700),
            policy(),
            1_800_000_020
        ))
        .unwrap(),
        800
    );
    assert!(matches!(
        quote_regtest_refund_fee(request(
            (&quote, &tip, &htlc, outpoint, &destination),
            2_000,
            Some(950),
            policy(),
            1_800_000_020
        )),
        Err(StageFundingError::Binding(purity_swap::Error::Risk))
    ));
    quote.estimate.as_mut().unwrap().sat_per_kvb = u64::MAX;
    assert!(quote_regtest_refund_fee(request(
        (&quote, &tip, &htlc, outpoint, &destination),
        2_000,
        None,
        policy(),
        1_800_000_020
    ))
    .is_err());
    quote.estimate.as_mut().unwrap().sat_per_kvb = 9_000;
    assert!(quote_regtest_refund_fee(request(
        (&quote, &tip, &htlc, outpoint, &destination),
        2_000,
        None,
        policy(),
        1_800_000_020
    ))
    .is_err());
    let mut too_small = policy();
    too_small.max_fee_sat = 1_000;
    assert!(quote_regtest_refund_fee(request(
        (&quote, &tip, &htlc, outpoint, &destination),
        2_000,
        None,
        too_small,
        1_800_000_020
    ))
    .is_err());
}
