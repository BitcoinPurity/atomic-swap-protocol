use crate::{Error, Journal, ReadyDispatchStatus};
use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_swap::ApprovedAssetLimits;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeSet,
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[derive(Debug, thiserror::Error)]
pub enum PrivateRelayDispatchError {
    #[error("private control configuration or binding rejected")]
    Binding,
    #[error("control encryption unavailable")]
    Encryption,
    #[error("journal access rejected")]
    Journal(#[from] Error),
}

#[derive(Clone, Copy, Debug)]
pub enum PrivateControlKind {
    Ready,
    Abort,
    AbortAck,
    FundingNotice,
    ReceiptPropose,
}
impl PrivateControlKind {
    pub fn message_type(self) -> &'static str {
        match self {
            Self::Ready => "READY",
            Self::Abort => "ABORT",
            Self::AbortAck => "ABORT_ACK",
            Self::FundingNotice => "FUNDING_NOTICE",
            Self::ReceiptPropose => "RECEIPT_PROPOSE",
        }
    }
    fn event(self, state: &Value) -> Option<&Value> {
        match self {
            Self::Ready => state.get("ready_event"),
            Self::Abort => state.get("local_abort_event"),
            Self::AbortAck => state.get("local_abort_ack_event"),
            Self::FundingNotice => state.get("local_funding_notice_event"),
            Self::ReceiptPropose => state["local_receipt_proposals"]
                .as_array()
                .and_then(|records| records.last())
                .and_then(|record| record.get("event")),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct PrivateSender {
    pub author_pubkey: String,
    pub agreement_id: String,
    pub network_context: String,
    pub recipient_mailbox: String,
    pub recipient_key_id: String,
}

#[derive(Debug, Serialize)]
pub struct PrivateControlDispatch {
    pub message_type: &'static str,
    pub status: &'static str,
    pub attempts: usize,
    pub accepted_relays: usize,
}

fn bound_sender(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<(PrivateSender, Value), PrivateRelayDispatchError> {
    journal.current_writer()?;
    crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let (_, state) = journal
        .load(trade)?
        .ok_or(PrivateRelayDispatchError::Binding)?;
    let events = crate::validate_transcript_against_state(trade, &state)?
        .ok_or(PrivateRelayDispatchError::Binding)?;
    let local = if let Some(ready) = state.get("ready_event") {
        if state["ready_sent"] != true || state["watch_installed"] != true {
            return Err(PrivateRelayDispatchError::Binding);
        }
        crate::verify_ready_event(ready, trade)?
    } else {
        if state["recovery_only"] != true {
            crate::maker::validate_unreleased_maker_source(trade, &state)?;
        }
        let abort = state
            .get("local_abort_event")
            .ok_or(PrivateRelayDispatchError::Binding)?;
        let created = purity_wire::uint(&abort["created_at"])
            .map_err(|_| PrivateRelayDispatchError::Binding)?;
        let event = purity_wire::verify(
            &purity_wire::canonical(abort).map_err(|_| PrivateRelayDispatchError::Binding)?,
            purity_wire::VerifyTime {
                now: created,
                future_tolerance: 0,
            },
        )
        .map_err(|_| PrivateRelayDispatchError::Binding)?;
        if event.kind() != "ABORT"
            || event.author() != events[0].author()
            || abort["payload"]["trade_id"] != trade
            || abort["payload"]["agreement_id"] != events[2].value()["payload"]["agreement_id"]
            || abort["network_context"] != events[2].value()["network_context"]
        {
            return Err(PrivateRelayDispatchError::Binding);
        }
        event
    };
    let pair = Keypair::from_seckey_slice(&Secp256k1::new(), key)
        .map_err(|_| PrivateRelayDispatchError::Binding)?;
    let author = pair.x_only_public_key().0.to_string();
    if author != local.author() {
        return Err(PrivateRelayDispatchError::Binding);
    }
    let peer = if author == events[0].author() {
        &events[1]
    } else if author == events[1].author() {
        &events[0]
    } else {
        return Err(PrivateRelayDispatchError::Binding);
    };
    let contact = peer.value()["payload"]["contact"].clone();
    if contact["owner_pubkey"] != peer.author() {
        return Err(PrivateRelayDispatchError::Binding);
    }
    Ok((
        PrivateSender {
            author_pubkey: author,
            agreement_id: events[2].value()["payload"]["agreement_id"]
                .as_str()
                .ok_or(PrivateRelayDispatchError::Binding)?
                .into(),
            network_context: events[2].value()["network_context"]
                .as_str()
                .ok_or(PrivateRelayDispatchError::Binding)?
                .into(),
            recipient_mailbox: contact["recipient_mailbox"]
                .as_str()
                .ok_or(PrivateRelayDispatchError::Binding)?
                .into(),
            recipient_key_id: contact["recipient_key_id"]
                .as_str()
                .ok_or(PrivateRelayDispatchError::Binding)?
                .into(),
        },
        contact,
    ))
}

pub fn private_swap_sender(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<PrivateSender, PrivateRelayDispatchError> {
    bound_sender(journal, assets, trade, key).map(|(sender, _)| sender)
}

/// Encapsulates the exact durable control event inside its existing writer fence.
/// Every configured relay receives the same ciphertext; any ACK is transport only.
pub fn dispatch_private_relay_control(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    kind: PrivateControlKind,
    urls: &[String],
    key: &[u8; 32],
) -> Result<PrivateControlDispatch, PrivateRelayDispatchError> {
    if urls.is_empty()
        || urls.len() > 4
        || urls.iter().collect::<BTreeSet<_>>().len() != urls.len()
        || urls.iter().any(|url| !crate::valid_private_relay_url(url))
    {
        return Err(PrivateRelayDispatchError::Binding);
    }
    let (sender, contact) = bound_sender(journal, assets, trade, key)?;
    let (_, state) = journal
        .load(trade)?
        .ok_or(PrivateRelayDispatchError::Binding)?;
    let mut report = PrivateControlDispatch {
        message_type: kind.message_type(),
        status: "no_pending",
        attempts: 0,
        accepted_relays: 0,
    };
    if state["recovery_only"] == true {
        report.status = "isolated";
        return Ok(report);
    }
    let Some(event) = kind.event(&state) else {
        return Ok(report);
    };
    if matches!(
        kind,
        PrivateControlKind::Ready | PrivateControlKind::FundingNotice
    ) {
        if state["funding_cancel_requested"] == true
            || state.get("peer_abort_event").is_some()
            || state.get("local_abort_event").is_some()
        {
            return Ok(report);
        }
        if state["watch_reorg_pending"]["first"] == true
            || state["watch_reorg_pending"]["second"] == true
        {
            report.status = "risk_paused";
            return Ok(report);
        }
    }
    if matches!(kind, PrivateControlKind::ReceiptPropose)
        && ["first", "second"].iter().any(|leg| {
            state["watch_reorg_pending"][leg] == true
                || state["settlement_observation_fault"][leg] == true
        })
    {
        report.status = "risk_paused";
        return Ok(report);
    }
    let id = event["event_id"]
        .as_str()
        .ok_or(PrivateRelayDispatchError::Binding)?;
    if !journal.has_unacked_action(trade, id)? {
        return Ok(report);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| PrivateRelayDispatchError::Binding)?
        .as_secs();
    if now
        >= purity_wire::uint(&event["expires_at"])
            .map_err(|_| PrivateRelayDispatchError::Binding)?
    {
        report.status = "expired";
        return Ok(report);
    }
    if now
        < purity_wire::uint(&event["created_at"]).map_err(|_| PrivateRelayDispatchError::Binding)?
    {
        return Err(PrivateRelayDispatchError::Binding);
    }
    let mut failure = None;
    let mut send = |event: &Value| {
        let prepare = || -> Result<purity_wire::VerifiedEvent, PrivateRelayDispatchError> {
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|_| PrivateRelayDispatchError::Binding)?
                .as_secs();
            let time = purity_wire::VerifyTime {
                now,
                future_tolerance: 120,
            };
            let inner = purity_wire::verify(
                &purity_wire::canonical(event).map_err(|_| PrivateRelayDispatchError::Binding)?,
                time,
            )
            .map_err(|_| PrivateRelayDispatchError::Binding)?;
            if inner.kind() != kind.message_type()
                || inner.author() != sender.author_pubkey
                || inner.value()["payload"]["trade_id"] != trade
                || inner.value()["network_context"] != sender.network_context
                || inner.value()["payload"]["agreement_id"] != sender.agreement_id
            {
                return Err(PrivateRelayDispatchError::Binding);
            }
            let mut nonce = Zeroizing::new([0u8; 32]);
            let mut entropy = Zeroizing::new([0u8; 32]);
            let mut aux = Zeroizing::new([0u8; 32]);
            for bytes in [&mut *nonce, &mut *entropy, &mut *aux] {
                getrandom::getrandom(bytes).map_err(|_| PrivateRelayDispatchError::Encryption)?;
            }
            purity_wire::seal_private(
                &inner,
                &contact,
                purity_wire::SealKeys {
                    signing_key: key,
                    nonce: &nonce,
                    entropy: &entropy,
                    aux: &aux,
                },
                time,
            )
            .map_err(|_| PrivateRelayDispatchError::Encryption)
        };
        let outer = match prepare() {
            Ok(outer) => outer,
            Err(error) => {
                failure = Some(error);
                return false;
            }
        };
        for url in urls {
            report.attempts += 1;
            if crate::publish_private_relay_event(url, &outer).unwrap_or(false) {
                report.accepted_relays += 1;
            }
        }
        report.accepted_relays > 0
    };
    let status = match kind {
        PrivateControlKind::Ready => crate::dispatch_pending_ready(journal, trade, &mut send),
        PrivateControlKind::Abort => crate::dispatch_pending_abort(journal, trade, now, &mut send),
        PrivateControlKind::AbortAck => {
            crate::dispatch_pending_abort_ack(journal, trade, now, &mut send)
        }
        PrivateControlKind::FundingNotice => {
            crate::dispatch_pending_local_funding_notice(journal, trade, now, &mut send)
        }
        PrivateControlKind::ReceiptPropose => {
            crate::dispatch_pending_receipt_proposal(journal, trade, &mut send)
        }
    }?;
    if let Some(error) = failure {
        return Err(error);
    }
    report.status = match status {
        ReadyDispatchStatus::NoPending => "no_pending",
        ReadyDispatchStatus::RiskPaused => "risk_paused",
        ReadyDispatchStatus::Retryable => "retryable",
        ReadyDispatchStatus::TransportAccepted => "transport_accepted",
    };
    Ok(report)
}
