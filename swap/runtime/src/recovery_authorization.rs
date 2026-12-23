use crate::{Action, CommitAuthority, Error, Journal, StageFundingError};
use bitcoin::{
    consensus::{deserialize, serialize},
    OutPoint, Script, Transaction, Txid,
};
use purity_chain_backends::{
    ConfirmedScriptScan, ConfirmedSpendScan, ElectrumBackend, LookupFailure, RegtestHeaderPath,
    RegtestScriptSource, TipObservation, TransactionPoll, TransactionPollState,
};
use purity_swap::{ApprovedAssetLimits, SignedAgreement};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    str::FromStr,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub enum RegtestRecoveryRole {
    Initiator,
    Participant,
}

pub use purity_swap::RecoveryKeyProof as RegtestRecoveryKeyProof;

#[derive(Clone, Debug, Serialize)]
pub struct RegtestRecoveryAuthorizationReview {
    body: Value,
    context: String,
}

impl RegtestRecoveryAuthorizationReview {
    pub fn context(&self) -> &str {
        &self.context
    }
    pub fn body(&self) -> &Value {
        &self.body
    }
}

pub struct RegtestRecoveryAuthorizationRequest<'a> {
    pub trade_id: &'a str,
    pub role: RegtestRecoveryRole,
    pub assets: &'a ApprovedAssetLimits<'a>,
    /// Base chain followed by quote chain, independently of swap role.
    pub backends: [&'a ElectrumBackend; 2],
    pub review: &'a RegtestRecoveryAuthorizationReview,
    pub key_proof: &'a RegtestRecoveryKeyProof,
}

#[derive(Clone, Copy)]
pub enum RegtestRecoverySource<'a> {
    Electrum(&'a ElectrumBackend),
}

impl<'a> RegtestRecoverySource<'a> {
    pub(crate) fn backend(self) -> &'a ElectrumBackend {
        let Self::Electrum(backend) = self;
        backend
    }
}

impl<'a> From<&'a ElectrumBackend> for RegtestRecoverySource<'a> {
    fn from(backend: &'a ElectrumBackend) -> Self {
        Self::Electrum(backend)
    }
}

impl RegtestScriptSource for RegtestRecoverySource<'_> {
    fn observe_regtest_header_path(
        &self,
        profile: &str,
    ) -> Result<RegtestHeaderPath, LookupFailure> {
        self.observe_regtest_headers_at(profile, &[])
    }

    fn observe_regtest_headers_at(
        &self,
        profile: &str,
        heights: &[u64],
    ) -> Result<RegtestHeaderPath, LookupFailure> {
        let backend = self.backend();
        backend.observe_regtest_headers_at(profile, heights)
    }

    fn scan_confirmed_script(
        &self,
        script: &Script,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ConfirmedScriptScan, LookupFailure> {
        let backend = self.backend();
        backend.scan_confirmed_script(script, from_height, max_blocks, previous, profile)
    }

    fn scan_confirmed_spends(
        &self,
        outpoint: OutPoint,
        from_height: u64,
        max_blocks: u64,
        previous: Option<&RegtestHeaderPath>,
        profile: &str,
    ) -> Result<ConfirmedSpendScan, LookupFailure> {
        let backend = self.backend();
        backend.scan_confirmed_spends(outpoint, from_height, max_blocks, previous, profile)
    }
}

pub(crate) struct RecoveryMempool {
    pub(crate) tip: TipObservation,
    pub(crate) marker: Value,
    outputs: Vec<(OutPoint, u64)>,
}

impl RegtestRecoverySource<'_> {
    pub(crate) fn observe_tip(self, profile: &str) -> Result<TipObservation, StageFundingError> {
        self.observe_regtest_header_path(profile)
            .map(|path| path.tip_observation().clone())
            .map_err(|_| StageFundingError::Backend)
    }

    pub(crate) fn mempool(
        self,
        script: &Script,
        profile: &str,
    ) -> Result<RecoveryMempool, StageFundingError> {
        let backend = self.backend();
        if backend.bound_runtime_profile_id() != profile {
            return Err(StageFundingError::Backend);
        }
        let scan = backend
            .observe_script_mempool(script)
            .map_err(|_| StageFundingError::Backend)?;
        let mut ids = Vec::new();
        let mut outputs = Vec::new();
        for tx in scan.transactions {
            let txid = tx.compute_txid();
            ids.push(json!([txid, tx.compute_wtxid()]));
            for (index, output) in tx.output.iter().enumerate() {
                if output.script_pubkey.as_script() == script {
                    let index = u32::try_from(index).map_err(|_| StageFundingError::Backend)?;
                    outputs.push((OutPoint::new(txid, index), output.value.to_sat()));
                }
            }
        }
        let hash = digest(
            "Purity/ElectrumRecoveryMempool/v1",
            &json!({"script":hex::encode(script.as_bytes()),"transactions":ids}),
        )?;
        Ok(RecoveryMempool {
            tip: scan.tip,
            marker: json!({"electrum_script_mempool":hash}),
            outputs,
        })
    }

    fn candidate(
        self,
        txid: Txid,
        raw: &str,
        profile: &str,
    ) -> Result<TransactionPoll, StageFundingError> {
        let backend = self.backend();
        if backend.bound_runtime_profile_id() != profile {
            return Err(StageFundingError::Backend);
        }
        let bytes = hex::decode(raw).map_err(|_| StageFundingError::State)?;
        let tx: Transaction = deserialize(&bytes).map_err(|_| StageFundingError::State)?;
        let script = tx
            .output
            .iter()
            .map(|output| output.script_pubkey.as_script())
            .find(|script| !script.is_op_return() && !script.is_empty())
            .ok_or(StageFundingError::State)?;
        backend
            .observe_script_transaction(txid, script)
            .map_err(|_| StageFundingError::Backend)
    }
}

