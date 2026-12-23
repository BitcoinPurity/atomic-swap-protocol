use crate::{
    funding::BrowserFundingReview,
    refund::BrowserRefundReview,
    reveal::BrowserRevealPlan,
    swap::integer,
    transactions::{decode, Context},
};
use purity_swap::{Role, SignedAgreement, TradeState};
use purity_wire::{verify, VerifyTime};
use serde::Deserialize;
use serde_json::json;
use wasm_bindgen::prelude::*;

fn invalid() -> JsValue {
    JsValue::from_str("invalid browser control state")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct State {
    role: Role,
    ready_sent: bool,
    peer_ready: bool,
    watch_installed: bool,
    funding_released: bool,
    secret_exposure_possible: bool,
    settled: bool,
    recovery_only: bool,
}
impl State {
    fn restored(self, role: Role) -> Result<TradeState, JsValue> {
        if self.role != role
            || self.ready_sent && !self.watch_installed
            || self.funding_released
                && !(self.ready_sent && self.peer_ready && self.watch_installed)
            || self.secret_exposure_possible && (!self.funding_released || role != Role::Initiator)
        {
            return Err(invalid());
        }
        let mut state = TradeState {
            role: self.role,
            ready_sent: self.ready_sent,
            peer_ready: self.peer_ready,
            watch_installed: self.watch_installed,
            funding_released: self.funding_released,
            secret_exposure_possible: self.secret_exposure_possible,
            settled: self.settled,
            recovery_only: self.recovery_only,
        };
        state.abort();
        Ok(state)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    format: String,
    trade_id: String,
    agreement_id: String,
    accept_event_id: String,
    local_author_pubkey: String,
    state: State,
    funds_authorized: bool,
    secret_exposure_authorized: bool,
}

#[wasm_bindgen]
pub struct BrowserSwapState {
    agreement: SignedAgreement,
    context: Context,
    local_author: String,
    state: TradeState,
}
impl BrowserSwapState {
    pub(super) fn new_with_agreements(
        context_json: &str,
        local_author_pubkey: &str,
        agreements: Option<&crate::transactions::AgreementScope>,
    ) -> Result<BrowserSwapState, JsValue> {
        let context: Context = decode(context_json)?;
        let agreement = context.agreement_with(agreements)?;
        let terms = agreement.validated().terms();
        let maker = terms["maker_pubkey"] == local_author_pubkey;
        let taker = terms["taker_pubkey"] == local_author_pubkey;
        if maker == taker {
            return Err(invalid());
        }
        let initiator = if terms["initiator_party"] == "maker" {
            maker
        } else {
            taker
        };
        let role = if initiator {
            Role::Initiator
        } else {
            Role::Participant
        };
        Ok(Self {
            agreement,
            context,
            local_author: local_author_pubkey.into(),
            state: TradeState::new(role),
        })
    }

    pub(super) fn recover_with_agreements(
        context_json: &str,
        local_author_pubkey: &str,
        checkpoint_json: &str,
        agreements: Option<&crate::transactions::AgreementScope>,
    ) -> Result<BrowserSwapState, JsValue> {
        let mut control = Self::new_with_agreements(context_json, local_author_pubkey, agreements)?;
        let checkpoint: Saved = decode(checkpoint_json)?;
        let terms = control.agreement.validated();
        if checkpoint.format != "purity-browser-control-v1"
            || checkpoint.trade_id != terms.trade_id()
            || checkpoint.agreement_id != terms.agreement_id()
            || checkpoint.accept_event_id != control.agreement.accept_event_id()
            || checkpoint.local_author_pubkey != local_author_pubkey
            || checkpoint.funds_authorized
            || checkpoint.secret_exposure_authorized
        {
            return Err(invalid());
        }
        control.state = checkpoint.state.restored(control.state.role)?;
        Ok(control)
    }
}

#[wasm_bindgen]
impl BrowserSwapState {
    #[wasm_bindgen(constructor)]
    pub fn new(context_json: &str, local_author_pubkey: &str) -> Result<BrowserSwapState, JsValue> {
        Self::new_with_agreements(context_json, local_author_pubkey, None)
    }

    pub fn recover(
        context_json: &str,
        local_author_pubkey: &str,
        checkpoint_json: &str,
    ) -> Result<BrowserSwapState, JsValue> {
        Self::recover_with_agreements(context_json, local_author_pubkey, checkpoint_json, None)
    }

    pub fn recover_authorized(
        context_json: &str,
        local_author_pubkey: &str,
        checkpoint_json: &str,
        authorization_json: &str,
    ) -> Result<BrowserSwapState, JsValue> {
        let record = crate::recovery_authorization::validate(
            context_json,
            local_author_pubkey,
            authorization_json,
        )?;
        Self::restore_authorized(
            context_json,
            local_author_pubkey,
            checkpoint_json,
            &record["body"]["review"]["preserved_state"],
        )
    }

    pub fn recover_watch_authorized(
        context_json: &str,
        local_author_pubkey: &str,
        checkpoint_json: &str,
        authorization_json: &str,
    ) -> Result<BrowserSwapState, JsValue> {
        let record = crate::watch_authorization::validate(
            context_json,
            local_author_pubkey,
            authorization_json,
        )?;
        Self::restore_authorized(
            context_json,
            local_author_pubkey,
            checkpoint_json,
            &record["body"]["watch_review"]["review"]["preserved_state"],
        )
    }

    pub fn record_local_ready(
        &mut self,
        ready_json: &str,
        watch_installed: bool,
        now_utc: &str,
    ) -> Result<(), JsValue> {
        let now = integer(now_utc)?;
        let ready = verify(
            ready_json.as_bytes(),
            VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .map_err(|_| invalid())?;
        self.agreement
            .validate_ready(&ready, self.state.role, now)
            .map_err(|_| invalid())?;
        self.state.ready(watch_installed).map_err(|_| invalid())
    }

    pub fn record_peer_ready(&mut self, ready_json: &str, now_utc: &str) -> Result<(), JsValue> {
        if self.state.recovery_only {
            return Err(invalid());
        }
        let now = integer(now_utc)?;
        let ready = verify(
            ready_json.as_bytes(),
            VerifyTime {
                now,
                future_tolerance: 0,
            },
        )
        .map_err(|_| invalid())?;
        let peer = match self.state.role {
            Role::Initiator => Role::Participant,
            Role::Participant => Role::Initiator,
        };
        self.agreement
            .validate_ready(&ready, peer, now)
            .map_err(|_| invalid())?;
        self.state.peer_ready = true;
        Ok(())
    }

    pub fn record_ready_pair(
        &mut self,
        initiator_json: &str,
        participant_json: &str,
        watch_installed: bool,
        now_utc: &str,
    ) -> Result<(), JsValue> {
        let now = integer(now_utc)?;
        let time = VerifyTime {
            now,
            future_tolerance: 0,
        };
        let initiator = verify(initiator_json.as_bytes(), time).map_err(|_| invalid())?;
        let participant = verify(participant_json.as_bytes(), time).map_err(|_| invalid())?;
        self.agreement
            .validate_ready_pair(&initiator, &participant, now)
            .map_err(|_| invalid())?;
        self.state.ready(watch_installed).map_err(|_| invalid())?;
        self.state.peer_ready = true;
        Ok(())
    }

    pub fn record_public_secret(
        &mut self,
        frozen_request_json: &str,
        frozen_at_utc: &str,
        spend_record_json: &str,
    ) -> Result<(), JsValue> {
        let context = serde_json::to_string(&self.context).map_err(|_| invalid())?;
        let record: serde_json::Value =
            serde_json::from_str(&crate::funding::validate_frozen_browser_spend(
                &context,
                frozen_request_json,
                &self.local_author,
                frozen_at_utc,
                spend_record_json,
            )?)
            .map_err(|_| invalid())?;
        if !self.state.funding_released || record["secret_hex"].is_null() {
            return Err(invalid());
        }
        if self.state.role == Role::Initiator {
            self.state.secret_exposure_possible = true;
        }
        Ok(())
    }

    pub fn record_mempool_preimage(
        &mut self,
        frozen_request_json: &str,
        frozen_at_utc: &str,
        record_json: &str,
    ) -> Result<(), JsValue> {
        let context = serde_json::to_string(&self.context).map_err(|_| invalid())?;
        crate::mempool::validate_browser_mempool_preimage(
            &context,
            frozen_request_json,
            &self.local_author,
            frozen_at_utc,
            record_json,
        )?;
        if !self.state.funding_released {
            return Err(invalid());
        }
        if self.state.role == Role::Initiator {
            self.state.secret_exposure_possible = true;
        }
        Ok(())
    }

    pub fn halt(&mut self, reason: &str) -> Result<(), JsValue> {
        match reason {
            "ABORT" => self.state.abort(),
            "CHAIN_REORG" => self.state.reorg(),
            _ => return Err(invalid()),
        }
        Ok(())
    }

    pub fn mark_reveal_exposure(
        &mut self,
        review: &BrowserRevealPlan,
        frozen_request: &str,
        frozen_at: &str,
        signature: &str,
        now: &str,
    ) -> Result<String, JsValue> {
        if self.state.role != Role::Initiator
            || !self.state.funding_released
            || self.state.secret_exposure_possible
            || self.state.settled
            || review.actor()? != self.local_author
            || review.agreement_id()? != self.agreement.validated().agreement_id()
        {
            return Err(invalid());
        }
        self.state
            .can_fund(
                integer(now)?,
                self.agreement.validated().latest_reveal_utc(),
            )
            .map_err(|_| invalid())?;
        let record = review.exposure_record(frozen_request, frozen_at, signature, now)?;
        self.state.secret_exposure_possible = true;
        Ok(record)
    }

    pub fn freeze_funding(
        &mut self,
        review: &BrowserFundingReview,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        if self.state.funding_released || self.state.secret_exposure_possible || self.state.settled
        {
            return Err(invalid());
        }
        let record = review.frozen_record(now_utc)?;
        let terms = self.agreement.validated();
        let (leg, cutoff) = match self.state.role {
            Role::Initiator => ("first", terms.first_funding_utc()),
            Role::Participant => ("second", terms.second_funding_utc()),
        };
        if record["trade_id"] != terms.trade_id()
            || record["agreement_id"] != terms.agreement_id()
            || record["accept_event_id"] != self.agreement.accept_event_id()
            || record["local_author_pubkey"] != self.local_author
            || record["leg"] != leg
        {
            return Err(invalid());
        }
        self.state
            .can_fund(integer(now_utc)?, cutoff)
            .map_err(|_| invalid())?;
        self.state.funding_released = true;
        Ok(record.to_string())
    }

    pub fn funding_action(
        &self,
        review: &BrowserFundingReview,
        frozen_request_json: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        if !self.state.funding_released || self.state.secret_exposure_possible || self.state.settled
        {
            return Err(invalid());
        }
        let record = review.frozen_record(now_utc)?;
        let terms = self.agreement.validated();
        let (leg, cutoff) = match self.state.role {
            Role::Initiator => ("first", terms.first_funding_utc()),
            Role::Participant => ("second", terms.second_funding_utc()),
        };
        if record["trade_id"] != terms.trade_id()
            || record["agreement_id"] != terms.agreement_id()
            || record["accept_event_id"] != self.agreement.accept_event_id()
            || record["local_author_pubkey"] != self.local_author
            || record["leg"] != leg
            || record["request_json"] != frozen_request_json
        {
            return Err(invalid());
        }
        self.state
            .can_fund(integer(now_utc)?, cutoff)
            .map_err(|_| invalid())?;
        let txid = record["txid"].as_str().ok_or_else(invalid)?;
        Ok(json!({"action_id":format!("funding:{txid}"),"kind":"BROADCAST_FUNDING", "payload":{
            "type":"BROADCAST_FUNDING","txid":txid,"raw_hex":record["signed_tx_hex"]},"acknowledged":false}).to_string())
    }

    pub fn snapshot(&self) -> String {
        let terms = self.agreement.validated();
        json!({"format":"purity-browser-control-v1", "trade_id":terms.trade_id(),
            "agreement_id":terms.agreement_id(), "accept_event_id":self.agreement.accept_event_id(),
            "local_author_pubkey":self.local_author, "state":self.state,
            "funds_authorized":false,"secret_exposure_authorized":false})
        .to_string()
    }

    pub fn refund_action(
        &self,
        review: &BrowserRefundReview,
        frozen_request_json: &str,
        frozen_at_utc: &str,
        now_utc: &str,
    ) -> Result<String, JsValue> {
        if !self.state.funding_released
            || !self.state.watch_installed
            || self.state.recovery_only
            || self.state.settled
        {
            return Err(invalid());
        }
        let record: serde_json::Value =
            serde_json::from_str(&review.finish(now_utc)?).map_err(|_| invalid())?;
        let context = serde_json::to_string(&self.context).map_err(|_| invalid())?;
        crate::refund::validate_browser_refund_record(
            &context,
            frozen_request_json,
            &self.local_author,
            frozen_at_utc,
            &record.to_string(),
        )?;
        let observation = &record["funding_observation"];
        let terms = self.agreement.validated();
        if observation["trade_id"] != terms.trade_id()
            || observation["agreement_id"] != terms.agreement_id()
            || observation["local_author_pubkey"] != self.local_author
            || observation["leg"]
                != if self.state.role == Role::Initiator {
                    "first"
                } else {
                    "second"
                }
        {
            return Err(invalid());
        }
        let txid = record["txid"].as_str().ok_or_else(invalid)?;
        Ok(json!({"action_id":format!("refund:{txid}"),"kind":"BROADCAST_REFUND","payload":{
            "type":"BROADCAST_REFUND","txid":txid,"raw_hex":record["signed_tx_hex"]},"acknowledged":false}).to_string())
    }
}

impl BrowserSwapState {
    fn restore_authorized(
        context_json: &str,
        local_author_pubkey: &str,
        checkpoint_json: &str,
        preserved: &serde_json::Value,
    ) -> Result<Self, JsValue> {
        let checkpoint: Saved = decode(checkpoint_json)?;
        if checkpoint.state.recovery_only {
            return Err(invalid());
        }
        let mut control = Self::recover(context_json, local_author_pubkey, checkpoint_json)?;
        let current = serde_json::to_value(&control.state).map_err(|_| invalid())?;
        if [
            "ready_sent",
            "peer_ready",
            "watch_installed",
            "funding_released",
            "secret_exposure_possible",
            "settled",
        ]
        .iter()
        .any(|k| preserved[k] == true && current[k] != true)
        {
            return Err(invalid());
        }
        control.state.recovery_only = false;
        Ok(control)
    }
}
