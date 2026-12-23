use crate::{
    settlement::{
        electrum_settlement_position, electrum_settlement_witnesses, signed_settlement_floor,
    },
    RegtestRecoverySource, RegtestSettlementReviewRequest, StageFundingError,
};
use bitcoin::OutPoint;
use purity_chain_backends::{ObservationSource, TransactionLocation, TransactionObservation};
use purity_swap::{
    evaluate_settlement, SettlementChainEvidence, SettlementOutcome, SettlementPolicy,
    SettlementReview, SignedAgreement, ValidatedLeg,
};
use purity_wire::VerifiedEvent;
use serde_json::{json, Value};

#[derive(Clone, Copy)]
pub struct RegtestReceiptLegProof<'a> {
    pub funding: &'a TransactionObservation,
    pub redeem: &'a TransactionObservation,
    pub funding_height: u64,
    pub redeem_height: u64,
    pub redeem_block_mtp: u64,
    pub funding_vout: u32,
}

pub struct RegtestReceiptRequest<'a> {
    pub agreement: &'a SignedAgreement,
    pub order: &'a VerifiedEvent,
    pub first: RegtestReceiptLegProof<'a>,
    pub second: RegtestReceiptLegProof<'a>,
    pub policy: &'a SettlementPolicy,
    pub recent_reorg_depth: [u32; 2],
    pub utc_lower: u64,
    pub utc_upper: u64,
}

/// Conditional evidence under caller-approved active regtest paths, not a
/// publication consent, inventory decision or authorization for money actions.
pub struct VerifiedRegtestReceipt {
    body: Value,
    receipt_id: String,
    network_context: String,
    review: SettlementReview,
}
impl VerifiedRegtestReceipt {
    pub fn body(&self) -> &Value {
        &self.body
    }
    pub fn receipt_id(&self) -> &str {
        &self.receipt_id
    }
    pub fn review(&self) -> &SettlementReview {
        &self.review
    }
    pub fn validate_pair(
        &self,
        first: &VerifiedEvent,
        second: &VerifiedEvent,
    ) -> Result<(), StageFundingError> {
        let parties = [
            self.body["maker_pubkey"].as_str(),
            self.body["taker_pubkey"].as_str(),
        ];
        if first.author() == second.author()
            || [first, second].iter().any(|event| {
                event.kind() != "TRADE_RECEIPT"
                    || event.value()["protocol"] != "purity-order"
                    || event.value()["protocol_version"] != "1"
                    || !parties.contains(&Some(event.author()))
                    || event.value()["network_context"] != self.network_context
                    || event.value()["payload"]["receipt_id"] != self.receipt_id
                    || event.value()["payload"]["receipt_body"] != self.body
            })
        {
            return Err(StageFundingError::State);
        }
        Ok(())
    }
}
fn leg_evidence(
    proof: RegtestReceiptLegProof<'_>,
    term: &ValidatedLeg,
    recent_reorg_depth: u32,
) -> Result<(Value, SettlementChainEvidence), StageFundingError> {
    let tip = &proof.funding.tip;
    if tip.source != ObservationSource::Electrum
        || tip.profile != term.chain_profile
        || !tip.same_chain_state(&proof.redeem.tip)
        || tip.observed_at_utc != proof.redeem.tip.observed_at_utc
        || tip.height > u64::from(u32::MAX)
        || tip.chainwork != format!("{:064x}", (tip.height + 1) * 2)
        || proof.funding_height > proof.redeem_height
        || proof.redeem_block_mtp == 0
        || proof.redeem_block_mtp > tip.mtp
        || proof.redeem_height == tip.height && proof.redeem_block_mtp != tip.mtp
        || proof.funding.transaction.is_coinbase()
    {
        return Err(StageFundingError::State);
    }
    let locate = |observation: &TransactionObservation, height: u64| {
        let TransactionLocation::Confirmed {
            block,
            confirmations,
        } = observation.location
        else {
            return Err(StageFundingError::State);
        };
        if height == 0
            || height > tip.height
            || confirmations != tip.height - height + 1
            || height == tip.height && block.to_string() != tip.tip_hash
        {
            return Err(StageFundingError::State);
        }
        Ok((block, confirmations))
    };
    let (funding_block, _) = locate(proof.funding, proof.funding_height)?;
    let (redeem_block, confirmations) = locate(proof.redeem, proof.redeem_height)?;
    if (proof.funding_height == proof.redeem_height) != (funding_block == redeem_block) {
        return Err(StageFundingError::State);
    }
    let funding_txid = proof.funding.transaction.compute_txid();
    let redeem_txid = proof.redeem.transaction.compute_txid();
    let output = proof
        .funding
        .transaction
        .output
        .get(proof.funding_vout as usize)
        .ok_or(StageFundingError::State)?;
    if output.value.to_sat() != term.amount {
        return Err(StageFundingError::State);
    }
    term.htlc
        .verify_signed_spend(
            &proof.redeem.transaction,
            OutPoint::new(funding_txid, proof.funding_vout),
            output,
            false,
        )
        .map_err(StageFundingError::Binding)?;
    let paid = &proof.redeem.transaction.output[0];
    let fee = term
        .amount
        .checked_sub(paid.value.to_sat())
        .ok_or(StageFundingError::State)?;
    if paid.script_pubkey != term.payout_script
        || paid.value.to_sat() < term.min_net_amount
        || fee > term.fee_cap
    {
        return Err(StageFundingError::State);
    }
    let body = json!({"funding_txid":funding_txid.to_string(),"funding_vout":proof.funding_vout.to_string(),
        "redeem_txid":redeem_txid.to_string(),"block_hash":redeem_block.to_string(),
        "block_height":proof.redeem_height.to_string(),"block_mtp":proof.redeem_block_mtp.to_string()});
    let bytes = |hex: &str| -> Result<[u8; 32], StageFundingError> {
        hex::decode(hex)
            .map_err(|_| StageFundingError::State)?
            .try_into()
            .map_err(|_| StageFundingError::State)
    };
    let mut chainwork_delta = [0; 32];
    chainwork_delta[24..].copy_from_slice(&(confirmations * 2).to_be_bytes());
    let evidence = SettlementChainEvidence {
        profile: bytes(&term.chain_profile)?,
        tip: bytes(&tip.tip_hash)?,
        funding_txid: bytes(&funding_txid.to_string())?,
        funding_vout: proof.funding_vout,
        spending_txid: bytes(&redeem_txid.to_string())?,
        spending_block: bytes(&redeem_block.to_string())?,
        refund: false,
        confirmations: u32::try_from(confirmations).map_err(|_| StageFundingError::State)?,
        chainwork_delta,
        recent_reorg_depth,
        observed_utc: tip.observed_at_utc,
    };
    Ok((body, evidence))
}
pub fn verify_regtest_receipt(
    request: &RegtestReceiptRequest<'_>,
) -> Result<VerifiedRegtestReceipt, StageFundingError> {
    let terms = request.agreement.validated();
    let value = terms.terms();
    if request.order.kind() != "ORDER"
        || request.order.id() != value["order_id"]
        || request.order.author() != value["maker_pubkey"]
        || request.order.value()["payload"]["context"] != value["context"]
    {
        return Err(StageFundingError::State);
    }
    signed_settlement_floor(
        request.agreement,
        &terms.first().chain_profile,
        &request.policy.first,
    )?;
    signed_settlement_floor(
        request.agreement,
        &terms.second().chain_profile,
        &request.policy.second,
    )?;
    let (first, first_evidence) =
        leg_evidence(request.first, terms.first(), request.recent_reorg_depth[0])?;
    let (second, second_evidence) = leg_evidence(
        request.second,
        terms.second(),
        request.recent_reorg_depth[1],
    )?;
    let review = evaluate_settlement(
        request.policy,
        &first_evidence,
        &second_evidence,
        request.utc_lower,
        request.utc_upper,
    )
    .map_err(StageFundingError::Binding)?;
    if review.outcome != SettlementOutcome::Redeemed {
        return Err(StageFundingError::State);
    }
    receipt_from_legs(request.agreement, request.order, first, second, review)
}

