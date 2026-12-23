use crate::{
    receipt::bound_receipt_state, Action, CommitAuthority, Error, Journal, ReadyDispatchStatus,
    RegtestSettlementReviewRequest, StageFundingError, VerifiedRegtestReceipt,
};
use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};

const FIELD: &str = "local_receipt_proposals";
const LIMIT: usize = 32;

/// Transports an already approved private claim, without granting public receipt
/// signatures or settlement authority. Retry preserves the exact inner event.
pub fn dispatch_pending_receipt_proposal<F>(
    journal: &mut Journal,
    trade: &str,
    send: F,
) -> Result<ReadyDispatchStatus, Error>
where
    F: FnOnce(&Value) -> bool,
{
    journal.current_writer()?;
    let (_, state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    if state["recovery_only"] == true {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    validate_state(trade, &state)?;
    let Some(event) = state[FIELD]
        .as_array()
        .and_then(|records| records.last())
        .map(|record| &record["event"])
    else {
        return Ok(ReadyDispatchStatus::NoPending);
    };
    let id = event["event_id"].as_str().ok_or(Error::Conflict)?;
    if !journal.has_unacked_action(trade, id)? {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    if ["first", "second"].iter().any(|leg| {
        state["watch_reorg_pending"][leg] == true
            || state["settlement_observation_fault"][leg] == true
    }) {
        return Ok(ReadyDispatchStatus::RiskPaused);
    }
    let now = crate::control_utc(0)?;
    if now < purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?
        || !crate::ready_current(event)?
    {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    let result = journal.with_pending_action(trade, id, |action| {
        if action.payload != json!({"type":"RECEIPT_PROPOSE","event":event}) {
            return Err(Error::Conflict);
        }
        if !crate::ready_current(event)?
            || crate::control_utc(0)?
                < purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?
        {
            return Ok(ReadyDispatchStatus::NoPending);
        }
        Ok(if send(&action.payload["event"]) {
            ReadyDispatchStatus::TransportAccepted
        } else {
            ReadyDispatchStatus::Retryable
        })
    })?;
    match result {
        Some(Ok(ReadyDispatchStatus::TransportAccepted)) => {
            journal.ack(trade, id)?;
            Ok(ReadyDispatchStatus::TransportAccepted)
        }
        Some(status) => status,
        None => Ok(ReadyDispatchStatus::NoPending),
    }
}

pub(crate) fn validate_state(id: &str, state: &Value) -> Result<(), Error> {
    let Some(records) = state.get(FIELD) else {
        return Ok(());
    };
    let records = records.as_array().ok_or(Error::Conflict)?;
    if records.is_empty() || records.len() > LIMIT {
        return Err(Error::Conflict);
    }
    let mut ids = std::collections::BTreeSet::new();
    for record in records {
        if record.as_object().is_none_or(|o| o.len() != 4) {
            return Err(Error::Conflict);
        }
        let approved =
            purity_wire::uint(&record["approved_at_utc"]).map_err(|_| Error::Conflict)?;
        let event = purity_wire::verify(
            &purity_wire::canonical(&record["event"]).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: approved,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        crate::receipt_proposal::validate_event(id, state, &event, true, "RECEIPT_PROPOSE")?;
        if event.value()["created_at"] != record["approved_at_utc"]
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
    actions: &[Action],
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let old = previous.and_then(|s| s.get(FIELD));
    let has_action = actions
        .iter()
        .any(|a| a.payload["type"] == "RECEIPT_PROPOSE");
    if old == state.get(FIELD) {
        return if authorized || has_action {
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
        || new.len() != old.len() + 1
        || !new.starts_with(old)
        || actions.len() != 1
        || !has_action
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
    let event = &new.last().unwrap()["event"];
    if actions[0].id != event["event_id"]
        || actions[0].payload != json!({"type":"RECEIPT_PROPOSE","event":event})
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

/// Approves a current private proposal only. Public receipt signatures,
/// publication, inventory release and all funds permissions remain separate.
pub fn prepare_local_receipt_proposal<F>(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
    key: &[u8; 32],
    lifetime_seconds: u64,
    approve: F,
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
        let now = purity_wire::uint(&saved["event"]["created_at"])
            .map_err(|_| StageFundingError::State)?;
        return purity_wire::verify(
            &purity_wire::canonical(&saved["event"]).map_err(|_| StageFundingError::State)?,
            VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .map_err(|_| StageFundingError::State);
    }
    if records.is_some_and(|r| r.len() >= LIMIT) || !approve(&proof) {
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
    let event = crate::control::sign_control(
        &state,
        &author,
        "RECEIPT_PROPOSE",
        json!({"trade_id":request.agreement.validated().trade_id(),"agreement_id":request.agreement.validated().agreement_id(),
        "receipt_id":current.receipt_id(),"receipt_body":current.body()}),
        key,
        lifetime_seconds,
        now,
    )?;
    let mut next = state.clone();
    if next.get(FIELD).is_none() {
        next[FIELD] = json!([]);
    }
    next[FIELD].as_array_mut().ok_or(StageFundingError::State)?.push(json!({
        "event":event.value(),"approved_at_utc":now.to_string(),
        "first_tip":hex::encode(current.review().first.tip),"second_tip":hex::encode(current.review().second.tip)}));
    journal.commit_inner(
        request.agreement.validated().trade_id(),
        revision,
        &next,
        &[Action {
            id: event.id().into(),
            payload: json!({"type":"RECEIPT_PROPOSE","event":event.value()}),
        }],
        CommitAuthority::LocalReceiptProposal,
    )?;
    Ok(event)
}

#[cfg(test)]
mod dispatch_tests {
    use super::*;
    use crate::{ReadyDispatchStatus, SqliteCheckpointStore};
    use std::panic::{catch_unwind, AssertUnwindSafe};

    fn now() -> u64 {
        crate::control_utc(0).unwrap()
    }

    fn seed(journal: &mut Journal, scalar: u8) -> String {
        let values: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let ready = &values[5 + scalar as usize]["event"];
        let trade = ready["payload"]["trade_id"].as_str().unwrap();
        let terms = &values[2]["event"]["payload"]["settlement"];
        journal.commit(trade, 0, &json!({"ready_sent":true,"watch_installed":true,"ready_event":ready,"ready_event_id":ready["event_id"],
            "watch_plan":{"agreement_id":ready["payload"]["agreement_id"],
                "first":{"chain_profile":terms["first"]["chain_profile"],"script_pubkey":format!("0020{}","11".repeat(32)),"from_height":"0","from_block_hash":"22".repeat(32)},
                "second":{"chain_profile":terms["second"]["chain_profile"],"script_pubkey":format!("0020{}","33".repeat(32)),"from_height":"0","from_block_hash":"44".repeat(32)}},
            "signed_agreement_transcript":{"version":"1","verified_at_utc":"1800000001","future_tolerance_seconds":"0",
                "order":values[0]["event"],"take":values[1]["event"],"accept":values[2]["event"]}}),
            &[Action{id:ready["event_id"].as_str().unwrap().into(),payload:json!({"type":"READY","event":ready})}]).unwrap();
        trade.into()
    }

    // A test-only authorized history isolates transport tests from chain proof
    // creation. The invented vector positions are not settlement evidence.
    fn stage(
        journal: &mut Journal,
        trade: &str,
        scalar: u8,
        created: u64,
        expires: u64,
        nonce: u8,
    ) -> VerifiedEvent {
        let values: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let mut body = values[11]["event"].clone();
        body.as_object_mut().unwrap().remove("event_id");
        body.as_object_mut().unwrap().remove("signature");
        body["author_pubkey"] = values[5 + scalar as usize]["event"]["author_pubkey"].clone();
        body["created_at"] = created.to_string().into();
        body["expires_at"] = expires.to_string().into();
        body["nonce"] = hex::encode([nonce; 32]).into();
        let mut key = [0; 32];
        key[31] = scalar;
        let event = purity_wire::sign(
            body,
            &key,
            &[0; 32],
            VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .unwrap();
        let (revision, mut state) = journal.load(trade).unwrap().unwrap();
        if state.get(FIELD).is_none() {
            state[FIELD] = json!([]);
        }
        state[FIELD].as_array_mut().unwrap().push(
            json!({"event":event.value(),"approved_at_utc":created.to_string(),
            "first_tip":"11".repeat(32),"second_tip":"22".repeat(32)}),
        );
        journal
            .commit_inner(
                trade,
                revision,
                &state,
                &[Action {
                    id: event.id().into(),
                    payload: json!({"type":"RECEIPT_PROPOSE","event":event.value()}),
                }],
                CommitAuthority::LocalReceiptProposal,
            )
            .unwrap();
        event
    }

    #[test]
    fn receipt_dispatch_retries_exact_inner_and_acks_only_its_action_for_both_parties() {
        for scalar in [1, 2] {
            let mut journal = Journal::memory().unwrap();
            let trade = seed(&mut journal, scalar);
            assert_eq!(
                dispatch_pending_receipt_proposal(&mut journal, &trade, |_| panic!("no proposal"))
                    .unwrap(),
                ReadyDispatchStatus::NoPending
            );
            let event = stage(&mut journal, &trade, scalar, now() - 1, now() + 300, 1);
            let before = journal.load(&trade).unwrap();
            for _ in 0..2 {
                assert_eq!(
                    dispatch_pending_receipt_proposal(&mut journal, &trade, |sent| {
                        assert_eq!(sent, event.value());
                        false
                    })
                    .unwrap(),
                    ReadyDispatchStatus::Retryable
                );
                assert!(journal.has_unacked_action(&trade, event.id()).unwrap());
                assert_eq!(journal.load(&trade).unwrap(), before);
            }
            assert_eq!(
                dispatch_pending_receipt_proposal(&mut journal, &trade, |sent| {
                    assert_eq!(sent, event.value());
                    true
                })
                .unwrap(),
                ReadyDispatchStatus::TransportAccepted
            );
            assert!(!journal.has_unacked_action(&trade, event.id()).unwrap());
            let ready = before.as_ref().unwrap().1["ready_event_id"]
                .as_str()
                .unwrap();
            assert!(journal.has_unacked_action(&trade, ready).unwrap());
            assert_eq!(journal.load(&trade).unwrap(), before);
            assert_eq!(
                dispatch_pending_receipt_proposal(&mut journal, &trade, |_| panic!("acked"))
                    .unwrap(),
                ReadyDispatchStatus::NoPending
            );
        }
    }

    #[test]
    fn receipt_dispatch_hides_expired_and_future_events_without_renewal_or_ack() {
        for (created, expires) in [(now() - 301, now() - 1), (now() + 60, now() + 360)] {
            let mut journal = Journal::memory().unwrap();
            let trade = seed(&mut journal, 1);
            let event = stage(&mut journal, &trade, 1, created, expires, 1);
            let before = journal.load(&trade).unwrap();
            assert_eq!(
                dispatch_pending_receipt_proposal(&mut journal, &trade, |_| panic!("invalid time"))
                    .unwrap(),
                ReadyDispatchStatus::NoPending
            );
            assert!(journal.has_unacked_action(&trade, event.id()).unwrap());
            assert_eq!(journal.load(&trade).unwrap(), before);
            assert!(journal
                .with_pending_action(&trade, event.id(), |_| panic!(
                    "generic dispatch must also enforce time"
                ))
                .unwrap()
                .is_none());
        }
    }

    #[test]
    fn receipt_dispatch_sends_latest_only_and_keeps_superseded_action() {
        let mut journal = Journal::memory().unwrap();
        let trade = seed(&mut journal, 1);
        let first = stage(&mut journal, &trade, 1, now() - 1, now() + 300, 1);
        let latest = stage(&mut journal, &trade, 1, now() - 1, now() + 300, 2);
        assert_eq!(
            dispatch_pending_receipt_proposal(&mut journal, &trade, |sent| {
                assert_eq!(sent, latest.value());
                true
            })
            .unwrap(),
            ReadyDispatchStatus::TransportAccepted
        );
        assert!(journal.has_unacked_action(&trade, first.id()).unwrap());
        assert_eq!(
            dispatch_pending_receipt_proposal(&mut journal, &trade, |_| panic!("obsolete"))
                .unwrap(),
            ReadyDispatchStatus::NoPending
        );
    }

    #[test]
    fn receipt_dispatch_risk_pause_and_recovery_never_call_transport() {
        for leg in ["first", "second"] {
            let mut journal = Journal::memory().unwrap();
            let trade = seed(&mut journal, 1);
            let event = stage(&mut journal, &trade, 1, now() - 1, now() + 300, 1);
            let (revision, mut state) = journal.load(&trade).unwrap().unwrap();
            state["watch_reorg_pending"] = json!({leg:true});
            state["settlement_observation_fault"] = json!({leg:true});
            journal.commit(&trade, revision, &state, &[]).unwrap();
            let before = journal.load(&trade).unwrap();
            assert_eq!(
                dispatch_pending_receipt_proposal(&mut journal, &trade, |_| panic!("paused"))
                    .unwrap(),
                ReadyDispatchStatus::RiskPaused
            );
            assert_eq!(journal.load(&trade).unwrap(), before);
            assert!(journal.has_unacked_action(&trade, event.id()).unwrap());
            let backup = journal.export_recovery(&trade, &[7; 32]).unwrap();
            let mut restored = Journal::memory().unwrap();
            restored.import_recovery(&backup, &[7; 32]).unwrap();
            let before = restored.load(&trade).unwrap();
            assert_eq!(
                dispatch_pending_receipt_proposal(&mut restored, &trade, |_| panic!("isolated"))
                    .unwrap(),
                ReadyDispatchStatus::NoPending
            );
            assert_eq!(restored.load(&trade).unwrap(), before);
            assert!(restored.pending(&trade).unwrap().is_empty());
        }
    }

    #[test]
    fn receipt_dispatch_acceptance_before_local_ack_restarts_with_exact_event_and_fences_old_writer(
    ) {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("journal");
        let checkpoint = directory.path().join("checkpoint");
        let mut old = Journal::create_guarded(
            &path,
            &[42; 32],
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
        )
        .unwrap();
        let trade = seed(&mut old, 1);
        let event = stage(&mut old, &trade, 1, now() - 1, now() + 300, 1);
        let before = old.load(&trade).unwrap();
        assert!(catch_unwind(AssertUnwindSafe(|| {
            let _ = dispatch_pending_receipt_proposal(&mut old, &trade, |sent| {
                assert_eq!(sent, event.value());
                panic!("transport accepted; local ACK interrupted")
            });
        }))
        .is_err());
        assert!(old.has_unacked_action(&trade, event.id()).unwrap());
        let mut current = Journal::open_guarded(
            &path,
            &[42; 32],
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
        )
        .unwrap();
        assert_eq!(current.load(&trade).unwrap(), before);
        assert!(
            dispatch_pending_receipt_proposal(&mut old, &trade, |_| panic!("stale writer"))
                .is_err()
        );
        assert_eq!(
            dispatch_pending_receipt_proposal(&mut current, &trade, |sent| {
                assert_eq!(sent, event.value());
                true
            })
            .unwrap(),
            ReadyDispatchStatus::TransportAccepted
        );
        assert_eq!(current.load(&trade).unwrap(), before);
    }
}
