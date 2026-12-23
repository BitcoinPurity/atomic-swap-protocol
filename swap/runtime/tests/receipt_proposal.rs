use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{record_peer_receipt_proposal, Action, Journal};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const NOW: u64 = 1_800_000_001;
fn events() -> Value {
    serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap()
}
fn limits(events: &Value) -> ApprovedAssetLimits<'_> {
    let c = &events[0]["event"]["payload"]["context"];
    ApprovedAssetLimits {
        base_asset_profile: c["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: c["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: c["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: c["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    }
}
fn seed(events: &Value, scalar: u8) -> (Journal, String) {
    let ready = &events[5 + scalar as usize]["event"];
    let trade = ready["payload"]["trade_id"].as_str().unwrap().to_owned();
    let terms = &events[2]["event"]["payload"]["settlement"];
    let plan = json!({"agreement_id":ready["payload"]["agreement_id"],
        "first":{"chain_profile":terms["first"]["chain_profile"],"script_pubkey":format!("0020{}","11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
        "second":{"chain_profile":terms["second"]["chain_profile"],"script_pubkey":format!("0020{}","33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)}});
    let mut journal = Journal::memory().unwrap();
    journal.commit(&trade,0,&json!({"ready_sent":true,"watch_installed":true,"watch_plan":plan,"ready_event":ready,"ready_event_id":ready["event_id"],
        "signed_agreement_transcript":{"version":"1","verified_at_utc":NOW.to_string(),"future_tolerance_seconds":"0","order":events[0]["event"],"take":events[1]["event"],"accept":events[2]["event"]}}),
        &[Action{id:ready["event_id"].as_str().unwrap().into(),payload:json!({"type":"READY","event":ready})}]).unwrap();
    (journal, trade)
}
fn sign_proposal(
    values: &Value,
    scalar: u8,
    nonce: u8,
    change: impl FnOnce(&mut Value),
) -> VerifiedEvent {
    let mut body = values[11]["event"].clone();
    body.as_object_mut().unwrap().remove("signature");
    body.as_object_mut().unwrap().remove("event_id");
    body["author_pubkey"] = values[5 + scalar as usize]["event"]["author_pubkey"].clone();
    body["nonce"] = hex::encode([nonce; 32]).into();
    change(&mut body);
    body["payload"]["receipt_id"] =
        purity_wire::digest("Purity/Receipt/v1", &body["payload"]["receipt_body"])
            .unwrap()
            .into();
    let mut key = [0; 32];
    key[31] = scalar;
    purity_wire::sign(
        body,
        &key,
        &[0; 32],
        VerifyTime {
            now: NOW,
            future_tolerance: 0,
        },
    )
    .unwrap()
}

#[test]
fn peer_claim_is_bounded_append_only_and_never_authorizes_funds_or_receipt_actions() {
    let values = events();
    for scalar in [1, 2] {
        let (mut journal, trade) = seed(&values, scalar);
        let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
            &journal,
            &trade,
            &limits(&values),
        )
        .unwrap();
        let before = journal.load(&trade).unwrap().unwrap();
        let pending = serde_json::to_value(journal.pending(&trade).unwrap()).unwrap();
        // The vector's chain positions are invented; receiving them deliberately
        // establishes no proof of settlement.
        let first = sign_proposal(&values, 3 - scalar, 1, |_| {});
        assert!(record_peer_receipt_proposal(&mut journal, &agreement, &first, NOW).unwrap());
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        assert_eq!(revision, before.0 + 1);
        let records = state
            .as_object_mut()
            .unwrap()
            .remove("peer_receipt_proposals")
            .unwrap();
        assert_eq!(state, before.1);
        assert_eq!(
            records,
            json!([{"event":first.value(),"received_at_utc":NOW.to_string()}])
        );
        assert_eq!(
            serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
            pending
        );
        assert!(!record_peer_receipt_proposal(&mut journal, &agreement, &first, NOW).unwrap());
        assert_eq!(journal.load(&trade).unwrap().unwrap().0, revision);
        let second = sign_proposal(&values, 3 - scalar, 2, |body| {
            body["payload"]["receipt_body"]["second"]["redeem_txid"] = "ab".repeat(32).into();
        });
        assert!(record_peer_receipt_proposal(&mut journal, &agreement, &second, NOW).unwrap());
        let saved = journal.load(&trade).unwrap().unwrap();
        assert_eq!(
            saved.1["peer_receipt_proposals"][0]["event"],
            *first.value()
        );
        for attack in 0..4 {
            let mut wrong = saved.1.clone();
            match attack {
                0 => {
                    wrong
                        .as_object_mut()
                        .unwrap()
                        .remove("peer_receipt_proposals");
                }
                1 => {
                    wrong["peer_receipt_proposals"]
                        .as_array_mut()
                        .unwrap()
                        .remove(0);
                }
                2 => {
                    wrong["peer_receipt_proposals"]
                        .as_array_mut()
                        .unwrap()
                        .reverse();
                }
                _ => {
                    wrong["peer_receipt_proposals"][0]["received_at_utc"] =
                        (NOW + 1).to_string().into();
                }
            }
            assert!(journal.commit(&trade, saved.0, &wrong, &[]).is_err());
            assert_eq!(journal.load(&trade).unwrap().unwrap(), saved);
        }
        for nonce in 3..=32 {
            let proposal = sign_proposal(&values, 3 - scalar, nonce, |_| {});
            assert!(
                record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW).unwrap()
            );
        }
        let saved = journal.load(&trade).unwrap().unwrap();
        let excess = sign_proposal(&values, 3 - scalar, 33, |_| {});
        assert!(record_peer_receipt_proposal(&mut journal, &agreement, &excess, NOW).is_err());
        assert!(!record_peer_receipt_proposal(&mut journal, &agreement, &first, NOW).unwrap());
        assert_eq!(journal.load(&trade).unwrap().unwrap(), saved);
        assert_eq!(
            serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
            pending
        );
    }
}

#[test]
fn signed_proposals_must_bind_all_static_agreement_commitments_and_current_expiry() {
    let values = events();
    let (mut journal, trade) = seed(&values, 2);
    let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
        &journal,
        &trade,
        &limits(&values),
    )
    .unwrap();
    for field in [
        "trade_id",
        "agreement_id",
        "order_id",
        "base_amount",
        "quote_amount",
        "price",
    ] {
        let proposal = sign_proposal(&values, 1, 8, |body| {
            let receipt = &mut body["payload"]["receipt_body"];
            receipt[field] = match field {
                "base_amount" | "quote_amount" => "1".into(),
                "price" => json!({"N":"1","D":"1"}),
                _ => "ab".repeat(32).into(),
            };
        });
        let before = journal.load(&trade).unwrap();
        assert!(
            record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW).is_err(),
            "{field}"
        );
        assert_eq!(journal.load(&trade).unwrap(), before);
    }
    for field in ["trade_id", "agreement_id"] {
        let proposal = sign_proposal(&values, 1, 9, |body| {
            body["payload"][field] = "ab".repeat(32).into();
        });
        assert!(record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW).is_err());
    }
    let proposal = sign_proposal(&values, 1, 10, |body| {
        body["payload"]["receipt_body"]["taker_pubkey"] =
            values[6]["event"]["author_pubkey"].clone();
    });
    assert!(record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW).is_err());
    let proposal = sign_proposal(&values, 1, 11, |body| {
        body["payload"]["receipt_body"]["context"]["base_chain_profile"] = "ab".repeat(32).into();
        body["network_context"] = purity_wire::digest(
            "Purity/NetworkContext/v1",
            &body["payload"]["receipt_body"]["context"],
        )
        .unwrap()
        .into();
    });
    assert!(record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW).is_err());
    let own = sign_proposal(&values, 2, 12, |_| {});
    assert!(record_peer_receipt_proposal(&mut journal, &agreement, &own, NOW).is_err());
    let proposal = sign_proposal(&values, 1, 13, |_| {});
    let before = journal.load(&trade).unwrap();
    assert!(record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW + 300).is_err());
    assert_eq!(journal.load(&trade).unwrap(), before);
}