fn receipt_from_legs(
    agreement: &SignedAgreement,
    order: &VerifiedEvent,
    first: Value,
    second: Value,
    review: SettlementReview,
) -> Result<VerifiedRegtestReceipt, StageFundingError> {
    let terms = agreement.validated();
    let value = terms.terms();
    let (base, quote) = if terms.first().chain_profile == value["context"]["base_chain_profile"] {
        (terms.first().amount, terms.second().amount)
    } else {
        (terms.second().amount, terms.first().amount)
    };
    let mtp = purity_wire::uint(&first["block_mtp"])
        .map_err(|_| StageFundingError::State)?
        .max(purity_wire::uint(&second["block_mtp"]).map_err(|_| StageFundingError::State)?);
    let body = json!({"receipt_version":"1","trade_id":terms.trade_id(),"order_id":value["order_id"],
        "agreement_id":terms.agreement_id(),"maker_pubkey":value["maker_pubkey"],"taker_pubkey":value["taker_pubkey"],
        "context":value["context"],"base_amount":base.to_string(),"quote_amount":quote.to_string(),
        "price":order.value()["payload"]["price"],"first":first,"second":second,"settled_time_mtp":mtp.to_string()});
    Ok(VerifiedRegtestReceipt {
        receipt_id: purity_wire::digest("Purity/Receipt/v1", &body)
            .map_err(|_| StageFundingError::State)?,
        network_context: order.value()["network_context"]
            .as_str()
            .ok_or(StageFundingError::State)?
            .to_owned(),
        body,
        review,
    })
}

