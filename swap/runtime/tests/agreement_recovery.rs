use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{
    persist_signed_agreement_transcript, recover_signed_agreement_transcript, Journal,
};
use purity_wire::VerifyTime;
use serde_json::{json, Value};

fn signed_events() -> (Value, Value, Value, Value) {
    let vectors: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    (
        vectors[0]["event"].clone(),
        vectors[1]["event"].clone(),
        vectors[2]["event"].clone(),
        vectors[0]["event"]["payload"]["context"].clone(),
    )
}

fn limits(context: &Value, base_max_money: u64) -> ApprovedAssetLimits<'_> {
    ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}

#[test]
fn signed_agreement_survives_restart_and_recovery_package_but_requires_trusted_limits() {
    let (order, take, accept, context) = signed_events();
    let trade_id = accept["payload"]["trade_id"].as_str().unwrap();
    let asset_limits = limits(&context, 2_100_000_000_000_000);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.sqlite");
    let key = [42u8; 32];
    let mut journal = Journal::open(&path, &key).unwrap();
    journal.commit(trade_id, 0, &json!({}), &[]).unwrap();
    persist_signed_agreement_transcript(
        &mut journal,
        trade_id,
        [&order, &take, &accept],
        &asset_limits,
        VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let (_, state) = journal.load(trade_id).unwrap().unwrap();
    assert!(state.get("signed_agreement_transcript").is_some());
    let mut removed = state.clone();
    removed
        .as_object_mut()
        .unwrap()
        .remove("signed_agreement_transcript");
    assert!(journal.commit(trade_id, 2, &removed, &[]).is_err());
    let mut rewritten = state;
    rewritten["signed_agreement_transcript"]["verified_at_utc"] = "1800000002".into();
    assert!(journal.commit(trade_id, 2, &rewritten, &[]).is_err());
    let (_, mut mismatched_ready) = journal.load(trade_id).unwrap().unwrap();
    mismatched_ready["ready_event"] = json!({
        "network_context":accept["network_context"],
        "payload":{"agreement_id":"00".repeat(32)},
    });
    assert!(journal.commit(trade_id, 2, &mismatched_ready, &[]).is_err());

    let package = journal.export_recovery(trade_id, &[99u8; 32]).unwrap();
    drop(journal);
    let mut reopened = Journal::open(&path, &key).unwrap();
    let recovered =
        recover_signed_agreement_transcript(&reopened, trade_id, &asset_limits).unwrap();
    assert_eq!(recovered.validated().trade_id(), trade_id);
    assert_eq!(
        recovered.validated().agreement_id(),
        accept["payload"]["agreement_id"].as_str().unwrap()
    );
    assert!(
        recover_signed_agreement_transcript(&reopened, trade_id, &limits(&context, 1)).is_err()
    );
    let current = Journal::open(&path, &key).unwrap();
    assert!(recover_signed_agreement_transcript(&reopened, trade_id, &asset_limits).is_err());
    assert!(persist_signed_agreement_transcript(
        &mut reopened,
        trade_id,
        [&order, &take, &accept],
        &asset_limits,
        VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .is_err());
    assert!(recover_signed_agreement_transcript(&current, trade_id, &asset_limits).is_ok());

    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[99u8; 32]).unwrap();
    assert!(recover_signed_agreement_transcript(&restored, trade_id, &asset_limits).is_ok());
    assert_eq!(
        restored.load(trade_id).unwrap().unwrap().1["recovery_only"],
        true
    );
}

#[test]
fn transcript_persistence_rejects_wrong_signature_trade_and_expiry_without_state_change() {
    let (order, take, accept, context) = signed_events();
    let trade_id = accept["payload"]["trade_id"].as_str().unwrap();
    let asset_limits = limits(&context, 2_100_000_000_000_000);
    let mut journal = Journal::memory().unwrap();
    journal.commit(trade_id, 0, &json!({}), &[]).unwrap();
    let (_, mut forged_state) = journal.load(trade_id).unwrap().unwrap();
    forged_state["signed_agreement_transcript"] = json!({
        "version":"1",
        "verified_at_utc":"1800000001",
        "future_tolerance_seconds":"0",
        "order":order,
        "take":take,
        "accept":{"signature":"00".repeat(64)},
    });
    assert!(journal.commit(trade_id, 1, &forged_state, &[]).is_err());
    let time = VerifyTime {
        now: 1_800_000_001,
        future_tolerance: 0,
    };
    let mut forged = accept.clone();
    forged["signature"] = "00".repeat(64).into();
    assert!(persist_signed_agreement_transcript(
        &mut journal,
        trade_id,
        [&order, &take, &forged],
        &asset_limits,
        time,
    )
    .is_err());
    assert!(persist_signed_agreement_transcript(
        &mut journal,
        "wrong-trade",
        [&order, &take, &accept],
        &asset_limits,
        time,
    )
    .is_err());
    assert!(persist_signed_agreement_transcript(
        &mut journal,
        trade_id,
        [&order, &take, &accept],
        &asset_limits,
        VerifyTime {
            now: 1_800_000_300,
            future_tolerance: 0,
        },
    )
    .is_err());
    assert_eq!(journal.load(trade_id).unwrap().unwrap().0, 1);
    assert!(journal
        .load(trade_id)
        .unwrap()
        .unwrap()
        .1
        .get("signed_agreement_transcript")
        .is_none());
}