fn now() -> Result<u64, Error> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .map_err(|_| Error::Conflict)
}

fn digest(tag: &str, value: &Value) -> Result<String, Error> {
    purity_wire::digest(tag, value).map_err(|_| Error::Conflict)
}

fn state_digest(state: &Value) -> Result<String, Error> {
    let bytes =
        zeroize::Zeroizing::new(purity_wire::canonical(state).map_err(|_| Error::Conflict)?);
    Ok(hex::encode(purity_wire::tagged(
        "Purity/LocalRecoveryState/v1",
        &bytes,
    )))
}

fn key_commitment(agreement: &SignedAgreement, role: RegtestRecoveryRole) -> Value {
    purity_swap::recovery_key_commitment(
        agreement,
        match role {
            RegtestRecoveryRole::Initiator => purity_swap::Role::Initiator,
            RegtestRecoveryRole::Participant => purity_swap::Role::Participant,
        },
    )
}

fn verify_keys(context: &str, keys: &Value, proof: &RegtestRecoveryKeyProof) -> Result<(), Error> {
    proof.verify(context, keys).map_err(|_| Error::Conflict)
}

fn candidate_actions(state: &Value) -> Result<Vec<Action>, Error> {
    let merged = crate::emergency_refund::merged_refund_state(state)?;
    let state = &merged;
    let mut actions = Vec::new();
    for (field, prefix, kind, array) in [
        ("frozen_funding", "funding", "BROADCAST_FUNDING", false),
        ("queued_first_redeem", "redeem", "BROADCAST_REDEEM", false),
        (
            "first_redeem_replacements",
            "redeem",
            "BROADCAST_REDEEM",
            true,
        ),
        (
            "queued_second_redeem",
            "second-redeem",
            "BROADCAST_SECOND_REDEEM",
            false,
        ),
        (
            "second_redeem_replacements",
            "second-redeem",
            "BROADCAST_SECOND_REDEEM",
            true,
        ),
        ("funding_cancel", "cancel", "BROADCAST_CANCEL", false),
        (
            "funding_cancel_replacements",
            "cancel",
            "BROADCAST_CANCEL",
            true,
        ),
        ("refund_attempts", "refund", "BROADCAST_REFUND", true),
        ("funding_cpfp_attempts", "cpfp", "BROADCAST_CPFP", true),
    ] {
        if field == "frozen_funding" && state["funding_released"] != true {
            continue;
        }
        let Some(value) = state.get(field) else {
            continue;
        };
        let records = if array {
            value.as_array().ok_or(Error::Conflict)?.as_slice()
        } else {
            std::slice::from_ref(value)
        };
        for candidate in records {
            let txid = Txid::from_str(candidate["txid"].as_str().ok_or(Error::Conflict)?)
                .map_err(|_| Error::Conflict)?;
            let raw = candidate["raw_hex"].as_str().ok_or(Error::Conflict)?;
            let bytes = hex::decode(raw).map_err(|_| Error::Conflict)?;
            let tx: Transaction = deserialize(&bytes).map_err(|_| Error::Conflict)?;
            if tx.compute_txid() != txid || serialize(&tx) != bytes {
                return Err(Error::Conflict);
            }
            let action = Action {
                id: format!("{prefix}:{txid}"),
                payload: json!({"type":kind,"txid":txid.to_string(),"raw_hex":raw}),
            };
            if actions.iter().any(|old: &Action| old.id == action.id) {
                return Err(Error::Conflict);
            }
            actions.push(action);
        }
    }
    Ok(actions)
}

fn recovery_actions(state: &Value) -> Result<Vec<Action>, Error> {
    let terminated = state["funding_cancel_requested"] == true
        || state.get("local_abort_event").is_some()
        || state.get("peer_abort_event").is_some();
    Ok(candidate_actions(state)?
        .into_iter()
        .filter(|action| !terminated || action.payload["type"] != "BROADCAST_FUNDING")
        .collect())
}

fn tip_value(tip: &TipObservation) -> Value {
    json!({"chain_profile":tip.profile,"tip_hash":tip.tip_hash,"height":tip.height.to_string(),
        "mtp":tip.mtp.to_string(),"chainwork":tip.chainwork})
}

fn select_backend<'a>(
    profile: &str,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&'a ElectrumBackend; 2],
) -> Result<RegtestRecoverySource<'a>, Error> {
    if profile == assets.base_chain_profile {
        Ok(backends[0].into())
    } else if profile == assets.quote_chain_profile {
        Ok(backends[1].into())
    } else {
        Err(Error::Conflict)
    }
}

