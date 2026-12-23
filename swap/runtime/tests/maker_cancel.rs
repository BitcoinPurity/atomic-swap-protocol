#[path = "support/electrum.rs"]
mod fixture_electrum;
use fixture_electrum::unavailable_electrum;
use purity_order_protocol::MarketLimits;
use purity_swap::{
    validate_signed_agreement, ApprovedAssetLimits, CancellationPolicy, SettlementChainRisk,
};
use purity_swap_runtime::{
    accept_order, poll_durable_regtest_cancelled_maker_inventories,
    resolve_cancelled_regtest_maker_inventory, Journal, LocalMakerCancellationPolicy,
    RegtestMakerCancellationRequest, SqliteCheckpointStore, StageFundingError,
};
use purity_wire::{verify, VerifyTime};
use serde_json::{json, Value};

#[test]
fn cancelled_inventory_requires_trusted_accepted_funding_before_chain_or_approval() {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let e: Vec<_> = vectors
        .as_array()
        .unwrap()
        .iter()
        .take(3)
        .map(|v| {
            verify(
                &serde_json::to_vec(&v["event"]).unwrap(),
                VerifyTime {
                    now: 1800000001,
                    future_tolerance: 0,
                },
            )
            .unwrap()
        })
        .collect();
    let c = &e[0].value()["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let a = validate_signed_agreement(&e[0], &e[1], &e[2], &assets).unwrap();
    let market = MarketLimits::new(
        assets.base_asset_profile,
        8,
        assets.base_max_money,
        assets.quote_asset_profile,
        8,
        assets.quote_max_money,
    )
    .unwrap();
    let backend = unavailable_electrum("purity", 1);
    let policy = CancellationPolicy {
        chain: SettlementChainRisk {
            min_confirmations: 1,
            min_chainwork_delta: 0,
            max_recent_reorg_depth: 0,
            max_age: 30,
        },
        max_clock_uncertainty: 0,
    };
    let request = RegtestMakerCancellationRequest {
        agreement: &a,
        order: &e[0],
        limits: &market,
        backend: &backend,
        policy: &policy,
        recent_reorg_depth: 0,
        clock_uncertainty_seconds: 0,
    };
    let local = LocalMakerCancellationPolicy {
        cancellation: policy.clone(),
        recent_reorg_depth: 0,
        clock_uncertainty_seconds: 0,
    };
    for guarded in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("journal");
        let mut j = if guarded {
            Journal::create_guarded(
                &path,
                &[42; 32],
                SqliteCheckpointStore::open(&dir.path().join("checkpoint")).unwrap(),
            )
            .unwrap()
        } else {
            Journal::open(&path, &[42; 32]).unwrap()
        };
        accept_order(&mut j, &e[0], &e[1], &e[2], &market, 1800000001).unwrap();
        let before = j.load(e[0].id()).unwrap();
        assert!(matches!(
            resolve_cancelled_regtest_maker_inventory(&request, &mut j, |_| panic!(
                "missing funded source"
            )),
            Err(StageFundingError::State)
        ));
        j.commit(a.validated().trade_id(),0,&json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":"1800000001","future_tolerance_seconds":"0",
            "order":e[0].value(),"take":e[1].value(),"accept":e[2].value()}}),&[]).unwrap();
        assert!(matches!(
            resolve_cancelled_regtest_maker_inventory(&request, &mut j, |_| panic!(
                "unfunded source"
            )),
            Err(StageFundingError::State)
        ));
        assert_eq!(j.load(e[0].id()).unwrap(), before);
        let policies = std::collections::BTreeMap::from([(
            a.validated().trade_id().to_string(),
            local.clone(),
        )]);
        let results = poll_durable_regtest_cancelled_maker_inventories(
            &mut j,
            &assets,
            [&backend, &backend],
            &policies,
            |_, _| panic!("unfunded source"),
        )
        .unwrap();
        assert_eq!(results.len(), 1);
        assert!(matches!(results[0].result, Err(StageFundingError::State)));
        let mut invalid = policies.clone();
        invalid
            .values_mut()
            .next()
            .unwrap()
            .cancellation
            .chain
            .min_confirmations = 0;
        assert!(poll_durable_regtest_cancelled_maker_inventories(
            &mut j,
            &assets,
            [&backend, &backend],
            &invalid,
            |_, _| panic!("invalid policy")
        )
        .is_err());
        let invalid_id = std::collections::BTreeMap::from([("BAD".to_string(), local.clone())]);
        assert!(poll_durable_regtest_cancelled_maker_inventories(
            &mut j,
            &assets,
            [&backend, &backend],
            &invalid_id,
            |_, _| panic!("invalid ID")
        )
        .is_err());
        assert_eq!(j.load(e[0].id()).unwrap(), before);
    }
}
