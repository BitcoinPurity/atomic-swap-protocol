use bitcoin::{blockdata::constants::genesis_block, Network};
use purity_chain_backends::{ObservationSource, RegtestHeaderPath, TipObservation};
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    prepare_local_ready, prepare_local_ready_with_electrum, Journal, LocalReadyRequest,
};
use purity_wire::VerifyTime;
use serde_json::{json, Value};

const NOW: u64 = 1_800_000_001;
fn events() -> Value {
    serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap()
}
fn limits(events: &Value) -> ApprovedAssetLimits<'_> {
    let context = &events[0]["event"]["payload"]["context"];
    ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}
fn draft(events: &Value) -> (Journal, String) {
    let trade = events[2]["event"]["payload"]["trade_id"]
        .as_str()
        .unwrap()
        .to_owned();
    let mut journal = Journal::memory().unwrap();
    journal.commit(&trade,0,&json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":NOW.to_string(),"future_tolerance_seconds":"0","order":events[0]["event"],"take":events[1]["event"],"accept":events[2]["event"]}}),&[]).unwrap();
    (journal, trade)
}
fn path(profile: &str) -> RegtestHeaderPath {
    chain_path(profile, NOW, ObservationSource::Electrum)
}
fn chain_path(profile: &str, observed_at_utc: u64, source: ObservationSource) -> RegtestHeaderPath {
    let block = genesis_block(Network::Regtest);
    let tip = TipObservation {
        profile: profile.into(),
        tip_hash: block.block_hash().to_string(),
        height: 0,
        mtp: block.header.time.into(),
        block_time: block.header.time.into(),
        chainwork: hex::encode(block.header.work().to_be_bytes()),
        observed_at_utc,
        source,
    };
    purity_chain_backends::test_fixtures::path(tip, [block.header])
}
#[test]
fn native_ready_rejects_local_rpc_metadata() {
    let events = events();
    let limits = limits(&events);
    let terms = &events[2]["event"]["payload"]["settlement"];
    let first = chain_path(
        terms["first"]["chain_profile"].as_str().unwrap(),
        NOW,
        ObservationSource::LocalCoreRpc,
    );
    let second = path(terms["second"]["chain_profile"].as_str().unwrap());
    let (mut journal, trade) = draft(&events);
    let original = journal.load(&trade).unwrap();
    let mut key = [0; 32];
    key[31] = 1;
    let request = LocalReadyRequest {
        trade_id: &trade,
        first_path: &first,
        second_path: &second,
    };
    assert!(prepare_local_ready(&mut journal, &limits, request, &key, 3600, NOW).is_err());
    assert_eq!(journal.load(&trade).unwrap(), original);
}

#[test]
fn native_ready_both_roles_is_atomic_immutable_and_has_no_funds_actions() {
    let events = events();
    let limits = limits(&events);
    let terms = &events[2]["event"]["payload"]["settlement"];
    let first = path(terms["first"]["chain_profile"].as_str().unwrap());
    let second = path(terms["second"]["chain_profile"].as_str().unwrap());
    for scalar in [1, 2] {
        let (mut journal, trade) = draft(&events);
        let mut key = [0; 32];
        key[31] = scalar;
        let request = LocalReadyRequest {
            trade_id: &trade,
            first_path: &first,
            second_path: &second,
        };
        let ready = prepare_local_ready(&mut journal, &limits, request, &key, 3600, NOW).unwrap();
        let profile = purity_chain_backends::RegtestRuntimeProfile::parse(
            &serde_json::to_vec(&json!({
                "profile_version":"1","chain":"bitcoin","network":"regtest","runtime_enabled":true,
                "decimals":"8","max_money":"2100000000000000",
                "capabilities":["bip113","bip34","cltv","p2wpkh","p2wsh","sha256"],
                "identity":{"anchor_height":"1","anchor_hash":"ab".repeat(32),
                    "genesis_hash":genesis_block(Network::Regtest).block_hash()},
            }))
            .unwrap(),
        )
        .unwrap();
        let index = purity_chain_backends::ElectrumBackend::from_runtime_profile(
            "tcp://127.0.0.1:1",
            &profile,
        )
        .unwrap();
        let saved = prepare_local_ready_with_electrum(
            &mut journal,
            &limits,
            &trade,
            &key,
            [&index, &index],
            3600,
        )
        .unwrap();
        assert_eq!(saved.id(), ready.id());
        assert_eq!(ready.kind(), "READY");
        assert_eq!(ready.value()["expires_at"], (NOW + 3600).to_string());
        assert_eq!(
            ready.value()["payload"]["sender_role"],
            if scalar == 1 {
                "Initiator"
            } else {
                "Participant"
            }
        );
        let (revision, state) = journal.load(&trade).unwrap().unwrap();
        assert_eq!(revision, 2);
        assert_eq!(state["ready_event"], *ready.value());
        assert_eq!(state["ready_sent"], true);
        assert_eq!(state["watch_installed"], true);
        for leg in ["first", "second"] {
            assert_eq!(state["watch_plan"][leg]["from_height"], "0");
            assert_eq!(
                state["watch_plan"][leg]["script_pubkey"]
                    .as_str()
                    .unwrap()
                    .len(),
                68
            );
        }
        let pending = journal.pending(&trade).unwrap();
        assert!(journal.has_unacked_action(&trade, ready.id()).unwrap());
        assert!(pending
            .iter()
            .all(|action| action.payload["type"] == "READY"));
        let again =
            prepare_local_ready(&mut journal, &limits, request, &key, 3600, NOW + 4000).unwrap();
        assert_eq!(again.value(), ready.value());
        assert_eq!(journal.load(&trade).unwrap().unwrap().0, revision);
        let mut changed = state.clone();
        changed["watch_plan"]["first"]["from_height"] = "1".into();
        assert!(journal.commit(&trade, revision, &changed, &[]).is_err());
        let backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
        let mut restored = Journal::memory().unwrap();
        restored.import_recovery(&backup, &[7; 32]).unwrap();
        assert_eq!(
            restored.load(&trade).unwrap().unwrap().1["ready_event"],
            *ready.value()
        );
        assert!(restored.pending(&trade).unwrap().is_empty());
        assert!(prepare_local_ready(&mut restored, &limits, request, &key, 3600, NOW).is_err());
        purity_wire::verify(
            &purity_wire::canonical(ready.value()).unwrap(),
            VerifyTime {
                now: NOW,
                future_tolerance: 0,
            },
        )
        .unwrap();
    }
}

#[test]
fn native_ready_rejects_identity_deadline_and_stale_or_incompatible_evidence_without_commit() {
    let events = events();
    let limits = limits(&events);
    let terms = &events[2]["event"]["payload"]["settlement"];
    let first = path(terms["first"]["chain_profile"].as_str().unwrap());
    let second = path(terms["second"]["chain_profile"].as_str().unwrap());
    let request = LocalReadyRequest {
        trade_id: terms["trade_id"].as_str().unwrap(),
        first_path: &first,
        second_path: &second,
    };
    for (scalar, ttl, now) in [
        (3, 3600, NOW),
        (1, 0, NOW),
        (1, 3601, NOW),
        (
            1,
            3600,
            purity_wire::uint(&terms["deadlines"]["first_funding_utc"]).unwrap(),
        ),
        (1, 3600, NOW + 31),
    ] {
        let (mut journal, trade) = draft(&events);
        let original = journal.load(&trade).unwrap();
        let mut key = [0; 32];
        key[31] = scalar;
        assert!(prepare_local_ready(&mut journal, &limits, request, &key, ttl, now).is_err());
        assert_eq!(journal.load(&trade).unwrap(), original);
        assert!(journal.pending(&trade).unwrap().is_empty());
    }
    let profile = terms["first"]["chain_profile"].as_str().unwrap();
    let stale = chain_path(profile, NOW - 31, ObservationSource::Electrum);
    let future = chain_path(profile, NOW + 1, ObservationSource::Electrum);
    let archived = chain_path(profile, NOW, ObservationSource::BrowserHeaderProof);
    for first_path in [&stale, &future, &archived, &second] {
        let (mut journal, trade) = draft(&events);
        let original = journal.load(&trade).unwrap();
        let mut key = [0; 32];
        key[31] = 1;
        let invalid = LocalReadyRequest {
            first_path,
            ..request
        };
        assert!(prepare_local_ready(&mut journal, &limits, invalid, &key, 3600, NOW).is_err());
        assert_eq!(journal.load(&trade).unwrap(), original);
    }
}

#[test]
fn native_ready_refuses_recovery_pause_and_prior_funds_state() {
    let events = events();
    let limits = limits(&events);
    let terms = &events[2]["event"]["payload"]["settlement"];
    let first = path(terms["first"]["chain_profile"].as_str().unwrap());
    let second = path(terms["second"]["chain_profile"].as_str().unwrap());
    for field in [
        "recovery_only",
        "watch_reorg_pending",
        "funding_cancel_requested",
    ] {
        let (mut journal, trade) = draft(&events);
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        state[field] = if field == "watch_reorg_pending" {
            json!({"first":true})
        } else {
            true.into()
        };
        if field == "funding_cancel_requested" {
            assert!(journal.commit(&trade, revision, &state, &[]).is_err());
            continue;
        }
        journal.commit(&trade, revision, &state, &[]).unwrap();
        let mut key = [0; 32];
        key[31] = 1;
        let request = LocalReadyRequest {
            trade_id: &trade,
            first_path: &first,
            second_path: &second,
        };
        assert!(prepare_local_ready(&mut journal, &limits, request, &key, 3600, NOW).is_err());
        assert_eq!(journal.load(&trade).unwrap().unwrap().1, state);
    }
}

#[test]
fn pre_ready_mailbox_is_bound_to_explicit_local_identity_and_signed_contact() {
    let events = events();
    let limits = limits(&events);
    for scalar in [1, 2] {
        let (journal, trade) = draft(&events);
        let mut identity = [0; 32];
        identity[31] = scalar;
        let mut mailbox = [0; 32];
        mailbox[31] = 20 + scalar;
        let selected = purity_swap_runtime::ready_preparation_mailbox(
            &journal, &limits, &trade, &identity, &mailbox,
        )
        .unwrap();
        assert_eq!(
            selected.recipient_key_id,
            purity_wire::private_key_id(&mailbox).unwrap()
        );
        mailbox[31] = if scalar == 1 { 22 } else { 21 };
        assert!(purity_swap_runtime::ready_preparation_mailbox(
            &journal, &limits, &trade, &identity, &mailbox
        )
        .is_err());
        assert_eq!(journal.load(&trade).unwrap().unwrap().0, 1);
    }
}