#[test]
fn encrypted_mailbox_rewrap_replay_keeps_one_inner_claim_and_no_outbox() {
    let values = events();
    let assets = limits(&values);
    for scalar in [1, 2] {
        let (mut journal, trade) = seed(&values, scalar);
        let mut peer_key = [0; 32];
        peer_key[31] = 3 - scalar;
        let mut mailbox_key = [0; 32];
        mailbox_key[31] = 20 + scalar;
        let contact = &values[if scalar == 1 { 0 } else { 1 }]["event"]["payload"]["contact"];
        let proposal = sign_proposal(&values, 3 - scalar, 1, |_| {});
        let before = journal.load(&trade).unwrap().unwrap();
        let pending = serde_json::to_value(journal.pending(&trade).unwrap()).unwrap();
        let mut outer_ids = Vec::new();
        for nonce in [80, 81] {
            let outer = purity_wire::seal_private(
                &proposal,
                contact,
                purity_wire::SealKeys {
                    signing_key: &peer_key,
                    nonce: &[nonce; 32],
                    entropy: &[nonce; 32],
                    aux: &[nonce; 32],
                },
                VerifyTime {
                    now: NOW,
                    future_tolerance: 0,
                },
            )
            .unwrap();
            outer_ids.push(outer.id().to_owned());
            let result = purity_swap_runtime::receive_private_swap_event(
                &mut journal,
                &assets,
                &trade,
                &purity_wire::canonical(outer.value()).unwrap(),
                &mailbox_key,
                VerifyTime {
                    now: NOW,
                    future_tolerance: 0,
                },
            )
            .unwrap();
            assert_eq!(result.inner_event_id, proposal.id());
            assert_eq!(result.message_type, "RECEIPT_PROPOSE");
            assert_eq!(result.changed, nonce == 80);
        }
        assert_ne!(outer_ids[0], outer_ids[1]);
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        assert_eq!(revision, before.0 + 1);
        assert_eq!(state["peer_receipt_proposals"].as_array().unwrap().len(), 1);
        state
            .as_object_mut()
            .unwrap()
            .remove("peer_receipt_proposals");
        assert_eq!(state, before.1);
        assert_eq!(
            serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
            pending
        );
    }
}