fn outpoints(
    journal: &Journal,
    agreement: &SignedAgreement,
    state: &Value,
    role: RegtestRecoveryRole,
) -> Result<[Option<OutPoint>; 2], StageFundingError> {
    let own = if state.get("frozen_funding").is_some() {
        Some(crate::owned_frozen_regtest_htlc_outpoint(
            journal, agreement,
        )?)
    } else {
        None
    };
    if role == RegtestRecoveryRole::Initiator {
        Ok([
            own,
            crate::load_peer_second_funding_outpoint(journal, agreement)?,
        ])
    } else {
        let peer = if state.get("first_funding_notice_event").is_some() {
            Some(crate::funding::load_peer_first_funding_outpoint(
                journal, agreement,
            )?)
        } else {
            None
        };
        Ok([peer, own])
    }
}

/// Anyone can pay the leg amount to a public HTLC script, so such outputs are
/// listed in the review for the operator to approve instead of refusing it.
fn foreign_outputs(
    leg: &str,
    amount: u64,
    own: Option<OutPoint>,
    hits: &Value,
    mempool: &[(OutPoint, u64)],
) -> Vec<Value> {
    let own = own.map(|point| point.to_string());
    let mut found: Vec<Value> = hits
        .as_array()
        .into_iter()
        .flatten()
        .filter(|hit| {
            hit["leg"] == leg
                && purity_wire::uint(&hit["value_sat"]).ok() == Some(amount)
                && own.as_ref().is_none_or(|point| hit["outpoint"] != *point)
        })
        .map(|hit| json!({"outpoint":hit["outpoint"],"source":"watch"}))
        .collect();
    found.extend(
        mempool
            .iter()
            .filter(|(point, value)| *value == amount && Some(point.to_string()) != own)
            .map(|(point, _)| json!({"outpoint":point.to_string(),"source":"mempool"})),
    );
    found
}

fn snapshot(
    journal: &Journal,
    trade: &str,
    role: RegtestRecoveryRole,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
) -> Result<Value, StageFundingError> {
    if assets.base_chain_profile == assets.quote_chain_profile
        || backends[0].bound_runtime_profile_id() != assets.base_chain_profile
        || backends[1].bound_runtime_profile_id() != assets.quote_chain_profile
    {
        return Err(StageFundingError::Backend);
    }
    journal.current_writer()?;
    let (revision, state) = journal.load(trade)?.ok_or(StageFundingError::State)?;
    if journal.checkpoint.is_none()
        || state["recovery_only"] != true
        || state["restored_revision"]
            .as_u64()
            .filter(|r| *r > 0)
            .is_none()
        || !state["recovery_pending_actions"].is_array()
    {
        return Err(StageFundingError::State);
    }
    let agreement = crate::recover_signed_agreement_transcript(journal, trade, assets)?;
    let keys = key_commitment(&agreement, role);
    let ready = state["ready_sent"] == true;
    if ready
        && (state["watch_installed"] != true
            || state["ready_event"]["author_pubkey"] != keys["identity_pubkey"]
            || state["ready_event"]["payload"]["sender_role"]
                != serde_json::to_value(role).map_err(|_| Error::Conflict)?)
    {
        return Err(StageFundingError::State);
    }
    let points = outpoints(journal, &agreement, &state, role)?;
    let actions = candidate_actions(&state)?;
    let mut chains = Vec::new();
    for (index, leg) in [
        agreement.validated().first(),
        agreement.validated().second(),
    ]
    .into_iter()
    .enumerate()
    {
        let name = if index == 0 { "first" } else { "second" };
        let backend = select_backend(&leg.chain_profile, assets, backends)?;
        let path = backend
            .observe_regtest_header_path(&leg.chain_profile)
            .map_err(|_| StageFundingError::Backend)?;
        let tip = path.tip_observation();
        if ready {
            let cursor = &state["watch_cursors"][name];
            if cursor["tip_hash"] != tip.tip_hash
                || purity_wire::uint(&cursor["tip_height"]).ok() != Some(tip.height)
                || purity_wire::uint(&cursor["next_height"]).ok() != tip.height.checked_add(1)
            {
                return Err(StageFundingError::State);
            }
        }
        let script = leg.htlc.script_pubkey();
        let mempool = backend.mempool(&script, &leg.chain_profile)?;
        if !crate::watch::same_tip(tip, &mempool.tip) {
            return Err(StageFundingError::State);
        }
        let foreign = foreign_outputs(
            name,
            leg.amount,
            points[index],
            if ready {
                &state["watch_hits"]
            } else {
                &Value::Null
            },
            &mempool.outputs,
        );
        let funding = if let Some(point) = points[index] {
            let observed =
                crate::observe_regtest_htlc_resolution(&agreement, index == 0, point, backend)?;
            if !crate::watch::same_tip(tip, &observed.tip) {
                return Err(StageFundingError::State);
            }
            json!({"outpoint":point.to_string(),"funding_block":observed.funding_block,
                "funding_confirmations":observed.funding_confirmations.to_string(),"status":observed.status})
        } else {
            json!({"status":{"state":"unbound"}})
        };
        let mut transactions = Vec::new();
        for action in &actions {
            let own_leg = if role == RegtestRecoveryRole::Initiator {
                0
            } else {
                1
            };
            let action_leg = match action.payload["type"].as_str() {
                Some("BROADCAST_REDEEM") => 0,
                Some("BROADCAST_SECOND_REDEEM") => 1,
                _ => own_leg,
            };
            if action_leg != index {
                continue;
            }
            let txid = Txid::from_str(
                action.payload["txid"]
                    .as_str()
                    .ok_or(StageFundingError::State)?,
            )
            .map_err(|_| StageFundingError::State)?;
            let raw = action.payload["raw_hex"]
                .as_str()
                .ok_or(StageFundingError::State)?;
            let poll = backend.candidate(txid, raw, &leg.chain_profile)?;
            if !crate::watch::same_tip(tip, poll.path.tip_observation()) {
                return Err(StageFundingError::State);
            }
            let (status, transaction) = match poll.state {
                TransactionPollState::NotFound => (json!({"state":"not_found"}), None),
                TransactionPollState::Mempool(tx) => {
                    (json!({"state":"mempool"}), Some(tx.transaction))
                }
                TransactionPollState::Orphaned(tx) => {
                    (json!({"state":"orphaned"}), Some(tx.transaction))
                }
                TransactionPollState::Confirmed {
                    observation,
                    inclusion,
                } => (
                    json!({"state":"confirmed","block_hash":inclusion.block_hash,"confirmations":inclusion.confirmations.to_string()}),
                    Some(observation.transaction),
                ),
            };
            if transaction
                .is_some_and(|tx| hex::encode(serialize(&tx)) != action.payload["raw_hex"])
            {
                return Err(StageFundingError::State);
            }
            transactions.push(json!({"action_id":action.id,"txid":txid,"status":status,
                "candidate_digest":digest("Purity/LocalRecoveryCandidate/v1", &action.payload)?}));
        }
        let after = backend.mempool(&script, &leg.chain_profile)?;
        if after.marker != mempool.marker
            || !crate::watch::same_tip(tip, &after.tip)
            || !tip.is_fresh(now()?, 30)
        {
            return Err(StageFundingError::State);
        }
        let mut chain = mempool.marker;
        chain["tip"] = tip_value(tip);
        chain["funding"] = funding;
        chain["transactions"] = transactions.into();
        chain["refund_mature"] = leg.htlc.refund_available(tip.mtp).into();
        if !foreign.is_empty() {
            chain["foreign_outputs"] = foreign.into();
        }
        chains.push(chain);
    }
    journal.current_writer()?;
    if journal.load(trade)? != Some((revision, state.clone())) {
        return Err(StageFundingError::State);
    }
    Ok(
        json!({"kind":"regtest-recovery-authorization-v1","trade_id":trade,
        "agreement_id":agreement.validated().agreement_id(),"role":role,"keys":keys,
        "journal_revision":revision.to_string(),"writer_epoch":journal.writer_epoch.to_string(),"restored_revision":state["restored_revision"].as_u64().ok_or(Error::Conflict)?.to_string(),
        "state_digest":state_digest(&state)?,"chains":chains,"deadlines_utc":agreement.validated().terms()["deadlines"],
        "new_trades_allowed":false}),
    )
}

