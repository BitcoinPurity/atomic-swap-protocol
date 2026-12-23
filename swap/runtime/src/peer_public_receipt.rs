use crate::{CommitAuthority, Error, Journal};
use purity_swap::SignedAgreement;
use purity_wire::VerifiedEvent;
use serde_json::Value;

const FIELD: &str = "peer_public_receipts";

pub(crate) fn validate_state(id: &str, state: &Value) -> Result<(), Error> {
    crate::receipt_proposal::validate_peer_state(id, state, FIELD, "TRADE_RECEIPT")
}

pub(crate) fn validate_transition(
    previous: Option<&Value>,
    state: &Value,
    actions: &[crate::Action],
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    crate::receipt_proposal::validate_peer_transition(
        previous, state, actions, restoring, authorized, FIELD,
    )
}

/// Stores a counterparty signature claim without granting settlement, inventory,
/// signing or transport authority. Current two-chain evidence remains separate.
pub fn record_peer_public_trade_receipt(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    receipt: &VerifiedEvent,
    now_utc: u64,
) -> Result<bool, Error> {
    crate::receipt_proposal::record_peer_claim(
        journal,
        agreement,
        receipt,
        now_utc,
        FIELD,
        "TRADE_RECEIPT",
        CommitAuthority::PeerPublicReceipt,
    )
}

/// Rechecks both signatures against fresh bound chain evidence. The returned
/// observation is not durable settlement authority or any action permission.
pub fn review_public_trade_receipt_pair(
    request: &crate::RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut Journal,
) -> Result<(crate::VerifiedRegtestReceipt, [VerifiedEvent; 2]), crate::StageFundingError> {
    let (_, state) = crate::receipt::bound_receipt_state(journal, request, order)?;
    if state["local_public_receipts"]
        .as_array()
        .is_none_or(|v| v.is_empty())
        || state[FIELD].as_array().is_none_or(|v| v.is_empty())
    {
        return Err(crate::StageFundingError::State);
    }
    let proof = crate::observe_regtest_receipt(request, order, journal)?;
    let (_, state) = crate::receipt::bound_receipt_state(journal, request, order)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| crate::StageFundingError::State)?
        .as_secs();
    let upper = now
        .checked_add(request.clock_uncertainty_seconds)
        .ok_or(crate::StageFundingError::LocalPolicy)?;
    let find = |field: &str, own: bool| -> Result<VerifiedEvent, crate::StageFundingError> {
        for record in state[field]
            .as_array()
            .ok_or(crate::StageFundingError::State)?
            .iter()
            .rev()
        {
            if record["event"]["payload"]["receipt_id"] != proof.receipt_id() {
                continue;
            }
            let event = purity_wire::verify(
                &purity_wire::canonical(&record["event"])
                    .map_err(|_| crate::StageFundingError::State)?,
                purity_wire::VerifyTime {
                    now,
                    future_tolerance: 0,
                },
            )
            .map_err(|_| crate::StageFundingError::State)?;
            if purity_wire::uint(&event.value()["expires_at"])
                .map_err(|_| crate::StageFundingError::State)?
                <= upper
            {
                return Err(crate::StageFundingError::State);
            }
            crate::receipt_proposal::validate_event(
                request.agreement.validated().trade_id(),
                &state,
                &event,
                own,
                "TRADE_RECEIPT",
            )?;
            return Ok(event);
        }
        Err(crate::StageFundingError::State)
    };
    let pair = [find("local_public_receipts", true)?, find(FIELD, false)?];
    proof.validate_pair(&pair[0], &pair[1])?;
    Ok((proof, pair))
}
