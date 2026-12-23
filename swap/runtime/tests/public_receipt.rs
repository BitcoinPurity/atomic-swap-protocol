use purity_swap_runtime::{Action, Journal};
use serde_json::json;

#[test]
fn ordinary_journal_writes_cannot_inject_publication_authority() {
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("trade", 0, &json!({"note":"unchanged"}), &[])
        .unwrap();
    let before = journal.load("trade").unwrap();
    let forged = json!({"note":"unchanged","public_receipt_publications":[{"authorized":true}]});
    assert!(journal.commit("trade", 1, &forged, &[]).is_err());
    assert_eq!(journal.load("trade").unwrap(), before);
    assert!(journal.commit("injected", 0, &forged, &[]).is_err());
    assert!(journal.load("injected").unwrap().is_none());
}

#[test]
fn ordinary_journal_writes_cannot_inject_public_receipt_consent() {
    let mut journal = Journal::memory().unwrap();
    journal
        .commit("trade", 0, &json!({"note":"unchanged"}), &[])
        .unwrap();
    let before = journal.load("trade").unwrap();
    let forged =
        json!({"note":"unchanged","local_public_receipts":[{"public_signature_consent":true}]});
    assert!(journal.commit("trade", 1, &forged, &[]).is_err());
    assert_eq!(journal.load("trade").unwrap(), before);
    assert!(journal.commit("injected", 0, &forged, &[]).is_err());
    assert!(journal.load("injected").unwrap().is_none());
    assert!(journal
        .commit(
            "trade",
            1,
            &before.as_ref().unwrap().1,
            &[Action {
                id: "forged-public".into(),
                payload: json!({"type":"TRADE_RECEIPT","event":{}})
            }]
        )
        .is_err());
    assert!(journal.pending("trade").unwrap().is_empty());
}
