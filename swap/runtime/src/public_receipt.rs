use crate::{
    receipt::bound_receipt_state, CommitAuthority, Error, Journal, RegtestSettlementReviewRequest,
    StageFundingError, VerifiedRegtestReceipt,
};
use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const FIELD: &str = "local_public_receipts";
const LIMIT: usize = 32;

fn peer_proposal(state: &Value, id: &str, now: u64) -> Result<VerifiedEvent, Error> {
    let record = state["peer_receipt_proposals"]
        .as_array()
        .and_then(|r| r.iter().find(|r| r["event"]["event_id"] == id))
        .ok_or(Error::Conflict)?;
    let event = purity_wire::verify(
        &purity_wire::canonical(&record["event"]).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    crate::receipt_proposal::validate_event(
        event.value()["payload"]["trade_id"]
            .as_str()
            .ok_or(Error::Conflict)?,
        state,
        &event,
        false,
        "RECEIPT_PROPOSE",
    )?;
    Ok(event)
}

pub(crate) fn validate_state(trade: &str, state: &Value) -> Result<(), Error> {
    let Some(records) = state.get(FIELD) else {
        return Ok(());
    };
    let records = records.as_array().ok_or(Error::Conflict)?;
    if records.is_empty() || records.len() > LIMIT {
        return Err(Error::Conflict);
    }
    let mut ids = std::collections::BTreeSet::new();
    for record in records {
        if record.as_object().is_none_or(|r| r.len() != 5) {
            return Err(Error::Conflict);
        }
        let consented =
            purity_wire::uint(&record["consented_at_utc"]).map_err(|_| Error::Conflict)?;
        let event = purity_wire::verify(
            &purity_wire::canonical(&record["event"]).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: consented,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        crate::receipt_proposal::validate_event(trade, state, &event, true, "TRADE_RECEIPT")?;
        let peer = peer_proposal(
            state,
            record["peer_proposal_id"].as_str().ok_or(Error::Conflict)?,
            consented,
        )?;
        if event.value()["created_at"] != record["consented_at_utc"]
            || event.value()["payload"]
                != json!({"receipt_id":peer.value()["payload"]["receipt_id"],
                "receipt_body":peer.value()["payload"]["receipt_body"]})
            || !ids.insert(event.id().to_owned())
        {
            return Err(Error::Conflict);
        }
        for field in ["first_tip", "second_tip"] {
            let text = record[field].as_str().ok_or(Error::Conflict)?;
            if text.len() != 64
                || !text
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(Error::Conflict);
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    actions: &[crate::Action],
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let old = previous.and_then(|s| s.get(FIELD));
    if old == state.get(FIELD) {
        return if authorized {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    }
    if previous.is_none() && restoring && actions.is_empty() {
        return Ok(());
    }
    let before = previous.ok_or(Error::Conflict)?;
    let old = old
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let new = state[FIELD].as_array().ok_or(Error::Conflict)?;
    if !authorized
        || before["recovery_only"] == true
        || !actions.is_empty()
        || new.len() != old.len() + 1
        || !new.starts_with(old)
        || before
            .as_object()
            .ok_or(Error::Conflict)?
            .iter()
            .any(|(k, v)| k != FIELD && state.get(k) != Some(v))
        || state
            .as_object()
            .ok_or(Error::Conflict)?
            .keys()
            .any(|k| k != FIELD && !before.as_object().unwrap().contains_key(k))
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

/// Consents to a public signature of one currently proven body. This does not
/// publish it or create transport, inventory or funds authorization.
pub fn prepare_public_trade_receipt<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
    key: &[u8; 32],
    lifetime_seconds: u64,
    approve_public_signature: F,
) -> Result<VerifiedEvent, StageFundingError>
where
    F: FnOnce(&VerifiedRegtestReceipt) -> bool,
{
    if !(1..=3600).contains(&lifetime_seconds) {
        return Err(StageFundingError::LocalPolicy);
    }
    let author = Keypair::from_seckey_slice(&Secp256k1::new(), key)
        .map_err(|_| StageFundingError::State)?
        .x_only_public_key()
        .0
        .to_string();
    let (_, state) = bound_receipt_state(journal, request, order)?;
    validate_state(request.agreement.validated().trade_id(), &state)?;
    if state["ready_event"]["author_pubkey"] != author {
        return Err(StageFundingError::State);
    }
    let proof = crate::observe_regtest_receipt(request, order, journal)?;
    let (revision, state) = bound_receipt_state(journal, request, order)?;
    let records = state.get(FIELD).and_then(Value::as_array);
    if let Some(saved) = records
        .and_then(|r| r.last())
        .filter(|r| r["event"]["payload"]["receipt_id"] == proof.receipt_id())
    {
        return purity_wire::verify(
            &purity_wire::canonical(&saved["event"]).map_err(|_| StageFundingError::State)?,
            VerifyTime {
                now: purity_wire::uint(&saved["event"]["created_at"])
                    .map_err(|_| StageFundingError::State)?,
                future_tolerance: 0,
            },
        )
        .map_err(|_| StageFundingError::State);
    }
    let peer_id = state["peer_receipt_proposals"]
        .as_array()
        .and_then(|r| r.last())
        .and_then(|r| r["event"]["event_id"].as_str())
        .ok_or(StageFundingError::State)?;
    let peer = peer_proposal(&state, peer_id, crate::control_utc(0)?)
        .map_err(|_| StageFundingError::State)?;
    if peer.value()["payload"]["receipt_id"] != proof.receipt_id()
        || peer.value()["payload"]["receipt_body"] != *proof.body()
    {
        return Err(StageFundingError::State);
    }
    if records.is_some_and(|r| r.len() >= LIMIT) || !approve_public_signature(&proof) {
        return Err(StageFundingError::LocalPolicy);
    }
    if bound_receipt_state(journal, request, order)?.0 != revision {
        return Err(StageFundingError::State);
    }
    let current = crate::observe_regtest_receipt(request, order, journal)?;
    if current.receipt_id() != proof.receipt_id()
        || current.body() != proof.body()
        || current.review().first.tip != proof.review().first.tip
        || current.review().second.tip != proof.review().second.tip
        || bound_receipt_state(journal, request, order)?.0 != revision
    {
        return Err(StageFundingError::State);
    }
    let now = crate::control_utc(0)?;
    let peer = peer_proposal(&state, peer_id, now).map_err(|_| StageFundingError::State)?;
    if peer.value()["payload"]["receipt_body"] != *current.body() {
        return Err(StageFundingError::State);
    }
    let event = crate::control::sign_control(
        &state,
        &author,
        "TRADE_RECEIPT",
        json!({"receipt_id":current.receipt_id(),"receipt_body":current.body()}),
        key,
        lifetime_seconds,
        now,
    )?;
    let mut next = state.clone();
    if next.get(FIELD).is_none() {
        next[FIELD] = json!([]);
    }
    next[FIELD].as_array_mut().ok_or(StageFundingError::State)?.push(json!({"event":event.value(),
        "consented_at_utc":now.to_string(),"peer_proposal_id":peer_id,
        "first_tip":hex::encode(current.review().first.tip),"second_tip":hex::encode(current.review().second.tip)}));
    journal.commit_inner(
        request.agreement.validated().trade_id(),
        revision,
        &next,
        &[],
        CommitAuthority::PublicReceipt,
    )?;
    Ok(event)
}

#[cfg(test)]
mod tests {
    use super::*;
    const NOW: u64 = 1_800_000_001;
    fn values() -> Value {
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap()
    }
    fn signed(kind: &str, scalar: u8, nonce: u8) -> VerifiedEvent {
        signed_at(kind, scalar, nonce, NOW, NOW + 300)
    }
    fn signed_at(kind: &str, scalar: u8, nonce: u8, created: u64, expires: u64) -> VerifiedEvent {
        let values = values();
        let mut value = values[if kind == "RECEIPT_PROPOSE" { 11 } else { 12 }]["event"].clone();
        value.as_object_mut().unwrap().remove("event_id");
        value.as_object_mut().unwrap().remove("signature");
        value["author_pubkey"] = values[5 + scalar as usize]["event"]["author_pubkey"].clone();
        value["nonce"] = hex::encode([nonce; 32]).into();
        value["created_at"] = created.to_string().into();
        value["expires_at"] = expires.to_string().into();
        let mut key = [0; 32];
        key[31] = scalar;
        purity_wire::sign(
            value,
            &key,
            &[0; 32],
            VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .unwrap()
    }
    fn seed(scalar: u8) -> (Journal, String) {
        let values = values();
        let ready = &values[5 + scalar as usize]["event"];
        let trade = ready["payload"]["trade_id"].as_str().unwrap().to_string();
        let terms = &values[2]["event"]["payload"]["settlement"];
        let mut journal = Journal::memory().unwrap();
        journal.commit(&trade,0,&json!({"ready_sent":true,"watch_installed":true,"ready_event":ready,
            "ready_event_id":ready["event_id"],"watch_plan":{"agreement_id":ready["payload"]["agreement_id"],
            "first":{"chain_profile":terms["first"]["chain_profile"],"script_pubkey":format!("0020{}","11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
            "second":{"chain_profile":terms["second"]["chain_profile"],"script_pubkey":format!("0020{}","33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)}},
            "signed_agreement_transcript":{"version":"1","verified_at_utc":NOW.to_string(),"future_tolerance_seconds":"0",
                "order":values[0]["event"],"take":values[1]["event"],"accept":values[2]["event"]}}),
            &[crate::Action{id:ready["event_id"].as_str().unwrap().into(),payload:json!({"type":"READY","event":ready})}]).unwrap();
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        let peer = signed("RECEIPT_PROPOSE", 3 - scalar, 1);
        state["peer_receipt_proposals"] =
            json!([{"event":peer.value(),"received_at_utc":NOW.to_string()}]);
        journal
            .commit_inner(
                &trade,
                revision,
                &state,
                &[],
                CommitAuthority::PeerReceiptProposal,
            )
            .unwrap();
        (journal, trade)
    }
    // Invented vector positions exercise storage only, never chain verification
    // or the public signature factory's approval path.
    fn stage(
        journal: &mut Journal,
        trade: &str,
        scalar: u8,
        nonce: u8,
    ) -> Result<VerifiedEvent, Error> {
        let event = signed("TRADE_RECEIPT", scalar, nonce);
        let (revision, mut state) = journal.load(trade)?.ok_or(Error::Conflict)?;
        let peer_id = state["peer_receipt_proposals"][0]["event"]["event_id"].clone();
        if state.get(FIELD).is_none() {
            state[FIELD] = json!([]);
        }
        state[FIELD].as_array_mut().unwrap().push(
            json!({"event":event.value(),"consented_at_utc":NOW.to_string(),
            "peer_proposal_id":peer_id,"first_tip":"11".repeat(32),"second_tip":"22".repeat(32)}),
        );
        journal.commit_inner(trade, revision, &state, &[], CommitAuthority::PublicReceipt)?;
        Ok(event)
    }
    #[test]
    fn public_consent_is_append_only_bound_to_peer_and_adds_no_outbox_for_both_parties() {
        for scalar in [1, 2] {
            let (mut journal, trade) = seed(scalar);
            let (revision, before) = journal.load(&trade).unwrap().unwrap();
            let pending = serde_json::to_value(journal.pending(&trade).unwrap()).unwrap();
            let event = stage(&mut journal, &trade, scalar, 1).unwrap();
            assert_eq!(event.value()["protocol"], "purity-order");
            let (new_revision, mut state) = journal.load(&trade).unwrap().unwrap();
            assert_eq!(new_revision, revision + 1);
            let records = state.as_object_mut().unwrap().remove(FIELD).unwrap();
            assert_eq!(state, before);
            assert_eq!(records[0]["event"], *event.value());
            assert_eq!(
                serde_json::to_value(journal.pending(&trade).unwrap()).unwrap(),
                pending
            );
            let saved = journal.load(&trade).unwrap();
            for change in [
                json!([]),
                json!([{"event":event.value(),"consented_at_utc":NOW.to_string()}]),
            ] {
                let mut changed = saved.as_ref().unwrap().1.clone();
                changed[FIELD] = change;
                assert!(journal.commit(&trade, new_revision, &changed, &[]).is_err());
                assert_eq!(journal.load(&trade).unwrap(), saved);
            }
            let mut appended = saved.as_ref().unwrap().1.clone();
            let record = appended[FIELD][0].clone();
            appended[FIELD].as_array_mut().unwrap().push(record);
            assert!(journal
                .commit(&trade, new_revision, &appended, &[])
                .is_err());
        }
    }
    #[test]
    fn public_consent_rejects_wrong_identity_missing_peer_and_invalid_metadata() {
        let (mut journal, trade) = seed(1);
        let before = journal.load(&trade).unwrap();
        assert!(stage(&mut journal, &trade, 2, 1).is_err());
        assert_eq!(journal.load(&trade).unwrap(), before);
        stage(&mut journal, &trade, 1, 1).unwrap();
        let (_, state) = journal.load(&trade).unwrap().unwrap();
        for patch in [
            json!({"peer_proposal_id":"ab".repeat(32)}),
            json!({"consented_at_utc":"1"}),
            json!({"first_tip":"AB".repeat(32)}),
            json!({"extra":true}),
        ] {
            let mut bad = state.clone();
            bad[FIELD][0]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(validate_state(&trade, &bad).is_err());
        }
    }
    #[test]
    fn recovery_retains_public_history_without_activating_any_action_or_new_consent() {
        let (mut journal, trade) = seed(1);
        stage(&mut journal, &trade, 1, 1).unwrap();
        let history = journal.load(&trade).unwrap().unwrap().1[FIELD].clone();
        let package = journal.export_recovery(&trade, &[59; 32]).unwrap();
        let mut recovered = Journal::memory().unwrap();
        recovered.import_recovery(&package, &[59; 32]).unwrap();
        let before = recovered.load(&trade).unwrap();
        assert_eq!(before.as_ref().unwrap().1[FIELD], history);
        assert_eq!(before.as_ref().unwrap().1["recovery_only"], true);
        assert!(recovered.pending(&trade).unwrap().is_empty());
        assert!(stage(&mut recovered, &trade, 1, 2).is_err());
        assert_eq!(recovered.load(&trade).unwrap(), before);
    }
    #[test]
    fn public_history_capacity_and_duplicate_event_checks_are_enforced() {
        let (mut journal, trade) = seed(1);
        for nonce in 1..=32 {
            stage(&mut journal, &trade, 1, nonce).unwrap();
        }
        let before = journal.load(&trade).unwrap();
        assert!(stage(&mut journal, &trade, 1, 33).is_err());
        assert_eq!(journal.load(&trade).unwrap(), before);
        let mut duplicate = before.unwrap().1;
        duplicate[FIELD][1] = duplicate[FIELD][0].clone();
        assert!(validate_state(&trade, &duplicate).is_err());
    }

    // These authorized fixture records test storage/transport fences, not the
    // current chain-proof queue or dispatch positive path.
    fn publication_source(
        scalar: u8,
        created: u64,
        expiry: u64,
    ) -> (Journal, String, VerifiedEvent) {
        let (mut journal, trade) = seed(scalar);
        let peer = signed_at("RECEIPT_PROPOSE", 3 - scalar, 99, created, expiry);
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        state["peer_receipt_proposals"]
            .as_array_mut()
            .unwrap()
            .push(json!({"event":peer.value(),"received_at_utc":created.to_string()}));
        journal
            .commit_inner(
                &trade,
                revision,
                &state,
                &[],
                CommitAuthority::PeerReceiptProposal,
            )
            .unwrap();
        let event = signed_at("TRADE_RECEIPT", scalar, 99, created, expiry);
        let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
        state[FIELD] = json!([{"event":event.value(),"consented_at_utc":created.to_string(),
            "peer_proposal_id":peer.id(),"first_tip":"11".repeat(32),"second_tip":"22".repeat(32)}]);
        journal
            .commit_inner(
                &trade,
                revision,
                &state,
                &[],
                CommitAuthority::PublicReceipt,
            )
            .unwrap();
        (journal, trade, event)
    }

    fn publication_action(
        journal: &mut Journal,
        trade: &str,
        event: &VerifiedEvent,
        authorized: u64,
    ) -> Result<(), Error> {
        let (revision, mut state) = journal.load(trade)?.unwrap();
        if state.get("public_receipt_publications").is_none() {
            state["public_receipt_publications"] = json!([]);
        }
        state["public_receipt_publications"].as_array_mut().unwrap().push(
            json!({"event_id":event.id(),"authorized_at_utc":authorized.to_string(),"first_tip":"33".repeat(32),"second_tip":"44".repeat(32)}),
        );
        journal.commit_inner(
            trade,
            revision,
            &state,
            &[crate::Action {
                id: event.id().into(),
                payload: json!({"type":"TRADE_RECEIPT","event":event.value()}),
            }],
            CommitAuthority::PublicReceiptPublication,
        )?;
        Ok(())
    }

    #[test]
    fn publication_authority_is_separate_and_ordinary_callbacks_cannot_send_for_either_party() {
        let now = crate::control_utc(0).unwrap();
        for scalar in [1, 2] {
            let (mut journal, trade, event) = publication_source(scalar, now, now + 3600);
            let before = journal.load(&trade).unwrap();
            let action = crate::Action {
                id: event.id().into(),
                payload: json!({"type":"TRADE_RECEIPT","event":event.value()}),
            };
            assert!(journal
                .commit(
                    &trade,
                    before.as_ref().unwrap().0,
                    &before.as_ref().unwrap().1,
                    &[action]
                )
                .is_err());
            publication_action(&mut journal, &trade, &event, now).unwrap();
            assert!(journal
                .pending(&trade)
                .unwrap()
                .iter()
                .any(|a| a.id == event.id()));
            assert!(journal
                .with_pending_action(&trade, event.id(), |_| panic!("generic public send"))
                .unwrap()
                .is_none());
            let revision = journal.load(&trade).unwrap().unwrap().0;
            assert!(journal
                .with_pending_electrum_action(
                    &trade,
                    event.id(),
                    crate::electrum_submission::ElectrumAction::Funding,
                    revision,
                    &json!({"state":"unknown"}),
                    |_| panic!("funds bypass"),
                )
                .unwrap()
                .is_none());
            assert!(journal
                .with_pending_public_receipt_action(&trade, event.id(), |a| a.payload
                    == json!({"type":"TRADE_RECEIPT","event":event.value()}))
                .unwrap()
                .unwrap());
            let ready = before.as_ref().unwrap().1["ready_event_id"]
                .as_str()
                .unwrap();
            assert!(journal
                .with_pending_public_receipt_action(&trade, ready, |_| panic!("non-public effect"))
                .unwrap()
                .is_none());
            let (revision, saved) = journal.load(&trade).unwrap().unwrap();
            let mut bare = saved.clone();
            bare.as_object_mut()
                .unwrap()
                .remove("public_receipt_publications");
            assert_eq!(bare, before.as_ref().unwrap().1);
            for altered in [json!([]), json!([{"event_id":event.id()}])] {
                let mut bad = saved.clone();
                bad["public_receipt_publications"] = altered;
                assert!(journal.commit(&trade, revision, &bad, &[]).is_err());
                assert_eq!(
                    journal.load(&trade).unwrap().unwrap(),
                    (revision, saved.clone())
                );
            }
            assert!(publication_action(&mut journal, &trade, &event, now).is_err());
            journal.ack(&trade, event.id()).unwrap();
            assert!(!journal.has_unacked_action(&trade, event.id()).unwrap());
            assert!(journal.has_unacked_action(&trade, ready).unwrap());
        }
    }

    #[test]
    fn publication_time_risk_and_recovery_hide_actions_and_preserve_history() {
        let now = crate::control_utc(0).unwrap();
        for (created, expiry) in [
            (now - 600, now - 300),
            (now + 600, now + 900),
            (now, now + 3600),
        ] {
            let (mut journal, trade, event) = publication_source(1, created, expiry);
            publication_action(&mut journal, &trade, &event, created).unwrap();
            let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
            if created == now {
                state["watch_reorg_pending"] = json!({"second":true});
                journal.commit(&trade, revision, &state, &[]).unwrap();
            }
            assert!(journal.has_unacked_action(&trade, event.id()).unwrap());
            assert!(journal
                .pending(&trade)
                .unwrap()
                .iter()
                .all(|a| a.id != event.id()));
            assert!(journal
                .with_pending_public_receipt_action(&trade, event.id(), |_| panic!(
                    "invalid action"
                ))
                .unwrap()
                .is_none());
            let package = journal.export_recovery(&trade, &[59; 32]).unwrap();
            let mut restored = Journal::memory().unwrap();
            restored.import_recovery(&package, &[59; 32]).unwrap();
            let (_, saved) = restored.load(&trade).unwrap().unwrap();
            assert_eq!(
                saved["public_receipt_publications"],
                state["public_receipt_publications"]
            );
            assert_eq!(
                saved["local_public_receipts"],
                state["local_public_receipts"]
            );
            assert_eq!(saved["recovery_only"], true);
            assert!(restored.pending(&trade).unwrap().is_empty());
            assert!(publication_action(&mut restored, &trade, &event, created).is_err());
        }
    }

    #[test]
    fn publication_metadata_rejects_unknown_signatures_and_invalid_time_or_tips() {
        let now = crate::control_utc(0).unwrap();
        let (mut journal, trade, event) = publication_source(1, now, now + 3600);
        publication_action(&mut journal, &trade, &event, now).unwrap();
        let (_, saved) = journal.load(&trade).unwrap().unwrap();
        for patch in [
            json!({"event_id":"ab".repeat(32)}),
            json!({"authorized_at_utc":(now-1).to_string()}),
            json!({"authorized_at_utc":(now+3600).to_string()}),
            json!({"first_tip":"AA".repeat(32)}),
            json!({"extra":true}),
        ] {
            let mut bad = saved.clone();
            bad["public_receipt_publications"][0]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(crate::public_receipt_transport::validate_state(&trade, &bad).is_err());
        }
        let mut duplicate = saved;
        let row = duplicate["public_receipt_publications"][0].clone();
        duplicate["public_receipt_publications"]
            .as_array_mut()
            .unwrap()
            .push(row);
        assert!(crate::public_receipt_transport::validate_state(&trade, &duplicate).is_err());
    }
}
