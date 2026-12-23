use crate::{funding::StageFundingError, Error, Journal};
use purity_swap::{ApprovedAssetLimits, SignedAgreement};
use purity_wire::{open_private, verify, VerifyTime};
use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum PrivateSwapError {
    #[error("private message binding rejected")]
    Binding,
    #[error("unsupported private swap message")]
    Unsupported,
    #[error("private envelope rejected")]
    Wire(#[from] purity_wire::Error),
    #[error("journal access rejected")]
    Journal(#[from] Error),
    #[error("funding notice rejected")]
    Funding(#[from] StageFundingError),
}

#[derive(Debug, Clone, Serialize)]
pub struct PrivateMailbox {
    pub recipient_mailbox: String,
    pub recipient_key_id: String,
    pub peer_pubkey: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PrivateSwapReception {
    pub inner_event_id: String,
    pub message_type: String,
    pub changed: bool,
}

fn bound_mailbox(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<(SignedAgreement, PrivateMailbox), PrivateSwapError> {
    journal.current_writer()?;
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let (_, state) = journal.load(trade)?.ok_or(PrivateSwapError::Binding)?;
    let events = crate::validate_transcript_against_state(trade, &state)?
        .ok_or(PrivateSwapError::Binding)?;
    if state["ready_sent"] != true || state["watch_installed"] != true {
        return Err(PrivateSwapError::Binding);
    }
    let local = state["ready_event"]["author_pubkey"]
        .as_str()
        .ok_or(PrivateSwapError::Binding)?;
    let (contact, peer) = if local == events[0].author() {
        (&events[0].value()["payload"]["contact"], events[1].author())
    } else if local == events[1].author() {
        (&events[1].value()["payload"]["contact"], events[0].author())
    } else {
        return Err(PrivateSwapError::Binding);
    };
    if contact["owner_pubkey"] != local
        || contact["recipient_key_id"] != purity_wire::private_key_id(key)?
    {
        return Err(PrivateSwapError::Binding);
    }
    Ok((
        agreement,
        PrivateMailbox {
            recipient_mailbox: contact["recipient_mailbox"]
                .as_str()
                .ok_or(PrivateSwapError::Binding)?
                .into(),
            recipient_key_id: contact["recipient_key_id"]
                .as_str()
                .ok_or(PrivateSwapError::Binding)?
                .into(),
            peer_pubkey: peer.into(),
        },
    ))
}

pub fn private_swap_mailbox(
    journal: &Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    key: &[u8; 32],
) -> Result<PrivateMailbox, PrivateSwapError> {
    bound_mailbox(journal, assets, trade, key).map(|(_, mailbox)| mailbox)
}

/// Receives only authenticated control evidence for an existing agreement.
/// The inner event ID, rather than the transport envelope, governs replay.
pub fn receive_private_swap_event(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    trade: &str,
    raw: &[u8],
    key: &[u8; 32],
    time: VerifyTime,
) -> Result<PrivateSwapReception, PrivateSwapError> {
    let (agreement, mailbox) = bound_mailbox(journal, assets, trade, key)?;
    let outer = verify(raw, time)?;
    if outer.kind() != "PRIVATE"
        || outer.author() != mailbox.peer_pubkey
        || outer.value()["payload"]["recipient_key_id"] != mailbox.recipient_key_id
    {
        return Err(PrivateSwapError::Binding);
    }
    let inner = open_private(&outer, key, &mailbox.recipient_mailbox, time)?;
    let (_, state) = journal.load(trade)?.ok_or(PrivateSwapError::Binding)?;
    if inner.value()["payload"]["trade_id"] != trade
        || inner.value()["payload"]["agreement_id"] != agreement.validated().agreement_id()
        || inner.value()["network_context"] != state["ready_event"]["network_context"]
    {
        return Err(PrivateSwapError::Binding);
    }
    let before = journal.load(trade)?.ok_or(PrivateSwapError::Binding)?.0;
    match inner.kind() {
        "READY" => {
            crate::record_peer_ready(journal, &agreement, &inner, time.now)?;
        }
        "FUNDING_NOTICE" => match inner.value()["payload"]["leg"].as_str() {
            Some("first") => {
                crate::record_peer_first_funding_notice(journal, &agreement, &inner, time.now)?;
            }
            Some("second") => {
                crate::record_peer_second_funding_notice(journal, &agreement, &inner, time.now)?;
            }
            _ => return Err(PrivateSwapError::Binding),
        },
        "ABORT" => {
            crate::record_peer_abort(journal, &agreement, &inner, time.now)?;
        }
        "ABORT_ACK" => {
            crate::record_peer_abort_ack(journal, &agreement, &inner, time.now)?;
        }
        "RECEIPT_PROPOSE" => {
            crate::record_peer_receipt_proposal(journal, &agreement, &inner, time.now)?;
        }
        _ => return Err(PrivateSwapError::Unsupported),
    }
    Ok(PrivateSwapReception {
        inner_event_id: inner.id().into(),
        message_type: inner.kind().into(),
        changed: journal.load(trade)?.ok_or(PrivateSwapError::Binding)?.0 != before,
    })
}
