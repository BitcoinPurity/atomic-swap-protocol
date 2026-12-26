use crate::Error;
use serde::{Deserialize, Serialize};
/// Checks local policy against the risk floors of already validated settlement terms.
pub fn check_signed_reveal_chain_risk(
    terms: &serde_json::Value,
    profile: &str,
    policy: &ChainRisk,
) -> Result<(), Error> {
    let signed = terms["risk"]["chains"]
        .as_array()
        .and_then(|chains| {
            chains
                .iter()
                .find(|chain| chain["chain_profile"] == profile)
        })
        .ok_or(Error::Risk)?;
    let floor = |field: &str| purity_wire::uint(&signed[field]).map_err(|_| Error::Risk);
    if u64::from(policy.min_confirmations) < floor("min_confirmations")?
        || policy.min_chainwork_delta < floor("min_chainwork_delta")?.into()
        || policy.mtp_advance < floor("mtp_advance_seconds")?
        || policy.mtp_lag < floor("mtp_lag_seconds")?
        || policy.confirmation_budget < floor("confirmation_budget_seconds")?
        || policy.observation_budget < floor("observation_budget_seconds")?
        || policy.reorg_margin < floor("reorg_margin_seconds")?
        || policy.fee_bump_margin < floor("fee_bump_margin_seconds")?
        || signed["required_observation"] == "mempool" && !policy.require_mempool
        || signed["require_replacement"] == true && !policy.require_replacement
    {
        return Err(Error::Risk);
    }
    Ok(())
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChainRisk {
    pub min_confirmations: u32,
    pub min_chainwork_delta: u128,
    pub mtp_advance: u64,
    pub mtp_lag: u64,
    pub confirmation_budget: u64,
    pub observation_budget: u64,
    pub reorg_margin: u64,
    pub fee_bump_margin: u64,
    pub max_age: u64,
    pub require_mempool: bool,
    pub require_replacement: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChainEvidence {
    pub profile: [u8; 32],
    pub tip: [u8; 32],
    pub funding_txid: [u8; 32],
    pub funding_vout: u32,
    pub observed_utc: u64,
    pub mtp: u64,
    pub refund_locktime: u64,
    pub confirmations: u32,
    pub chainwork_delta: u128,
    pub unspent: bool,
    pub mempool: bool,
    pub replacement_reliable: bool,
    pub fee_reserve_sufficient: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RevealPolicy {
    pub first: ChainRisk,
    pub second: ChainRisk,
    pub latest_reveal: u64,
    pub max_clock_uncertainty: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RevealEvidence {
    pub first_tip: [u8; 32],
    pub second_tip: [u8; 32],
    pub first: ChainEvidence,
    pub second: ChainEvidence,
    pub policy: RevealPolicy,
    pub utc_lower: u64,
    pub utc_upper: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SettlementChainRisk {
    pub min_confirmations: u32,
    pub min_chainwork_delta: u128,
    pub max_recent_reorg_depth: u32,
    pub max_age: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettlementChainEvidence {
    pub profile: [u8; 32],
    pub tip: [u8; 32],
    pub funding_txid: [u8; 32],
    pub funding_vout: u32,
    pub spending_txid: [u8; 32],
    pub spending_block: [u8; 32],
    pub refund: bool,
    pub confirmations: u32,
    pub chainwork_delta: [u8; 32],
    pub recent_reorg_depth: u32,
    pub observed_utc: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SettlementPolicy {
    pub first: SettlementChainRisk,
    pub second: SettlementChainRisk,
    pub max_clock_uncertainty: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum SettlementOutcome {
    Redeemed,
    Refunded,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SettlementReview {
    pub outcome: SettlementOutcome,
    pub first: SettlementChainEvidence,
    pub second: SettlementChainEvidence,
    pub policy: SettlementPolicy,
    pub utc_lower: u64,
    pub utc_upper: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CancellationEvidence {
    pub profile: [u8; 32],
    pub tip: [u8; 32],
    pub original_txid: [u8; 32],
    pub cancel_txid: [u8; 32],
    pub cancel_block: [u8; 32],
    pub conflicting_inputs: Vec<bitcoin::OutPoint>,
    pub confirmations: u32,
    pub chainwork_delta: [u8; 32],
    pub recent_reorg_depth: u32,
    pub observed_utc: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CancellationPolicy {
    pub chain: SettlementChainRisk,
    pub max_clock_uncertainty: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CancellationReview {
    pub evidence: CancellationEvidence,
    pub policy: CancellationPolicy,
    pub utc_lower: u64,
    pub utc_upper: u64,
}

/// Applies local risk floors. The adapter must authenticate inclusion, scripts,
/// signatures and the actual conflict with the exact original funding inputs.
pub fn evaluate_cancellation(
    policy: &CancellationPolicy,
    evidence: &CancellationEvidence,
    utc_lower: u64,
    utc_upper: u64,
) -> Result<CancellationReview, Error> {
    let risk = &policy.chain;
    let mut minimum = [0u8; 32];
    minimum[16..].copy_from_slice(&risk.min_chainwork_delta.to_be_bytes());
    if utc_upper
        .checked_sub(utc_lower)
        .is_none_or(|width| width > policy.max_clock_uncertainty)
        || risk.min_confirmations == 0
        || risk.max_age == 0
        || evidence.confirmations < risk.min_confirmations
        || evidence.chainwork_delta < minimum
        || evidence.recent_reorg_depth > risk.max_recent_reorg_depth
        || evidence.observed_utc > utc_upper
        || utc_upper - evidence.observed_utc > risk.max_age
        || [
            evidence.profile,
            evidence.tip,
            evidence.original_txid,
            evidence.cancel_txid,
            evidence.cancel_block,
        ]
        .contains(&[0; 32])
        || evidence.cancel_txid == evidence.original_txid
        || evidence.conflicting_inputs.is_empty()
        || evidence
            .conflicting_inputs
            .iter()
            .any(bitcoin::OutPoint::is_null)
        || evidence
            .conflicting_inputs
            .iter()
            .collect::<std::collections::BTreeSet<_>>()
            .len()
            != evidence.conflicting_inputs.len()
    {
        return Err(Error::Risk);
    }
    Ok(CancellationReview {
        evidence: evidence.clone(),
        policy: policy.clone(),
        utc_lower,
        utc_upper,
    })
}

/// Evaluates application risk floors over authenticated, current two-chain
/// evidence. The caller must verify the chain paths, exact signed outpoints,
/// spend branches, and reorg history; this review is not irreversible finality.
pub fn evaluate_settlement(
    policy: &SettlementPolicy,
    first: &SettlementChainEvidence,
    second: &SettlementChainEvidence,
    utc_lower: u64,
    utc_upper: u64,
) -> Result<SettlementReview, Error> {
    let uncertainty = utc_upper.checked_sub(utc_lower).ok_or(Error::Risk)?;
    if uncertainty > policy.max_clock_uncertainty
        || first.profile == second.profile
        || first.refund != second.refund
    {
        return Err(Error::Risk);
    }
    for (evidence, risk) in [(first, &policy.first), (second, &policy.second)] {
        if risk.min_confirmations == 0
            || risk.max_age == 0
            || evidence.confirmations < risk.min_confirmations
            || evidence.chainwork_delta < {
                let mut minimum = [0u8; 32];
                minimum[16..].copy_from_slice(&risk.min_chainwork_delta.to_be_bytes());
                minimum
            }
            || evidence.recent_reorg_depth > risk.max_recent_reorg_depth
            || evidence.observed_utc > utc_upper
            || utc_upper - evidence.observed_utc > risk.max_age
            || evidence.tip == [0; 32]
            || evidence.funding_txid == [0; 32]
            || evidence.spending_txid == [0; 32]
            || evidence.spending_block == [0; 32]
        {
            return Err(Error::Risk);
        }
    }
    Ok(SettlementReview {
        outcome: if first.refund {
            SettlementOutcome::Refunded
        } else {
            SettlementOutcome::Redeemed
        },
        first: first.clone(),
        second: second.clone(),
        policy: policy.clone(),
        utc_lower,
        utc_upper,
    })
}
fn sum(values: &[u64]) -> Result<u64, Error> {
    values
        .iter()
        .try_fold(0u64, |a, b| a.checked_add(*b))
        .ok_or(Error::Risk)
}
/// Evaluates declared risk assumptions; chain data authentication and agreement/outpoint binding remain adapter responsibilities.
pub fn evaluate_reveal(
    policy: &RevealPolicy,
    first: &ChainEvidence,
    second: &ChainEvidence,
    utc_lower: u64,
    utc_upper: u64,
) -> Result<RevealEvidence, Error> {
    let uncertainty = utc_upper.checked_sub(utc_lower).ok_or(Error::Risk)?;
    if uncertainty > policy.max_clock_uncertainty
        || utc_upper >= policy.latest_reveal
        || first.profile == second.profile
        || first.refund_locktime <= second.refund_locktime
    {
        return Err(Error::Risk);
    }
    for (i, (e, r)) in [(first, &policy.first), (second, &policy.second)]
        .iter()
        .enumerate()
    {
        if r.min_confirmations == 0
            || r.confirmation_budget == 0
            || r.max_age == 0
            || e.confirmations < r.min_confirmations
            || e.chainwork_delta < r.min_chainwork_delta
            || !e.unspent
            || !e.fee_reserve_sufficient
            || e.observed_utc > utc_upper
            || utc_upper - e.observed_utc > r.max_age
            || r.require_mempool && !e.mempool
            || r.require_replacement && !e.replacement_reliable
        {
            return Err(Error::Risk);
        }
        let observe = if i == 0 {
            policy.second.observation_budget
        } else {
            0
        };
        let budget = sum(&[
            r.confirmation_budget,
            r.reorg_margin,
            r.fee_bump_margin,
            observe,
        ])?;
        let earliest = e
            .refund_locktime
            .checked_sub(sum(&[r.mtp_advance, uncertainty])?)
            .ok_or(Error::Risk)?;
        if sum(&[policy.latest_reveal, budget])? >= earliest
            || sum(&[e.mtp, budget])? >= e.refund_locktime
        {
            return Err(Error::Risk);
        }
    }
    let gap_budget = sum(&[
        policy.second.mtp_lag,
        policy.first.mtp_advance,
        policy.second.observation_budget,
        policy.first.confirmation_budget,
        policy.first.reorg_margin,
        policy.first.fee_bump_margin,
        uncertainty,
    ])?;
    if first.refund_locktime - second.refund_locktime <= gap_budget {
        return Err(Error::Risk);
    }
    Ok(RevealEvidence {
        first_tip: first.tip,
        second_tip: second.tip,
        first: first.clone(),
        second: second.clone(),
        policy: policy.clone(),
        utc_lower,
        utc_upper,
    })
}