#[test]
fn recovery_retains_claims_without_permitting_new_receipt_proposals() {
    let values = events();
    let assets = limits(&values);
    let (mut journal, trade) = seed(&values, 2);
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&journal, &trade, &assets)
            .unwrap();
    let proposal = sign_proposal(&values, 1, 1, |_| {});
    record_peer_receipt_proposal(&mut journal, &agreement, &proposal, NOW).unwrap();
    let saved = journal.load(&trade).unwrap().unwrap().1;
    let backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
    let mut restored = Journal::memory().unwrap();
    restored.import_recovery(&backup, &[7; 32]).unwrap();
    assert_eq!(
        restored.load(&trade).unwrap().unwrap().1["peer_receipt_proposals"],
        saved["peer_receipt_proposals"]
    );
    assert!(restored.pending(&trade).unwrap().is_empty());
    let before = restored.load(&trade).unwrap();
    assert!(record_peer_receipt_proposal(&mut restored, &agreement, &proposal, NOW).is_err());
    assert_eq!(restored.load(&trade).unwrap(), before);
    let mut forged = saved;
    forged["peer_receipt_proposals"][0]["event"]["signature"] = "00".repeat(64).into();
    let mut fresh = Journal::memory().unwrap();
    assert!(fresh.commit(&trade, 0, &forged, &[]).is_err());
}

#[test]
fn guarded_restart_preserves_claims_and_stale_writer_cannot_append() {
    let values = events();
    let assets = limits(&values);
    let (memory, trade) = seed(&values, 2);
    let state = memory.load(&trade).unwrap().unwrap().1;
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("journal");
    let checkpoint = directory.path().join("checkpoint");
    let mut old = Journal::create_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    old.commit(
        &trade,
        0,
        &state,
        &[Action {
            id: state["ready_event_id"].as_str().unwrap().into(),
            payload: json!({"type":"READY","event":state["ready_event"]}),
        }],
    )
    .unwrap();
    let agreement =
        purity_swap_runtime::recover_signed_agreement_transcript(&old, &trade, &assets).unwrap();
    let first = sign_proposal(&values, 1, 1, |_| {});
    record_peer_receipt_proposal(&mut old, &agreement, &first, NOW).unwrap();
    let before = old.load(&trade).unwrap();
    let mut current = Journal::open_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(current.load(&trade).unwrap(), before);
    let second = sign_proposal(&values, 1, 2, |_| {});
    assert!(record_peer_receipt_proposal(&mut old, &agreement, &second, NOW).is_err());
    assert_eq!(current.load(&trade).unwrap(), before);
    assert!(!record_peer_receipt_proposal(&mut current, &agreement, &first, NOW).unwrap());
    assert!(record_peer_receipt_proposal(&mut current, &agreement, &second, NOW).unwrap());
    let saved = current.load(&trade).unwrap();
    drop(current);
    let mut reopened = Journal::open_guarded(
        &path,
        &[42; 32],
        purity_swap_runtime::SqliteCheckpointStore::open(&checkpoint).unwrap(),
    )
    .unwrap();
    assert_eq!(reopened.load(&trade).unwrap(), saved);
    assert!(!record_peer_receipt_proposal(&mut reopened, &agreement, &second, NOW).unwrap());
    assert_eq!(reopened.load(&trade).unwrap(), saved);
}

#[test]
fn ordinary_commit_cannot_inject_peer_receipt_evidence() {
    let values = events();
    let (mut journal, trade) = seed(&values, 2);
    let before = journal.load(&trade).unwrap().unwrap();
    let pending = journal.pending(&trade).unwrap();
    let mut state = before.1.clone();
    state["peer_receipt_proposals"] =
        json!([{"event":values[11]["event"],"received_at_utc":NOW.to_string()}]);
    assert!(journal.commit(&trade, before.0, &state, &[]).is_err());
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
    assert_eq!(
        serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
        serde_json::to_value(pending).unwrap()
    );
}

#[test]
fn ordinary_commit_cannot_inject_local_proposal_or_its_outbox() {
    let values = events();
    let (mut journal, trade) = seed(&values, 1);
    let event = sign_proposal(&values, 1, 7, |_| {});
    let before = journal.load(&trade).unwrap().unwrap();
    let action = Action {
        id: event.id().into(),
        payload: json!({"type":"RECEIPT_PROPOSE","event":event.value()}),
    };
    let mut state = before.1.clone();
    state["local_receipt_proposals"] = json!([{"event":event.value(),"approved_at_utc":NOW.to_string(),"first_tip":"11".repeat(32),"second_tip":"22".repeat(32)}]);
    assert!(journal
        .commit(&trade, before.0, &state, std::slice::from_ref(&action))
        .is_err());
    assert!(journal
        .commit(&trade, before.0, &before.1, &[action])
        .is_err());
    assert_eq!(journal.load(&trade).unwrap().unwrap(), before);
}
