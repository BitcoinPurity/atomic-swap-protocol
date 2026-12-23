use crate::{Error, Journal, RegtestRecoverySource, WatchError};
use purity_swap::ApprovedAssetLimits;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LocalWatchReviewScope {
    Unfunded,
    FirstFunded,
    BothFundedInitiator,
    BothFundedParticipant,
    PeerFirstFundedParticipant,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalWatchReviewPolicy {
    pub scope: LocalWatchReviewScope,
    pub expected_review_count: u32,
    pub pause_context: String,
    pub utc_reserve_seconds: u64,
}

impl LocalWatchReviewPolicy {
    pub fn is_valid(&self) -> bool {
        self.expected_review_count < 1024
            && self.pause_context.len() == 64
            && self
                .pause_context
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            && if self.scope == LocalWatchReviewScope::Unfunded {
                self.utc_reserve_seconds == 0
            } else {
                self.utc_reserve_seconds > 0
            }
    }
}

#[derive(Debug, Serialize)]
pub struct WatchReviewContext {
    pub trade_id: String,
    pub review_count: u32,
    pub pause_context: String,
}

fn review_count(state: &Value) -> Result<u32, Error> {
    match state.get("watch_risk_reviews") {
        None => Ok(0),
        Some(value) => value
            .as_array()
            .filter(|a| a.len() <= 1024)
            .map(|a| a.len() as u32)
            .ok_or(Error::Conflict),
    }
}

pub fn load_watch_review_context(
    journal: &Journal,
    trade: &str,
) -> Result<WatchReviewContext, Error> {
    let (_, state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    let events = crate::validate_transcript_against_state(trade, &state)?.ok_or(Error::Conflict)?;
    if state["recovery_only"] == true
        || state["ready_sent"] != true
        || !(state["watch_reorg_pending"]["first"] == true
            || state["watch_reorg_pending"]["second"] == true)
    {
        return Err(Error::Conflict);
    }
    let count = review_count(&state)?;
    let body = json!({"kind":"regtest-watch-review-context-v1","trade_id":trade,
        "agreement_id":events[2].value()["payload"]["agreement_id"],"ready_event_id":state["ready_event_id"],
        "review_count":count.to_string(),"watch_reorg_pending":state["watch_reorg_pending"],
        "settlement_observation_fault":state["settlement_observation_fault"],
        "local_abort_event_id":state["local_abort_event_id"],"peer_abort_event_id":state["peer_abort_event_id"],
        "own_funding_txid":state["frozen_funding"]["txid"],"first_funding_outpoint":state["first_funding_outpoint"],
        "peer_second_funding_outpoint":state["peer_second_funding_outpoint"],
        "funding_cancel_requested":state["funding_cancel_requested"],"secret_exposure_possible":state["secret_exposure_possible"]});
    Ok(WatchReviewContext {
        trade_id: trade.into(),
        review_count: count,
        pause_context: purity_wire::digest("Purity/LocalWatchReview/v1", &body)
            .map_err(|_| Error::Conflict)?,
    })
}

#[derive(Debug)]
pub enum WatchReviewEvidence<'a> {
    Unfunded(&'a crate::UnfundedRiskReviewEvidence),
    FirstFunded(&'a crate::FirstFundedRiskReviewEvidence),
    PeerFirstFunded(&'a crate::FirstFundedRiskReviewEvidence),
    BothFunded(&'a crate::BothFundedRiskReviewEvidence),
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryWatchReviewStatus {
    Cleared,
    NotApproved,
    AlreadyReviewed,
    NotPaused,
}

#[derive(Debug)]
pub struct RecoveryWatchReviewOutcome {
    pub trade_id: String,
    pub result: Result<RecoveryWatchReviewStatus, WatchError>,
}

pub fn poll_durable_regtest_watch_reviews<'a, F>(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    backends: [impl Copy + Into<RegtestRecoverySource<'a>>; 2],
    policies: &BTreeMap<String, LocalWatchReviewPolicy>,
    mut authorize: F,
) -> Result<Vec<RecoveryWatchReviewOutcome>, Error>
where
    F: FnMut(&str, WatchReviewEvidence<'_>) -> bool,
{
    if policies.iter().any(|(trade, p)| {
        !p.is_valid()
            || trade.len() != 64
            || !trade
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }) {
        return Err(Error::Conflict);
    }
    journal.current_writer()?;
    let mut outcomes = Vec::new();
    for (trade, policy) in policies {
        let result = (|| {
            let (_, state) = journal.load(trade)?.ok_or(WatchError::State)?;
            if journal.checkpoint.is_none() || state["recovery_only"] == true {
                return Err(WatchError::State);
            }
            let count = review_count(&state)?;
            if count > policy.expected_review_count {
                return Ok(RecoveryWatchReviewStatus::AlreadyReviewed);
            }
            if count != policy.expected_review_count {
                return Err(WatchError::State);
            }
            if state["watch_reorg_pending"]["first"] != true
                && state["watch_reorg_pending"]["second"] != true
            {
                return Ok(RecoveryWatchReviewStatus::NotPaused);
            }
            let context = load_watch_review_context(journal, trade)?;
            let eligible = match policy.scope {
                LocalWatchReviewScope::Unfunded => crate::watch::unfunded_review_eligible(&state),
                LocalWatchReviewScope::FirstFunded => {
                    crate::watch::first_funded_review_eligible(&state)
                }
                LocalWatchReviewScope::PeerFirstFundedParticipant => {
                    crate::watch::participant_first_funded_review_eligible(&state)
                }
                LocalWatchReviewScope::BothFundedInitiator => {
                    crate::watch::both_funded_review_eligible(&state)
                }
                LocalWatchReviewScope::BothFundedParticipant => {
                    crate::watch::participant_both_funded_review_eligible(&state)
                }
            };
            if context.pause_context != policy.pause_context || !eligible {
                return Err(WatchError::State);
            }
            let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
            let select = |profile: &str| {
                if profile == assets.base_chain_profile {
                    Ok(backends[0])
                } else if profile == assets.quote_chain_profile {
                    Ok(backends[1])
                } else {
                    Err(WatchError::State)
                }
            };
            let first = select(&agreement.validated().first().chain_profile)?;
            let second = select(&agreement.validated().second().chain_profile)?;
            let cleared = match policy.scope {
                LocalWatchReviewScope::Unfunded => {
                    crate::review_unfunded_regtest_watch(journal, &agreement, first, second, |e| {
                        authorize(trade, WatchReviewEvidence::Unfunded(e))
                    })
                }
                LocalWatchReviewScope::FirstFunded => crate::review_first_funded_regtest_watch(
                    journal,
                    &agreement,
                    first,
                    second,
                    policy.utc_reserve_seconds,
                    |e| authorize(trade, WatchReviewEvidence::FirstFunded(e)),
                ),
                LocalWatchReviewScope::PeerFirstFundedParticipant => {
                    crate::review_participant_first_funded_regtest_watch(
                        journal,
                        &agreement,
                        first,
                        second,
                        policy.utc_reserve_seconds,
                        |e| authorize(trade, WatchReviewEvidence::PeerFirstFunded(e)),
                    )
                }
                LocalWatchReviewScope::BothFundedInitiator => {
                    crate::review_both_funded_regtest_watch(
                        journal,
                        &agreement,
                        first,
                        second,
                        policy.utc_reserve_seconds,
                        |e| authorize(trade, WatchReviewEvidence::BothFunded(e)),
                    )
                }
                LocalWatchReviewScope::BothFundedParticipant => {
                    crate::review_participant_both_funded_regtest_watch(
                        journal,
                        &agreement,
                        first,
                        second,
                        policy.utc_reserve_seconds,
                        |e| authorize(trade, WatchReviewEvidence::BothFunded(e)),
                    )
                }
            }?;
            Ok(if cleared {
                RecoveryWatchReviewStatus::Cleared
            } else {
                RecoveryWatchReviewStatus::NotApproved
            })
        })();
        if let Err(WatchError::Journal(error)) = result {
            return Err(error);
        }
        if matches!(result, Err(WatchError::Backend)) {
            journal.pause_both_watch_legs(trade)?;
        }
        outcomes.push(RecoveryWatchReviewOutcome {
            trade_id: trade.clone(),
            result,
        });
    }
    Ok(outcomes)
}
