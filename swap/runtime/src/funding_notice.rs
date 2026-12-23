use crate::{Action, CommitAuthority, Error, Journal, ReadyDispatchStatus};
use bitcoin::{consensus::deserialize, Transaction};
use purity_swap::ApprovedAssetLimits;
use purity_wire::{VerifiedEvent, VerifyTime};
use serde_json::{json, Value};
use zeroize::Zeroizing;

fn notice_payload(trade: &str, state: &Value) -> Result<Value, Error> {
    let transcript =
        crate::validate_transcript_against_state(trade, state)?.ok_or(Error::Conflict)?;
    let terms = &transcript[2].value()["payload"]["settlement"];
    let local = crate::verify_ready_event(&state["ready_event"], trade)?;
    let peer = crate::verify_ready_event(&state["peer_ready_event"], trade)?;
    let (leg, pair, expected_author) = match local.value()["payload"]["sender_role"].as_str() {
        Some("Initiator") => (
            "first",
            json!([local.value(), peer.value()]),
            if terms["initiator_party"] == "maker" {
                &terms["maker_pubkey"]
            } else {
                &terms["taker_pubkey"]
            },
        ),
        Some("Participant") => (
            "second",
            json!([peer.value(), local.value()]),
            if terms["initiator_party"] == "maker" {
                &terms["taker_pubkey"]
            } else {
                &terms["maker_pubkey"]
            },
        ),
        _ => return Err(Error::Conflict),
    };
    let script = hex::decode(
        state["watch_plan"][leg]["script_pubkey"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let amount = purity_wire::uint(&terms[leg]["amount"]).map_err(|_| Error::Conflict)?;
    let raw = hex::decode(
        state["frozen_funding"]["raw_hex"]
            .as_str()
            .ok_or(Error::Conflict)?,
    )
    .map_err(|_| Error::Conflict)?;
    let funding: Transaction = deserialize(&raw).map_err(|_| Error::Conflict)?;
    let txid = funding.compute_txid().to_string();
    if state["ready_sent"] != true
        || state["watch_installed"] != true
        || local.author() != expected_author
        || local.author() == peer.author()
        || local.value()["payload"]["sender_role"] == peer.value()["payload"]["sender_role"]
        || local.value()["network_context"] != peer.value()["network_context"]
        || local.value()["payload"]["agreement_id"] != peer.value()["payload"]["agreement_id"]
        || state["watch_plan"][leg]["chain_profile"] != terms[leg]["chain_profile"]
        || state["frozen_funding"]["txid"] != txid
        || script.len() != 34
        || script[..2] != [0, 32]
    {
        return Err(Error::Conflict);
    }
    let mut outputs = funding.output.iter().enumerate().filter(|(_, output)| {
        output.value.to_sat() == amount && output.script_pubkey.as_bytes() == script
    });
    let vout =
        u32::try_from(outputs.next().ok_or(Error::Conflict)?.0).map_err(|_| Error::Conflict)?;
    if outputs.next().is_some() {
        return Err(Error::Conflict);
    }
    Ok(
        json!({"trade_id":trade,"agreement_id":local.value()["payload"]["agreement_id"],
        "leg":leg,"txid":txid,"vout":vout.to_string(),"amount":amount.to_string(),
        "script_hash":hex::encode(&script[2..]),"ready_events":pair}),
    )
}

pub(crate) fn validate_local_funding_notice(trade: &str, state: &Value) -> Result<(), Error> {
    let Some(event) = state.get("local_funding_notice_event") else {
        return if state.get("local_funding_notice_event_id").is_none() {
            Ok(())
        } else {
            Err(Error::Conflict)
        };
    };
    let created = purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?;
    let verified = purity_wire::verify(
        &purity_wire::canonical(event).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now: created,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    let expected = notice_payload(trade, state)?;
    let terms = &state["signed_agreement_transcript"]["accept"]["payload"]["settlement"];
    let cutoff_field = if expected["leg"] == "first" {
        "first_funding_utc"
    } else {
        "second_funding_utc"
    };
    let cutoff =
        purity_wire::uint(&terms["deadlines"][cutoff_field]).map_err(|_| Error::Conflict)?;
    if verified.kind() != "FUNDING_NOTICE"
        || state["local_funding_notice_event_id"] != verified.id()
        || event["payload"] != expected
        || event["author_pubkey"] != state["ready_event"]["author_pubkey"]
        || event["network_context"] != state["ready_event"]["network_context"]
        || created < purity_wire::uint(&state["staged_at_utc"]).map_err(|_| Error::Conflict)?
        || created >= cutoff
    {
        return Err(Error::Conflict);
    }
    for ready in expected["ready_events"].as_array().ok_or(Error::Conflict)? {
        purity_wire::verify(
            &purity_wire::canonical(ready).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
    }
    Ok(())
}

/// Creates one immutable identity-signed claim; it grants no funds authority.
pub fn prepare_local_funding_notice(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
    lifetime_seconds: u64,
    now_utc: u64,
) -> Result<VerifiedEvent, Error> {
    crate::private_swap_sender(journal, assets, trade, key).map_err(|error| match error {
        crate::PrivateRelayDispatchError::Journal(error) => error,
        _ => Error::Conflict,
    })?;
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let (revision, mut state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    if state["recovery_only"] == true {
        return Err(Error::Conflict);
    }
    if let Some(event) = state.get("local_funding_notice_event") {
        validate_local_funding_notice(trade, &state)?;
        return purity_wire::verify(
            &purity_wire::canonical(event).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: purity_wire::uint(&event["created_at"]).map_err(|_| Error::Conflict)?,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict);
    }
    if lifetime_seconds == 0
        || lifetime_seconds > 3600
        || state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
        || ["first", "second"]
            .into_iter()
            .any(|leg| state["watch_reorg_pending"][leg] == true)
    {
        return Err(Error::Conflict);
    }
    let now = crate::control_utc(now_utc)?;
    let payload = notice_payload(trade, &state)?;
    let cutoff = if payload["leg"] == "first" {
        agreement.validated().first_funding_utc()
    } else {
        agreement.validated().second_funding_utc()
    };
    if now >= cutoff
        || now < purity_wire::uint(&state["staged_at_utc"]).map_err(|_| Error::Conflict)?
    {
        return Err(Error::Conflict);
    }
    let ready = |index: usize| {
        purity_wire::verify(
            &purity_wire::canonical(&payload["ready_events"][index])
                .map_err(|_| Error::Conflict)?,
            VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)
    };
    agreement
        .validate_ready_pair(&ready(0)?, &ready(1)?, now)
        .map_err(|_| Error::Conflict)?;
    // The full settlement validator, rather than the signed claim, binds this output.
    let outpoint = crate::owned_frozen_regtest_htlc_outpoint(journal, &agreement)
        .map_err(|_| Error::Conflict)?;
    if payload["txid"] != outpoint.txid.to_string()
        || purity_wire::uint(&payload["vout"]).ok() != Some(u64::from(outpoint.vout))
    {
        return Err(Error::Conflict);
    }
    let mut nonce = Zeroizing::new([0; 32]);
    let mut aux = Zeroizing::new([0; 32]);
    getrandom::getrandom(&mut *nonce).map_err(|_| Error::Storage)?;
    getrandom::getrandom(&mut *aux).map_err(|_| Error::Storage)?;
    let mut expires = now.checked_add(lifetime_seconds).ok_or(Error::Conflict)?;
    if payload["leg"] == "first" {
        // The Participant relies on this notice until its own funding cutoff,
        // which can follow the first leg's confirmation by more than an hour.
        expires = expires.max(agreement.validated().second_funding_utc());
    }
    let event = purity_wire::sign(json!({"protocol":"purity-swap","protocol_version":"1",
        "message_type":"FUNDING_NOTICE","network_context":state["ready_event"]["network_context"],
        "author_pubkey":state["ready_event"]["author_pubkey"],"created_at":now.to_string(),
        "expires_at":expires.to_string(),"nonce":hex::encode(*nonce),"extensions":[],"payload":payload}),
        key, &aux, VerifyTime {now,future_tolerance:0}).map_err(|_| Error::Conflict)?;
    state["local_funding_notice_event"] = event.value().clone();
    state["local_funding_notice_event_id"] = event.id().into();
    journal.commit_inner(
        trade,
        revision,
        &state,
        &[Action {
            id: event.id().into(),
            payload: json!({"type":"FUNDING_NOTICE","event":event.value()}),
        }],
        CommitAuthority::LocalFundingNotice,
    )?;
    Ok(event)
}

pub fn dispatch_pending_local_funding_notice<F>(
    journal: &mut Journal,
    trade: &str,
    now_utc: u64,
    send: F,
) -> Result<ReadyDispatchStatus, Error>
where
    F: FnOnce(&Value) -> bool,
{
    journal.current_writer()?;
    let (_, state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    if state["recovery_only"] == true {
        return Err(Error::Conflict);
    }
    validate_local_funding_notice(trade, &state)?;
    let Some(event) = state.get("local_funding_notice_event") else {
        return Ok(ReadyDispatchStatus::NoPending);
    };
    let id = event["event_id"].as_str().ok_or(Error::Conflict)?;
    if !journal.has_unacked_action(trade, id)? {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    if state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some()
    {
        return Ok(ReadyDispatchStatus::NoPending);
    }
    if ["first", "second"]
        .into_iter()
        .any(|leg| state["watch_reorg_pending"][leg] == true)
    {
        return Ok(ReadyDispatchStatus::RiskPaused);
    }
    let now = crate::control_utc(now_utc)?;
    purity_wire::verify(
        &purity_wire::canonical(event).map_err(|_| Error::Conflict)?,
        VerifyTime {
            now,
            future_tolerance: 0,
        },
    )
    .map_err(|_| Error::Conflict)?;
    let result = journal.with_pending_action(trade, id, |action| {
        purity_wire::verify(
            &purity_wire::canonical(event).map_err(|_| Error::Conflict)?,
            VerifyTime {
                now: crate::control_utc(now_utc)?,
                future_tolerance: 0,
            },
        )
        .map_err(|_| Error::Conflict)?;
        if action.payload.as_object().map(|v| v.len()) != Some(2)
            || action.payload["type"] != "FUNDING_NOTICE"
            || action.payload["event"] != *event
        {
            return Err(Error::Conflict);
        }
        Ok(if send(event) {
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
        Some(result) => result,
        None => Ok(ReadyDispatchStatus::NoPending),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notice_creation_preserves_storage_errors_from_identity_preflight() {
        let mut journal = Journal::memory().unwrap();
        journal
            .connection
            .execute("DROP TABLE writer_fence", [])
            .unwrap();
        let assets = ApprovedAssetLimits {
            base_asset_profile: "base",
            quote_asset_profile: "quote",
            base_chain_profile: "first",
            quote_chain_profile: "second",
            base_max_money: 1,
            quote_max_money: 1,
            base_dust: 1,
            quote_dust: 1,
        };
        assert!(matches!(
            prepare_local_funding_notice(&mut journal, &assets, "trade", &[1; 32], 3600, 0,),
            Err(Error::Storage)
        ));
    }
}
