use purity_swap_runtime::Journal;
use serde_json::json;

#[test]
fn ordinary_commit_cannot_bypass_restored_namespace_with_a_valid_new_take() {
    let vectors: serde_json::Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let context = &vectors[0]["event"]["payload"]["context"];
    let limits = purity_swap::ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let order = purity_wire::verify(
        &serde_json::to_vec(&vectors[0]["event"]).unwrap(),
        purity_wire::VerifyTime {
            now: 1_800_000_001,
            future_tolerance: 0,
        },
    )
    .unwrap();
    let mut proposal = vectors[1]["event"]["payload"].clone();
    for field in ["order_id", "base_amount", "quote_amount"] {
        proposal.as_object_mut().unwrap().remove(field);
    }
    let mut creator = Journal::memory().unwrap();
    let mut key = [0; 32];
    key[31] = 2;
    let take = purity_swap_runtime::prepare_local_take(
        &mut creator,
        &limits,
        purity_swap_runtime::LocalTakeRequest {
            order: &order,
            intent_id: &"11".repeat(32),
            proposal: &proposal,
            lifetime_seconds: 300,
        },
        &key,
        1_800_000_001,
    )
    .unwrap();
    let (_, state) = creator.load(&take.storage_id).unwrap().unwrap();
    let actions = creator.pending(&take.storage_id).unwrap();
    assert_eq!(actions.len(), 1);
    let mut source = Journal::memory().unwrap();
    source.commit("old-trade", 0, &json!({}), &[]).unwrap();
    let package = source.export_recovery("old-trade", &[9; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[9; 32]).unwrap();
    assert!(restored
        .commit(&take.storage_id, 0, &state, &actions)
        .is_err());
    assert!(restored.load(&take.storage_id).unwrap().is_none());
    assert!(restored.pending("old-trade").unwrap().is_empty());
}

#[test]
fn ordinary_commit_cannot_forge_recovery_authorization_even_without_restore() {
    let mut journal = Journal::memory().unwrap();
    journal.commit("trade", 0, &json!({}), &[]).unwrap();
    let before = journal.load("trade").unwrap();
    for record in [
        json!([]),
        json!([{"kind":"regtest-recovery-authorization-v1"}]),
    ] {
        let mut state = before.clone().unwrap().1;
        state["recovery_authorizations"] = record;
        assert!(journal.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(journal.load("trade").unwrap(), before);
        assert!(journal.commit("forged", 0, &state, &[]).is_err());
        assert!(journal.load("forged").unwrap().is_none());
    }
}

#[test]
fn restored_metadata_cannot_be_rewritten_or_deleted_by_ordinary_commits() {
    let mut original = Journal::memory().unwrap();
    original.commit("trade", 0, &json!({}), &[]).unwrap();
    let package = original.export_recovery("trade", &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[7; 32]).unwrap();
    let before = restored.load("trade").unwrap();
    for field in ["restored_revision", "recovery_pending_actions"] {
        let mut state = before.clone().unwrap().1;
        state.as_object_mut().unwrap().remove(field);
        assert!(restored.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(restored.load("trade").unwrap(), before);
        state[field] = json!("changed");
        assert!(restored.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(restored.load("trade").unwrap(), before);
    }
}