pub(super) fn bound_receipt_state(
    journal: &crate::Journal,
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
) -> Result<(u64, Value), StageFundingError> {
    journal.current_writer()?;
    let terms = request.agreement.validated();
    let (revision, state) = journal
        .load(terms.trade_id())?
        .ok_or(StageFundingError::State)?;
    let events = crate::validate_transcript_against_state(terms.trade_id(), &state)?
        .ok_or(StageFundingError::State)?;
    if events[0].value() != order.value()
        || events[2].id() != request.agreement.accept_event_id()
        || events[2].value()["payload"]["settlement"] != *terms.terms()
        || state["recovery_only"] == true
        || state["ready_sent"] != true
        || state["watch_installed"] != true
        || ["first", "second"].iter().any(|leg| {
            state["watch_reorg_pending"][leg] == true
                || state["settlement_observation_fault"][leg] == true
        })
    {
        return Err(StageFundingError::State);
    }
    let ready = crate::verify_ready_event(&state["ready_event"], terms.trade_id())?;
    crate::validate_watch_plan(ready.value(), &state["watch_plan"])?;
    if ready.value()["payload"]["agreement_id"] != terms.agreement_id()
        || ready.value()["network_context"] != events[2].value()["network_context"]
        || (ready.author() != events[0].author() && ready.author() != events[1].author())
    {
        return Err(StageFundingError::State);
    }
    let role = if (ready.author() == events[0].author())
        == (terms.terms()["initiator_party"] == "maker")
    {
        "Initiator"
    } else {
        "Participant"
    };
    if ready.value()["payload"]["sender_role"] != role {
        return Err(StageFundingError::State);
    }
    let own = crate::funding::owned_frozen_regtest_htlc_outpoint(journal, request.agreement)?;
    let actual = if role == "Initiator" {
        (
            own,
            crate::funding::load_peer_second_funding_outpoint(journal, request.agreement)?
                .ok_or(StageFundingError::State)?,
        )
    } else {
        (
            crate::funding::load_peer_first_funding_outpoint(journal, request.agreement)?,
            own,
        )
    };
    if actual != (request.first_outpoint, request.second_outpoint) {
        return Err(StageFundingError::State);
    }
    Ok((revision, state))
}

/// Builds a current local candidate only. Signing/publication must separately
/// obtain privacy consent and revalidate; observations may persist risk pauses.
pub fn observe_regtest_receipt(
    request: &RegtestSettlementReviewRequest<'_>,
    order: &VerifiedEvent,
    journal: &mut crate::Journal,
) -> Result<VerifiedRegtestReceipt, StageFundingError> {
    let backends = crate::settlement::settlement_electrum_backends(request)?;
    bound_receipt_state(journal, request, order)?;
    let terms = request.agreement.validated();
    if journal.checkpoint.is_none() {
        return Err(StageFundingError::State);
    }
    let cycle = crate::poll_both_regtest_htlc_resolutions(
        request.agreement,
        request.first_outpoint,
        request.second_outpoint,
        backends[0],
        backends[1],
        journal,
    );
    let (revision, state) = bound_receipt_state(journal, request, order)?;
    let review = crate::settlement::review_snapshot(request, &cycle, &state, false)?;
    if review.outcome != SettlementOutcome::Redeemed {
        return Err(StageFundingError::State);
    }
    let first = cycle.first.as_ref().map_err(|_| StageFundingError::State)?;
    let second = cycle
        .second
        .as_ref()
        .map_err(|_| StageFundingError::State)?;
    let witnesses = electrum_settlement_witnesses(&state)?;
    let collect = |outpoint: OutPoint,
                   observed: &crate::RegtestHtlcObservation,
                   term,
                   backend,
                   witness| {
        let crate::RegtestHtlcStatus::ConfirmedSpend {
            txid,
            block_hash,
            refund: false,
            ..
        } = observed.status
        else {
            return Err(StageFundingError::State);
        };
        let (path, height) =
            electrum_settlement_position(term, outpoint, observed, backend, witness)?;
        let mtp = path
            .median_time_past_at(height)
            .ok_or(StageFundingError::State)?;
        Ok(
            json!({"funding_txid":outpoint.txid,"funding_vout":outpoint.vout.to_string(),"redeem_txid":txid,
            "block_hash":block_hash,"block_height":height.to_string(),"block_mtp":mtp.to_string()}),
        )
    };
    let first_body = collect(
        request.first_outpoint,
        first,
        terms.first(),
        backends[0],
        witnesses[0],
    )?;
    let second_body = collect(
        request.second_outpoint,
        second,
        terms.second(),
        backends[1],
        witnesses[1],
    )?;
    for (backend, expected) in [(backends[0], &first.tip), (backends[1], &second.tip)] {
        let current = RegtestRecoverySource::Electrum(backend).observe_tip(&expected.profile)?;
        if !current.same_chain_state(expected) {
            return Err(StageFundingError::Backend);
        }
    }
    let upper = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| StageFundingError::State)?
        .as_secs()
        .checked_add(request.clock_uncertainty_seconds)
        .ok_or(StageFundingError::LocalPolicy)?;
    if !first.tip.is_fresh(upper, request.policy.first.max_age)
        || !second.tip.is_fresh(upper, request.policy.second.max_age)
        || bound_receipt_state(journal, request, order)?.0 != revision
    {
        return Err(StageFundingError::State);
    }
    receipt_from_legs(request.agreement, order, first_body, second_body, review)
}