/// Read-only reconciliation. The caller must first catch up the restored watches;
/// this review is neither a dispatch grant nor an inventory/finality decision.
pub fn prepare_regtest_recovery_authorization(
    journal: &Journal,
    trade: &str,
    role: RegtestRecoveryRole,
    assets: &ApprovedAssetLimits<'_>,
    backends: [&ElectrumBackend; 2],
) -> Result<RegtestRecoveryAuthorizationReview, StageFundingError> {
    let mut body = snapshot(journal, trade, role, assets, backends)?;
    body["reviewed_at_utc"] = now()?.to_string().into();
    let context = digest("Purity/LocalRecoveryAuthorization/v1", &body)?;
    Ok(RegtestRecoveryAuthorizationReview { body, context })
}

/// Restores only existing transaction candidates. Every subsequent money effect
/// still requires its specialized dispatcher and current independent permission.
pub fn authorize_regtest_recovery<F>(
    journal: &mut Journal,
    request: &RegtestRecoveryAuthorizationRequest<'_>,
    approve: F,
) -> Result<Option<u64>, StageFundingError>
where
    F: FnOnce(&RegtestRecoveryAuthorizationReview) -> bool,
{
    let mut expected = request.review.body.clone();
    let at = purity_wire::uint(&expected["reviewed_at_utc"]).map_err(|_| Error::Conflict)?;
    if now()?.checked_sub(at).is_none_or(|age| age > 30)
        || digest("Purity/LocalRecoveryAuthorization/v1", &expected)? != request.review.context
    {
        return Err(StageFundingError::State);
    }
    expected
        .as_object_mut()
        .ok_or(Error::Conflict)?
        .remove("reviewed_at_utc");
    if snapshot(
        journal,
        request.trade_id,
        request.role,
        request.assets,
        request.backends,
    )? != expected
    {
        return Err(StageFundingError::State);
    }
    verify_keys(
        request.review.context(),
        &expected["keys"],
        request.key_proof,
    )?;
    if !approve(request.review) {
        return Ok(None);
    }
    if snapshot(
        journal,
        request.trade_id,
        request.role,
        request.assets,
        request.backends,
    )? != expected
        || now()?.checked_sub(at).is_none_or(|age| age > 30)
    {
        return Err(StageFundingError::State);
    }
    let (revision, mut state) = journal.load(request.trade_id)?.ok_or(Error::Conflict)?;
    if purity_wire::uint(&expected["journal_revision"]).ok() != Some(revision)
        || state_digest(&state)? != expected["state_digest"]
    {
        return Err(StageFundingError::State);
    }
    let actions = recovery_actions(&state)?;
    state["recovery_only"] = false.into();
    state = crate::emergency_refund::merged_refund_state(&state)?;
    state.as_object_mut().ok_or(Error::Conflict)?.entry("recovery_authorizations")
        .or_insert_with(|| json!([])).as_array_mut().ok_or(Error::Conflict)?
        .push(json!({"body":request.review.body,"context":request.review.context,"key_proof":request.key_proof}));
    Ok(Some(journal.commit_inner(
        request.trade_id,
        revision,
        &state,
        &actions,
        CommitAuthority::RecoveryAuthorization,
    )?))
}

