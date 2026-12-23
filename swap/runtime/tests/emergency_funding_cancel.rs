use purity_swap_runtime::Journal;
use serde_json::json;

#[test]
fn ordinary_commits_cannot_invent_emergency_funding_cancel_authority() {
    let mut journal = Journal::memory().unwrap();
    journal.commit("trade", 0, &json!({}), &[]).unwrap();
    let before = journal.load("trade").unwrap();
    for record in [
        json!({}),
        json!({"context":"00","body":{"trade_id":"trade"}}),
    ] {
        let state = json!({"emergency_funding_cancel":record});
        assert!(journal.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(journal.load("trade").unwrap(), before);
        assert!(journal.commit("forged", 0, &state, &[]).is_err());
    }
}

#[test]
fn imported_journal_cannot_forge_emergency_cancel_approval_or_activate_outbox() {
    let mut source = Journal::memory().unwrap();
    source.commit("trade", 0, &json!({}), &[]).unwrap();
    let package = source.export_recovery("trade", &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&package, &[7; 32]).unwrap();
    let before = restored.load("trade").unwrap();
    let (revision, mut state) = before.clone().unwrap();
    state["emergency_funding_cancel"] = json!({"context":"00","body":{"trade_id":"trade"}});
    assert!(restored.commit("trade", revision, &state, &[]).is_err());
    assert_eq!(restored.load("trade").unwrap(), before);
    assert!(restored.pending("trade").unwrap().is_empty());
}

#[test]
fn ordinary_commits_cannot_create_emergency_cancel_replacement_metadata() {
    for record in [json!([]), json!([{"body":{},"context":"00","txid":"00"}])] {
        let mut journal = Journal::memory().unwrap();
        journal.commit("trade", 0, &json!({}), &[]).unwrap();
        let state = json!({"emergency_funding_cancel_replacements":record});
        assert!(journal.commit("trade", 1, &state, &[]).is_err());
        assert_eq!(journal.load("trade").unwrap().unwrap(), (1, json!({})));
        assert!(journal.commit("forged", 0, &state, &[]).is_err());
    }
}
