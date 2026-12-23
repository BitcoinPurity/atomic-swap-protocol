use crate::{CommitAuthority, Error, Journal, StageFundingError};
use bitcoin::{
    consensus::{deserialize, serialize},
    BlockHash, Transaction, Txid, Wtxid,
};
use purity_chain_backends::{BroadcastOutcome, ElectrumBackend, TipObservation};
use rusqlite::TransactionBehavior;
use serde_json::{json, Value};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum ElectrumAction {
    Funding,
    FundingCpfp,
    Refund,
    RefundReplacement,
    EmergencyRefund,
    EmergencyFirstRedeem,
    FirstRedeem,
    FirstRedeemReplacement,
    SecondRedeem,
    SecondRedeemReplacement,
    Cancel,
    CancelReplacement,
}

impl ElectrumAction {
    pub(super) const ALL: [Self; 12] = [
        Self::Funding,
        Self::FundingCpfp,
        Self::Refund,
        Self::RefundReplacement,
        Self::EmergencyRefund,
        Self::EmergencyFirstRedeem,
        Self::FirstRedeem,
        Self::FirstRedeemReplacement,
        Self::SecondRedeem,
        Self::SecondRedeemReplacement,
        Self::Cancel,
        Self::CancelReplacement,
    ];

    pub(super) fn marker(self) -> &'static str {
        match self {
            Self::Funding => "electrum_funding_dispatch",
            Self::FundingCpfp => "electrum_cpfp_dispatches",
            Self::Refund => "electrum_refund_dispatch",
            Self::RefundReplacement => "electrum_refund_replacement_dispatches",
            Self::EmergencyRefund => "electrum_emergency_refund_dispatches",
            Self::EmergencyFirstRedeem => "electrum_emergency_first_redeem_dispatch",
            Self::FirstRedeem => "electrum_first_redeem_dispatch",
            Self::FirstRedeemReplacement => "electrum_first_redeem_replacement_dispatches",
            Self::SecondRedeem => "electrum_second_redeem_dispatch",
            Self::SecondRedeemReplacement => "electrum_second_redeem_replacement_dispatches",
            Self::Cancel => "electrum_cancel_dispatch",
            Self::CancelReplacement => "electrum_cancel_replacement_dispatches",
        }
    }

    pub(super) fn action_type(self) -> &'static str {
        match self {
            Self::Funding => "BROADCAST_FUNDING",
            Self::FundingCpfp => "BROADCAST_CPFP",
            Self::Refund | Self::RefundReplacement | Self::EmergencyRefund => "BROADCAST_REFUND",
            Self::FirstRedeem | Self::FirstRedeemReplacement | Self::EmergencyFirstRedeem => {
                "BROADCAST_REDEEM"
            }
            Self::SecondRedeem | Self::SecondRedeemReplacement => "BROADCAST_SECOND_REDEEM",
            Self::Cancel | Self::CancelReplacement => "BROADCAST_CANCEL",
        }
    }

    pub(super) fn action_id(self, txid: Txid) -> String {
        let prefix = match self {
            Self::Funding => "funding",
            Self::FundingCpfp => "cpfp",
            Self::Refund | Self::RefundReplacement | Self::EmergencyRefund => "refund",
            Self::FirstRedeem | Self::FirstRedeemReplacement | Self::EmergencyFirstRedeem => {
                "redeem"
            }
            Self::SecondRedeem | Self::SecondRedeemReplacement => "second-redeem",
            Self::Cancel | Self::CancelReplacement => "cancel",
        };
        format!("{prefix}:{txid}")
    }

    fn candidate<'a>(self, state: &'a Value, txid: &str) -> Option<&'a Value> {
        if state["funding_released"] != true {
            return None;
        }
        match self {
            Self::Funding => state.get("frozen_funding"),
            Self::Refund => state["refund_attempts"].as_array()?.first(),
            Self::FundingCpfp
            | Self::RefundReplacement
            | Self::EmergencyRefund
            | Self::FirstRedeemReplacement
            | Self::SecondRedeemReplacement
            | Self::CancelReplacement => self
                .candidates(state)?
                .iter()
                .find(|candidate| candidate["txid"] == txid),
            Self::FirstRedeem | Self::EmergencyFirstRedeem => state.get("queued_first_redeem"),
            Self::SecondRedeem => state.get("queued_second_redeem"),
            Self::Cancel => state.get("funding_cancel"),
        }
    }

    fn has_candidate_history(self) -> bool {
        matches!(
            self,
            Self::FundingCpfp
                | Self::RefundReplacement
                | Self::EmergencyRefund
                | Self::FirstRedeemReplacement
                | Self::SecondRedeemReplacement
                | Self::CancelReplacement
        )
    }

    fn candidates(self, state: &Value) -> Option<&[Value]> {
        match self {
            Self::FundingCpfp => state["funding_cpfp_attempts"].as_array().map(Vec::as_slice),
            Self::RefundReplacement => state["refund_attempts"].as_array()?.get(1..),
            Self::EmergencyRefund => state["emergency_refunds"].as_array().map(Vec::as_slice),
            Self::FirstRedeemReplacement => state["first_redeem_replacements"]
                .as_array()
                .map(Vec::as_slice),
            Self::SecondRedeemReplacement => state["second_redeem_replacements"]
                .as_array()
                .map(Vec::as_slice),
            Self::CancelReplacement => state["funding_cancel_replacements"]
                .as_array()
                .map(Vec::as_slice),
            _ => None,
        }
    }

    fn requires_recovery(self) -> bool {
        matches!(self, Self::EmergencyRefund | Self::EmergencyFirstRedeem)
    }

    fn allows_recovery_submission(self, state: &Value) -> bool {
        state["restored_revision"]
            .as_u64()
            .is_some_and(|revision| revision > 0)
            && state["ready_sent"] == true
            && match self {
                Self::Cancel | Self::CancelReplacement => {
                    state["watch_installed"] == true
                        && state["funding_cancel_requested"] == true
                        && state["secret_exposure_possible"] != true
                        && state.get("observed_secret").is_none()
                        && state.get("queued_first_redeem").is_none()
                        && state.get("queued_second_redeem").is_none()
                }
                Self::EmergencyFirstRedeem => {
                    state["ready_event"]["payload"]["sender_role"] == "Participant"
                        && state.get("observed_secret").is_some()
                        && state.get("first_redeem_replacements").is_none()
                        && state.get(Self::FirstRedeem.marker()).is_none()
                }
                Self::EmergencyRefund => {
                    match state["ready_event"]["payload"]["sender_role"].as_str() {
                        Some("Initiator") => true,
                        Some("Participant") => state.get("observed_secret").is_none(),
                        _ => false,
                    }
                }
                _ => false,
            }
    }

    pub(super) fn matches_latest_candidate(self, state: &Value, payload: &Value) -> bool {
        self.candidates(state)
            .and_then(|candidates| candidates.last())
            .is_some_and(|candidate| {
                candidate["txid"] == payload["txid"] && candidate["raw_hex"] == payload["raw_hex"]
            })
    }

    pub(super) fn attempt<'a>(self, state: &'a Value, txid: &Value) -> Option<&'a Value> {
        let marker = state.get(self.marker())?;
        if self.has_candidate_history() {
            marker
                .as_array()?
                .iter()
                .find(|attempt| attempt["txid"] == *txid)
        } else {
            (marker["txid"] == *txid).then_some(marker)
        }
    }

    /// The recorded upload that ends a dispatch. When the caller holds a new
    /// approval, an `unknown` upload does not end it: the caller re-runs its
    /// gates and `submit` re-sends the identical transaction.
    pub(super) fn blocking_receipt(
        self,
        state: &Value,
        approved: bool,
    ) -> Result<Option<ElectrumReceipt>, StageFundingError> {
        Ok(self
            .prior_receipt(state)?
            .filter(|receipt| !approved || *receipt == ElectrumReceipt::Accepted))
    }

    pub(super) fn prior_receipt(
        self,
        state: &Value,
    ) -> Result<Option<ElectrumReceipt>, StageFundingError> {
        let txid = if self.has_candidate_history() {
            &self
                .candidates(state)
                .and_then(|rows| rows.last())
                .ok_or(StageFundingError::State)?["txid"]
        } else {
            &state[self.marker()]["txid"]
        };
        self.receipt_for_txid(state, txid)
    }

    pub(super) fn receipt_for_txid(
        self,
        state: &Value,
        txid: &Value,
    ) -> Result<Option<ElectrumReceipt>, StageFundingError> {
        self.attempt(state, txid)
            .map(|value| {
                serde_json::from_value::<ElectrumAttempt>(value.clone())
                    .map(|attempt| attempt.state)
                    .map_err(|_| StageFundingError::State)
            })
            .transpose()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct ElectrumAttempt {
    txid: Txid,
    wtxid: Wtxid,
    tip_hash: BlockHash,
    #[serde(skip_serializing_if = "Option::is_none")]
    opposite_tip_hash: Option<BlockHash>,
    attempted_at_utc: u64,
    state: ElectrumReceipt,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum ElectrumReceipt {
    Unknown,
    Accepted,
}

pub(super) fn validate_transition(
    action: ElectrumAction,
    previous: Option<&Value>,
    next: &Value,
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    let before = previous.and_then(|state| state.get(action.marker()));
    let after = next.get(action.marker());
    if before == after {
        return Ok(());
    }
    let after = after.ok_or(Error::Conflict)?;
    if !restoring && !authorized {
        return Err(Error::Conflict);
    }
    if action.has_candidate_history() {
        let after = after
            .as_array()
            .filter(|rows| !rows.is_empty())
            .ok_or(Error::Conflict)?;
        if restoring {
            let mut candidates = action.candidates(next).ok_or(Error::Conflict)?.iter();
            for attempt in after {
                if !candidates.any(|candidate| candidate["txid"] == attempt["txid"]) {
                    return Err(Error::Conflict);
                }
                validate_attempt(action, previous, next, None, attempt, true)?;
            }
            return Ok(());
        }
        let before = before
            .map(|value| value.as_array().map(Vec::as_slice).ok_or(Error::Conflict))
            .transpose()?
            .unwrap_or_default();
        let (attempt, prefix) = after.split_last().ok_or(Error::Conflict)?;
        if prefix == before
            && action
                .candidates(next)
                .and_then(|rows| rows.last())
                .is_some_and(|candidate| candidate["txid"] == attempt["txid"])
            && !before.iter().any(|old| old["txid"] == attempt["txid"])
        {
            return validate_attempt(action, previous, next, None, attempt, false);
        }
        if let Some((last, original_prefix)) = before.split_last() {
            if prefix == original_prefix {
                return validate_attempt(action, previous, next, Some(last), attempt, false);
            }
        }
        return Err(Error::Conflict);
    }
    validate_attempt(action, previous, next, before, after, restoring)
}

fn validate_attempt(
    action: ElectrumAction,
    previous: Option<&Value>,
    next: &Value,
    before: Option<&Value>,
    after: &Value,
    restoring: bool,
) -> Result<(), Error> {
    let decode = |value: &Value| {
        serde_json::from_value::<ElectrumAttempt>(value.clone()).map_err(|_| Error::Conflict)
    };
    let after = decode(after)?;
    let txid = after.txid.to_string();
    let candidate = action.candidate(next, &txid).ok_or(Error::Conflict)?;
    let raw = candidate["raw_hex"].as_str().ok_or(Error::Conflict)?;
    let transaction: Transaction = deserialize(&hex::decode(raw).map_err(|_| Error::Conflict)?)
        .map_err(|_| Error::Conflict)?;
    if candidate["txid"] != txid
        || transaction.compute_txid() != after.txid
        || transaction.compute_wtxid() != after.wtxid
        || hex::encode(serialize(&transaction)) != raw
        || after.attempted_at_utc == 0
        || matches!(
            action,
            ElectrumAction::Funding
                | ElectrumAction::SecondRedeem
                | ElectrumAction::SecondRedeemReplacement
        ) != after.opposite_tip_hash.is_some()
    {
        return Err(Error::Conflict);
    }
    if action == ElectrumAction::SecondRedeem {
        let matches_review = |review: &Value| {
            let hash = |leg: &str| {
                serde_json::from_value::<[u8; 32]>(review["risk_evidence"][leg].clone())
                    .ok()
                    .map(hex::encode)
            };
            review["action_id"] == action.action_id(after.txid)
                && hash("second_tip") == Some(after.tip_hash.to_string())
                && hash("first_tip") == after.opposite_tip_hash.map(|tip| tip.to_string())
                && purity_wire::uint(&review["evaluated_at_utc"]).is_ok_and(|at| {
                    at <= after.attempted_at_utc && after.attempted_at_utc - at <= 30
                })
        };
        let reviews = next["reveal_dispatch_reviews"]
            .as_array()
            .ok_or(Error::Conflict)?;
        if !(if restoring {
            reviews.iter().any(matches_review)
        } else {
            reviews.last().is_some_and(matches_review)
        }) {
            return Err(Error::Conflict);
        }
    }
    if action == ElectrumAction::SecondRedeemReplacement
        && !crate::funding::second_redeem_has_public_evidence(next)
    {
        return Err(Error::Conflict);
    }
    if action.requires_recovery() && !restoring && next["recovery_only"] != true {
        return Err(Error::Conflict);
    }
    if let Some(before) = before {
        let mut before = decode(before)?;
        if before.state != ElectrumReceipt::Unknown || after.state != ElectrumReceipt::Accepted {
            return Err(Error::Conflict);
        }
        before.state = ElectrumReceipt::Accepted;
        if before != after {
            return Err(Error::Conflict);
        }
    } else if !restoring
        && (previous.and_then(|state| action.candidate(state, &txid)) != Some(candidate)
            || after.state != ElectrumReceipt::Unknown
            || (next["recovery_only"] == true && !action.allows_recovery_submission(next)))
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(super) struct ElectrumSubmission<'a> {
    pub action: ElectrumAction,
    pub trade: &'a str,
    pub revision: u64,
    pub state: &'a Value,
    pub backend: &'a ElectrumBackend,
    pub signed: &'a Transaction,
    pub tip: &'a TipObservation,
    pub opposite_tip: Option<BlockHash>,
    pub now_utc: u64,
}

pub(super) fn submit(
    journal: &mut Journal,
    submission: ElectrumSubmission<'_>,
    before_upload: impl FnOnce() -> Result<(), StageFundingError>,
) -> Result<ElectrumReceipt, StageFundingError> {
    let ElectrumSubmission {
        action,
        trade,
        revision,
        state,
        backend,
        signed,
        tip,
        opposite_tip,
        now_utc,
    } = submission;
    let recovery = state["recovery_only"] == true;
    if (recovery && !action.allows_recovery_submission(state))
        || (!recovery && action.requires_recovery())
    {
        return Err(StageFundingError::State);
    }
    let txid = signed.compute_txid();
    let authority = CommitAuthority::ElectrumSubmission(action);
    let (attempted_revision, marker, mut attempt, mut current) = if let Some(prior) =
        action.attempt(state, &json!(txid))
    {
        // Re-send the identical transaction of an unknown attempt. The
        // caller has re-run its gates; the marker stays as first written.
        let attempt: ElectrumAttempt =
            serde_json::from_value(prior.clone()).map_err(|_| StageFundingError::State)?;
        let latest = if action.has_candidate_history() {
            state[action.marker()]
                .as_array()
                .and_then(|rows| rows.last())
        } else {
            state.get(action.marker())
        };
        if attempt.state != ElectrumReceipt::Unknown
            || attempt.wtxid != signed.compute_wtxid()
            || latest != Some(prior)
        {
            return Err(StageFundingError::State);
        }
        (revision, prior.clone(), attempt, state.clone())
    } else {
        let attempt = ElectrumAttempt {
            txid,
            wtxid: signed.compute_wtxid(),
            tip_hash: tip
                .tip_hash
                .parse()
                .map_err(|_| StageFundingError::Backend)?,
            opposite_tip_hash: opposite_tip,
            attempted_at_utc: now_utc,
            state: ElectrumReceipt::Unknown,
        };
        let marker = serde_json::to_value(&attempt).map_err(|_| StageFundingError::State)?;
        let mut current = state.clone();
        if action.has_candidate_history() {
            if current.get(action.marker()).is_none() {
                current[action.marker()] = json!([]);
            }
            current[action.marker()]
                .as_array_mut()
                .ok_or(StageFundingError::State)?
                .push(marker.clone());
        } else {
            current[action.marker()] = marker.clone();
        }
        let attempted_revision = journal.commit_inner(trade, revision, &current, &[], authority)?;
        (attempted_revision, marker, attempt, current)
    };
    let id = action.action_id(attempt.txid);
    let expected = json!({"type":action.action_type(),"txid":attempt.txid,"raw_hex":hex::encode(serialize(signed))});
    let send = || {
        let outcome = backend.broadcast_signed(signed, tip, |txid, wtxid| {
            if txid != attempt.txid || wtxid != attempt.wtxid {
                return Err(purity_chain_backends::Error::Chain);
            }
            before_upload().map_err(|_| purity_chain_backends::Error::Chain)
        });
        matches!(outcome, Ok(BroadcastOutcome::Accepted {txid}) if txid == attempt.txid)
    };
    let sent = if recovery {
        journal.current_writer()?;
        let tx = journal
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let epoch: i64 = tx
            .query_row("SELECT epoch FROM writer_fence WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        let (revision, sealed): (u64, String) = tx
            .query_row(
                "SELECT revision,state FROM trades WHERE id=?1",
                [crate::journal_trade_row(&journal.key, trade)?],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|_| Error::Storage)?;
        if epoch != journal.writer_epoch
            || revision != attempted_revision
            || crate::open_value(
                &journal.key,
                &serde_json::to_vec(&("state", trade, revision)).map_err(|_| Error::Storage)?,
                &sealed,
            )? != current
        {
            return Err(StageFundingError::State);
        }
        let sent = send();
        tx.commit().map_err(|_| Error::Storage)?;
        sent
    } else {
        journal
            .with_pending_electrum_action(trade, &id, action, attempted_revision, &marker, |row| {
                if row.payload != expected {
                    return Err(StageFundingError::State);
                }
                Ok(send())
            })?
            .transpose()?
            .unwrap_or(false)
    };
    if sent {
        attempt.state = ElectrumReceipt::Accepted;
        let accepted = serde_json::to_value(&attempt).map_err(|_| StageFundingError::State)?;
        if action.has_candidate_history() {
            *current[action.marker()]
                .as_array_mut()
                .and_then(|rows| rows.last_mut())
                .ok_or(StageFundingError::State)? = accepted;
        } else {
            current[action.marker()] = accepted;
        }
        journal.commit_inner(trade, attempted_revision, &current, &[], authority)?;
    }
    Ok(attempt.state)
}

#[cfg(test)]
mod electrum_funding_dispatch_tests {
    use super::*;
    use bitcoin::consensus::serialize;
    use bitcoin::{Amount, ScriptBuf, TxOut, Witness};
    use serde_json::json;

    #[test]
    fn only_an_approved_dispatch_passes_an_unknown_upload() {
        let state = |receipt: &str| {
            json!({"funding_released":true,"frozen_funding":{"txid":"11".repeat(32)},
                "electrum_funding_dispatch":{"txid":"11".repeat(32),"wtxid":"22".repeat(32),
                    "tip_hash":"33".repeat(32),"opposite_tip_hash":null,"attempted_at_utc":100,
                    "state":receipt}})
        };
        let action = ElectrumAction::Funding;
        assert_eq!(
            action.blocking_receipt(&state("unknown"), false).unwrap(),
            Some(ElectrumReceipt::Unknown)
        );
        assert_eq!(
            action.blocking_receipt(&state("unknown"), true).unwrap(),
            None
        );
        for approved in [false, true] {
            assert_eq!(
                action
                    .blocking_receipt(&state("accepted"), approved)
                    .unwrap(),
                Some(ElectrumReceipt::Accepted)
            );
        }
    }

    #[test]
    fn electrum_funding_attempt_cannot_be_injected_rewritten_or_cleared() {
        let signed = Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time: bitcoin::absolute::LockTime::ZERO,
            input: vec![bitcoin::TxIn {
                witness: Witness::from_slice(&[[1u8]]),
                ..bitcoin::TxIn::default()
            }],
            output: vec![TxOut {
                value: Amount::from_sat(2000),
                script_pubkey: ScriptBuf::new(),
            }],
        };
        let frozen = json!({"funding_released":true,"frozen_funding":{
            "raw_hex":hex::encode(serialize(&signed)),"txid":signed.compute_txid()
        }});
        let mut attempt = frozen.clone();
        attempt["electrum_funding_dispatch"] = json!({"txid":signed.compute_txid(),
            "wtxid":signed.compute_wtxid(),"tip_hash":"11".repeat(32),"opposite_tip_hash":"22".repeat(32),
            "attempted_at_utc":100, "state":"unknown"});
        let check = |old, new, authorized| {
            validate_transition(ElectrumAction::Funding, old, new, false, authorized)
        };
        assert!(check(Some(&frozen), &attempt, false).is_err());
        assert!(check(Some(&frozen), &attempt, true).is_ok());
        assert!(check(Some(&attempt), &attempt, false).is_ok());
        assert!(check(Some(&attempt), &frozen, true).is_err());
        let mut accepted = attempt.clone();
        accepted["electrum_funding_dispatch"]["state"] = json!("accepted");
        assert!(check(Some(&attempt), &accepted, false).is_err());
        assert!(check(Some(&attempt), &accepted, true).is_ok());
        assert!(check(Some(&accepted), &attempt, true).is_err());
        let mut substituted = accepted.clone();
        substituted["electrum_funding_dispatch"]["wtxid"] = json!("33".repeat(32));
        assert!(check(Some(&attempt), &substituted, true).is_err());
    }
}
