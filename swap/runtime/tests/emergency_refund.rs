use purity_swap_runtime::Journal;
use serde_json::json;

#[test]
fn ordinary_commits_cannot_invent_emergency_refund_authority() {
    let mut journal = Journal::memory().unwrap();
    journal.commit("trade", 0, &json!({}), &[]).unwrap();
    let before = journal.load("trade").unwrap();
    for records in [json!([]), json!([{"raw_hex":"00"}])] {
        let state = json!({"emergency_refunds":records});
        assert!(journal.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(journal.load("trade").unwrap(), before);
        assert!(journal.commit("forged", 0, &state, &[]).is_err());
    }
}

#[test]
fn importing_does_not_make_forged_emergency_candidates_valid() {
    let mut source = Journal::memory().unwrap();
    source.commit("trade", 0, &json!({}), &[]).unwrap();
    let package = source.export_recovery("trade", &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[7; 32]).unwrap();
    let before = restored.load("trade").unwrap();
    let (revision, mut state) = before.clone().unwrap();
    state["emergency_refunds"] = json!([{"kind":"emergency_refund"}]);
    assert!(restored.commit("trade", revision, &state, &[]).is_err());
    assert_eq!(restored.load("trade").unwrap(), before);
    assert!(restored.pending("trade").unwrap().is_empty());
}