pub(crate) fn validate_state(id: &str, state: &Value) -> Result<(), Error> {
    let Some(records) = state.get("recovery_authorizations") else {
        return Ok(());
    };
    let records = records
        .as_array()
        .filter(|rows| !rows.is_empty() && rows.len() <= 1024)
        .ok_or(Error::Conflict)?;
    for record in records {
        let body = &record["body"];
        if record.as_object().map(|o| o.len()) != Some(3)
            || body["kind"] != "regtest-recovery-authorization-v1"
            || body["trade_id"] != id
            || body["new_trades_allowed"] != false
            || body["chains"].as_array().map(Vec::len) != Some(2)
            || digest("Purity/LocalRecoveryAuthorization/v1", body)? != record["context"]
        {
            return Err(Error::Conflict);
        }
        let proof: RegtestRecoveryKeyProof =
            serde_json::from_value(record["key_proof"].clone()).map_err(|_| Error::Conflict)?;
        verify_keys(
            record["context"].as_str().ok_or(Error::Conflict)?,
            &body["keys"],
            &proof,
        )?;
        let events = crate::validate_transcript_against_state(id, state)?.ok_or(Error::Conflict)?;
        let terms = &events[2].value()["payload"]["settlement"];
        let initiator = match body["role"].as_str() {
            Some("Initiator") => true,
            Some("Participant") => false,
            _ => return Err(Error::Conflict),
        };
        let maker = (terms["initiator_party"] == "maker") == initiator;
        if body["agreement_id"] != events[2].value()["payload"]["agreement_id"]
            || body["keys"]
                != json!({"identity_pubkey":terms[if maker {"maker_pubkey"} else {"taker_pubkey"}],
                "first_pubkey":terms["first"][if initiator {"refund_pubkey"} else {"redeem_pubkey"}],
                "second_pubkey":terms["second"][if initiator {"redeem_pubkey"} else {"refund_pubkey"}]})
        {
            return Err(Error::Conflict);
        }
        for field in [
            "journal_revision",
            "restored_revision",
            "reviewed_at_utc",
            "writer_epoch",
        ] {
            purity_wire::uint(&body[field]).map_err(|_| Error::Conflict)?;
        }
        if purity_wire::uint(&body["writer_epoch"]).map_err(|_| Error::Conflict)? == 0 {
            return Err(Error::Conflict);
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
    let Some(previous) = previous else {
        return if !restoring && state.get("recovery_authorizations").is_some() {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    };
    for field in ["restored_revision", "recovery_pending_actions"] {
        if previous.get(field) != state.get(field) {
            return Err(Error::Conflict);
        }
    }
    if !authorized {
        return if previous.get("recovery_authorizations") != state.get("recovery_authorizations") {
            Err(Error::Conflict)
        } else {
            Ok(())
        };
    }
    let old = previous["recovery_authorizations"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let new = state["recovery_authorizations"]
        .as_array()
        .ok_or(Error::Conflict)?;
    if previous["recovery_only"] != true
        || state["recovery_only"] != false
        || new.len() != old.len() + 1
        || &new[..old.len()] != old
        || new.last().ok_or(Error::Conflict)?["body"]["state_digest"] != state_digest(previous)?
    {
        return Err(Error::Conflict);
    }
    let mut expected = crate::emergency_refund::merged_refund_state(previous)?;
    expected["recovery_only"] = false.into();
    expected["recovery_authorizations"] = state["recovery_authorizations"].clone();
    if &expected != state
        || serde_json::to_value(recovery_actions(previous)?).map_err(|_| Error::Conflict)?
            != serde_json::to_value(actions).map_err(|_| Error::Conflict)?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::{
        secp256k1::{Keypair, Message, Secp256k1, SecretKey},
        PublicKey,
    };

    fn key(n: u8) -> SecretKey {
        let mut bytes = [0; 32];
        bytes[31] = n;
        SecretKey::from_slice(&bytes).unwrap()
    }

    #[test]
    fn foreign_outputs_of_the_leg_amount_are_listed_for_review() {
        let own = OutPoint::new(Txid::from_str(&"11".repeat(32)).unwrap(), 0);
        let other = OutPoint::new(Txid::from_str(&"22".repeat(32)).unwrap(), 1);
        let hits = json!([
            {"leg":"first","outpoint":own.to_string(),"value_sat":"5000"},
            {"leg":"first","outpoint":other.to_string(),"value_sat":"5000"},
            {"leg":"first","outpoint":other.to_string(),"value_sat":"4999"},
            {"leg":"second","outpoint":other.to_string(),"value_sat":"5000"},
        ]);
        let mempool = [(own, 5000), (other, 5000), (other, 1)];
        assert_eq!(
            foreign_outputs("first", 5000, Some(own), &hits, &mempool),
            vec![
                json!({"outpoint":other.to_string(),"source":"watch"}),
                json!({"outpoint":other.to_string(),"source":"mempool"}),
            ]
        );
        assert_eq!(foreign_outputs("first", 5000, None, &hits, &[]).len(), 2);
    }

    #[test]
    fn wrong_recovery_profile_does_not_contact_electrum() {
        use std::{io::ErrorKind, net::TcpListener, sync::mpsc, thread, time::Duration};

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let profile = crate::fixture_electrum::electrum_profile("purity", &"11".repeat(32));
        let backend = ElectrumBackend::from_runtime_profile(
            &format!("tcp://{}", listener.local_addr().unwrap()),
            &profile,
        )
        .unwrap();
        let (finished, stop) = mpsc::channel();
        let server = thread::spawn(move || {
            let mut connections = 0;
            loop {
                match listener.accept() {
                    Ok((_, _)) => connections += 1,
                    Err(error) if error.kind() == ErrorKind::WouldBlock => {}
                    Err(error) => panic!("test listener failed: {error}"),
                }
                if stop.recv_timeout(Duration::from_millis(2)).is_ok() {
                    return connections;
                }
            }
        });
        let source = RegtestRecoverySource::from(&backend);
        let path = source.observe_regtest_header_path("regtest");
        let indexed = source.observe_regtest_headers_at("regtest", &[1]);
        let tip = source.observe_tip("regtest");
        finished.send(()).unwrap();
        assert_eq!(server.join().unwrap(), 0);
        assert!(matches!(path, Err(LookupFailure::WrongChain)));
        assert!(matches!(indexed, Err(LookupFailure::WrongChain)));
        assert!(matches!(tip, Err(StageFundingError::Backend)));
    }

    #[test]
    fn recovery_review_checks_electrum_profiles_before_reading_trade() {
        use crate::fixture_electrum::electrum_profile;
        let base = electrum_profile("purity", &"11".repeat(32));
        let quote = electrum_profile("bitcoin", &"11".repeat(32));
        let base_backend =
            ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:1", &base).unwrap();
        let quote_backend =
            ElectrumBackend::from_runtime_profile("tcp://127.0.0.1:2", &quote).unwrap();
        let assets = ApprovedAssetLimits {
            base_asset_profile: "base",
            quote_asset_profile: "quote",
            base_chain_profile: base.id(),
            quote_chain_profile: quote.id(),
            base_max_money: 2_100_000_000_000_000,
            quote_max_money: 2_100_000_000_000_000,
            base_dust: 546,
            quote_dust: 546,
        };
        let journal = Journal::memory().unwrap();
        assert!(matches!(
            prepare_regtest_recovery_authorization(
                &journal,
                "missing-trade",
                RegtestRecoveryRole::Initiator,
                &assets,
                [&quote_backend, &base_backend],
            ),
            Err(StageFundingError::Backend)
        ));
        assert!(matches!(
            prepare_regtest_recovery_authorization(
                &journal,
                "missing-trade",
                RegtestRecoveryRole::Initiator,
                &assets,
                [&base_backend, &quote_backend],
            ),
            Err(StageFundingError::State)
        ));
    }

    #[test]
    fn all_three_keys_must_sign_the_exact_recovery_context() {
        let secp = Secp256k1::new();
        let message = Message::from_digest([7; 32]);
        let pair = Keypair::from_secret_key(&secp, &key(1));
        let keys = json!({"identity_pubkey":pair.x_only_public_key().0.to_string(),
            "first_pubkey":PublicKey::new(key(12).public_key(&secp)).to_string(),
            "second_pubkey":PublicKey::new(key(11).public_key(&secp)).to_string()});
        let proof = RegtestRecoveryKeyProof {
            identity_signature: secp.sign_schnorr_no_aux_rand(&message, &pair).to_string(),
            first_signature: secp.sign_ecdsa(&message, &key(12)).to_string(),
            second_signature: secp.sign_ecdsa(&message, &key(11)).to_string(),
        };
        assert!(verify_keys(&hex::encode([7; 32]), &keys, &proof).is_ok());
        assert!(verify_keys(&hex::encode([8; 32]), &keys, &proof).is_err());
        let mut wrong = proof.clone();
        wrong.first_signature = proof.second_signature.clone();
        assert!(verify_keys(&hex::encode([7; 32]), &keys, &wrong).is_err());
        wrong = proof.clone();
        wrong.identity_signature = secp
            .sign_schnorr_no_aux_rand(&message, &Keypair::from_secret_key(&secp, &key(2)))
            .to_string();
        assert!(verify_keys(&hex::encode([7; 32]), &keys, &wrong).is_err());
        wrong = proof.clone();
        wrong.identity_signature = wrong.identity_signature.to_uppercase();
        assert!(verify_keys(&hex::encode([7; 32]), &keys, &wrong).is_err());
        wrong = proof.clone();
        wrong.second_signature = wrong.second_signature.to_uppercase();
        assert!(verify_keys(&hex::encode([7; 32]), &keys, &wrong).is_err());
        wrong = proof;
        wrong.second_signature = "00".into();
        assert!(verify_keys(&hex::encode([7; 32]), &keys, &wrong).is_err());
    }

    #[test]
    fn recovery_import_rejects_invalid_revision_and_pending_shape() {
        for (revision, pending) in [
            (json!(0), json!([])),
            (Value::Null, json!([])),
            (json!(1), Value::Null),
            (json!(1), json!({})),
        ] {
            let body = json!({"revision":revision,"state":{},"pending":pending});
            let aad = serde_json::to_vec(&("purity-recovery-1", "trade")).unwrap();
            let package = json!({"version":"1","trade_id":"trade",
                "ciphertext":crate::seal_value(&[9;32], &aad, &body).unwrap()});
            let mut journal = Journal::memory().unwrap();
            assert!(journal.import_recovery(&package, &[9; 32]).is_err());
            assert!(journal.load("trade").unwrap().is_none());
        }
    }

    #[test]
    fn authorization_records_require_a_positive_writer_epoch() {
        let vectors: Value =
            serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
        let terms = &vectors[2]["event"]["payload"]["settlement"];
        let trade = terms["trade_id"].as_str().unwrap();
        let keys = json!({"identity_pubkey":terms["maker_pubkey"],
            "first_pubkey":terms["first"]["refund_pubkey"],"second_pubkey":terms["second"]["redeem_pubkey"]});
        for epoch in [None, Some(json!("0")), Some(json!("-1"))] {
            let mut body = json!({"kind":"regtest-recovery-authorization-v1","trade_id":trade,
                "agreement_id":vectors[2]["event"]["payload"]["agreement_id"],"role":"Initiator","keys":keys,
                "journal_revision":"1","restored_revision":"1","reviewed_at_utc":"1800000001",
                "chains":[{},{}],"new_trades_allowed":false});
            if let Some(epoch) = epoch {
                body["writer_epoch"] = epoch;
            }
            let context = digest("Purity/LocalRecoveryAuthorization/v1", &body).unwrap();
            let message = Message::from_digest(hex::decode(&context).unwrap().try_into().unwrap());
            let secp = Secp256k1::new();
            let proof = RegtestRecoveryKeyProof {
                identity_signature: secp
                    .sign_schnorr_no_aux_rand(&message, &Keypair::from_secret_key(&secp, &key(1)))
                    .to_string(),
                first_signature: secp.sign_ecdsa(&message, &key(12)).to_string(),
                second_signature: secp.sign_ecdsa(&message, &key(11)).to_string(),
            };
            let state = json!({"signed_agreement_transcript":{"version":"1","verified_at_utc":"1800000001",
                "future_tolerance_seconds":"0","order":vectors[0]["event"],"take":vectors[1]["event"],"accept":vectors[2]["event"]},
                "recovery_authorizations":[{"body":body,"context":context,"key_proof":proof}]});
            assert!(validate_state(trade, &state).is_err());
        }
    }
    fn projected_refund(record: &Value, previous: Value) -> Value {
        json!({"agreement_id":record["body"]["agreement_id"],"leg":record["body"]["leg"],
            "outpoint":record["body"]["outpoint"],"txid":record["txid"],"raw_hex":record["raw_hex"],
            "fee_sat":record["body"]["fee_sat"],"previous_txid":previous})
    }

    #[test]
    fn emergency_candidates_join_recovery_actions_without_resigning_or_duplicates() {
        let (_, mut state) = crate::emergency_refund::tests::fixture(100);
        let record = state["emergency_refunds"][0].clone();
        let actions = candidate_actions(&state).unwrap();
        let refunds: Vec<_> = actions
            .iter()
            .filter(|a| a.payload["type"] == "BROADCAST_REFUND")
            .collect();
        assert_eq!(refunds.len(), 1);
        assert_eq!(
            refunds[0].id,
            format!("refund:{}", record["txid"].as_str().unwrap())
        );
        assert_eq!(refunds[0].payload["raw_hex"], record["raw_hex"]);
        state["refund_attempts"] = json!([projected_refund(&record, Value::Null)]);
        assert_eq!(
            serde_json::to_value(candidate_actions(&state).unwrap()).unwrap(),
            serde_json::to_value(actions).unwrap()
        );
        state["refund_attempts"][0]["fee_sat"] = json!("101");
        assert!(candidate_actions(&state).is_err());
    }

    #[test]
    fn recovery_authority_imports_exact_emergency_projection_and_preserves_every_other_field() {
        let (_, before) = crate::emergency_refund::tests::fixture(100);
        let mut state = before.clone();
        state["refund_attempts"] = json!([projected_refund(
            &before["emergency_refunds"][0],
            Value::Null
        )]);
        state["recovery_only"] = false.into();
        state["recovery_authorizations"] =
            json!([{"body":{"state_digest":state_digest(&before).unwrap()}}]);
        let actions = candidate_actions(&state).unwrap();
        assert!(validate_transition(Some(&before), &state, &actions, false, true).is_ok());
        for field in [
            "secret_exposure_possible",
            "watch_reorg_pending",
            "emergency_refunds",
        ] {
            let mut bad = state.clone();
            bad.as_object_mut().unwrap().remove(field);
            assert!(validate_transition(Some(&before), &bad, &actions, false, true).is_err());
        }
        assert!(validate_transition(Some(&before), &state, &[], false, true).is_err());
        let mut reimport = state.clone();
        reimport["recovery_only"] = true.into();
        let mut again = reimport.clone();
        again["recovery_only"] = false.into();
        again["recovery_authorizations"]
            .as_array_mut()
            .unwrap()
            .push(json!({"body":{"state_digest":state_digest(&reimport).unwrap()}}));
        assert!(validate_transition(Some(&reimport), &again, &actions, false, true).is_ok());
    }
    #[test]
    fn emergency_projection_follows_existing_refund_fees_and_survives_later_normal_attempts() {
        let (_, older) = crate::emergency_refund::tests::fixture(50);
        let (_, mut state) = crate::emergency_refund::tests::fixture(100);
        let old = projected_refund(&older["emergency_refunds"][0], Value::Null);
        state["refund_attempts"] = json!([old.clone()]);
        let merged = crate::emergency_refund::merged_refund_state(&state).unwrap();
        let expected = projected_refund(&state["emergency_refunds"][0], old["txid"].clone());
        assert_eq!(merged["refund_attempts"], json!([old, expected]));
        assert_eq!(
            crate::emergency_refund::merged_refund_state(&merged).unwrap(),
            merged
        );
        let (_, later) = crate::emergency_refund::tests::fixture(200);
        let next = projected_refund(&later["emergency_refunds"][0], expected["txid"].clone());
        let mut after = merged.clone();
        after["refund_attempts"]
            .as_array_mut()
            .unwrap()
            .push(next.clone());
        assert_eq!(
            crate::emergency_refund::merged_refund_state(&after).unwrap(),
            after
        );
        state["refund_attempts"] = json!([projected_refund(
            &later["emergency_refunds"][0],
            Value::Null
        )]);
        assert!(crate::emergency_refund::merged_refund_state(&state).is_err());
    }

    #[test]
    fn terminated_recovery_observes_funding_but_never_reconstructs_its_broadcast() {
        let tx = Transaction {
            version: bitcoin::transaction::Version::TWO,
            lock_time: bitcoin::absolute::LockTime::ZERO,
            input: vec![bitcoin::TxIn {
                previous_output: OutPoint::null(),
                ..Default::default()
            }],
            output: vec![bitcoin::TxOut {
                value: bitcoin::Amount::from_sat(1000),
                script_pubkey: bitcoin::ScriptBuf::new(),
            }],
        };
        let candidate =
            json!({"txid":tx.compute_txid().to_string(),"raw_hex":hex::encode(serialize(&tx))});
        let base =
            json!({"funding_released":true,"frozen_funding":candidate,"funding_cancel":candidate});
        let observed = candidate_actions(&base).unwrap();
        assert_eq!(observed.len(), 2);
        assert_eq!(
            serde_json::to_value(recovery_actions(&base).unwrap()).unwrap(),
            serde_json::to_value(&observed).unwrap()
        );
        for (field, value) in [
            ("local_abort_event", json!({})),
            ("peer_abort_event", json!({})),
            ("funding_cancel_requested", json!(true)),
        ] {
            let mut terminated = base.clone();
            terminated[field] = value;
            assert_eq!(
                serde_json::to_value(candidate_actions(&terminated).unwrap()).unwrap(),
                serde_json::to_value(&observed).unwrap()
            );
            let rebuilt = recovery_actions(&terminated).unwrap();
            assert_eq!(rebuilt.len(), 1);
            assert_eq!(rebuilt[0].payload["type"], "BROADCAST_CANCEL");
            assert_eq!(rebuilt[0].payload["raw_hex"], candidate["raw_hex"]);
            terminated["recovery_only"] = true.into();
            terminated["emergency_funding_cancel"] = json!({"body":{"marker":"original"}});
            terminated["emergency_funding_cancel_replacements"] = json!([{"marker":"immutable"}]);
            let mut active = terminated.clone();
            active["recovery_only"] = false.into();
            active["recovery_authorizations"] =
                json!([{"body":{"state_digest":state_digest(&terminated).unwrap()}}]);
            validate_transition(Some(&terminated), &active, &rebuilt, false, true).unwrap();
            assert!(
                validate_transition(Some(&terminated), &active, &observed, false, true).is_err()
            );
            for f in [
                "frozen_funding",
                "funding_cancel",
                "emergency_funding_cancel",
                "emergency_funding_cancel_replacements",
            ] {
                let mut bad = active.clone();
                bad.as_object_mut().unwrap().remove(f);
                assert!(
                    validate_transition(Some(&terminated), &bad, &rebuilt, false, true).is_err()
                );
            }
        }
    }
}
