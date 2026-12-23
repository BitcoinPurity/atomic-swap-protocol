use crate::{Error, Journal, NegotiationError};
use bitcoin::{
    hashes::{sha256, Hash},
    secp256k1::XOnlyPublicKey,
};
use purity_swap::{ApprovedAssetLimits, SignedAgreement};
use purity_wire::VerifiedEvent;
use serde_json::{json, Value};
use std::str::FromStr;
use zeroize::{Zeroize, Zeroizing};

fn hex32(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[derive(Clone, Copy)]
pub struct LocalSecretRequest<'a> {
    pub order: &'a VerifiedEvent,
    /// Local TAKE intent for a Taker, exact selected TAKE ID for a Maker.
    pub reference_id: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct LocalSecretHandle {
    pub storage_id: String,
    pub secret_hash: String,
}

pub fn local_swap_secret_storage_id(
    order: &VerifiedEvent,
    creator_pubkey: &str,
    reference_id: &str,
) -> Result<String, Error> {
    if order.kind() != "ORDER"
        || !hex32(creator_pubkey)
        || !hex32(reference_id)
        || XOnlyPublicKey::from_str(creator_pubkey).is_err()
        || !matches!(
            order.value()["payload"]["initiator_party"].as_str(),
            Some("maker" | "taker")
        )
        || (order.value()["payload"]["initiator_party"] == "maker")
            != (creator_pubkey == order.author())
    {
        return Err(Error::Conflict);
    }
    purity_wire::digest(
        "Purity/LocalSwapSecret/v1",
        &json!({
            "order_id":order.id(),"network_context":order.value()["network_context"],
            "creator_party":order.value()["payload"]["initiator_party"],
            "creator_pubkey":creator_pubkey,"reference_id":reference_id,
        }),
    )
    .map_err(|_| Error::Conflict)
}

/// Generates before signing any hash commitment. Returns only a public handle.
pub fn prepare_local_swap_secret(
    journal: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    request: LocalSecretRequest<'_>,
    identity_key: &[u8; 32],
    now_utc: u64,
) -> Result<LocalSecretHandle, NegotiationError> {
    journal.current_writer()?;
    crate::negotiation::check_order(request.order, assets)?;
    let author = crate::negotiation::identity(identity_key)?;
    let id = local_swap_secret_storage_id(request.order, &author, request.reference_id)?;
    if let Some((_, mut state)) = journal.load(&id)? {
        validate_vault(&id, &state)?;
        if state["recovery_only"] == true {
            return Err(NegotiationError::Binding);
        }
        let handle = LocalSecretHandle {
            storage_id: id,
            secret_hash: state["local_swap_secret"]["secret_hash"]
                .as_str()
                .ok_or(Error::Conflict)?
                .into(),
        };
        wipe(&mut state["local_swap_secret"]);
        return Ok(handle);
    }
    crate::negotiation::current(request.order, now_utc)?;
    let mut secret = Zeroizing::new([0u8; 32]);
    getrandom::getrandom(&mut *secret).map_err(|_| Error::Storage)?;
    let hash = sha256::Hash::hash(&*secret).to_string();
    let record = json!({"version":"1","storage_id":id,"order_id":request.order.id(),
        "network_context":request.order.value()["network_context"],
        "creator_party":request.order.value()["payload"]["initiator_party"],
        "creator_pubkey":author,"reference_id":request.reference_id,
        "secret_hash":hash,"secret_hex":hex::encode(secret.as_slice())});
    let mut state = json!({"kind":"local_swap_secret_v1","order":request.order.value(),"local_swap_secret":record});
    let committed = journal.commit_local_secret(&id, 0, &state);
    wipe(&mut state["local_swap_secret"]);
    committed?;
    Ok(LocalSecretHandle {
        storage_id: id,
        secret_hash: hash,
    })
}

pub fn local_swap_secret_handle(
    journal: &Journal,
    storage_id: &str,
) -> Result<Option<LocalSecretHandle>, Error> {
    journal.current_writer()?;
    let Some((_, mut state)) = journal.load(storage_id)? else {
        return Ok(None);
    };
    let result = (|| {
        validate_vault(storage_id, &state)?;
        if state["recovery_only"] == true {
            return Err(Error::Conflict);
        }
        Ok(Some(LocalSecretHandle {
            storage_id: storage_id.into(),
            secret_hash: state["local_swap_secret"]["secret_hash"]
                .as_str()
                .ok_or(Error::Conflict)?
                .into(),
        }))
    })();
    wipe(&mut state["local_swap_secret"]);
    result
}

fn read_secret(record: &Value) -> Result<Zeroizing<[u8; 32]>, Error> {
    let encoded = record["secret_hex"].as_str().ok_or(Error::Conflict)?;
    if !hex32(encoded) {
        return Err(Error::Conflict);
    }
    let mut result = Zeroizing::new([0; 32]);
    hex::decode_to_slice(encoded, &mut *result).map_err(|_| Error::Conflict)?;
    if sha256::Hash::hash(&*result).to_string() != record["secret_hash"] {
        return Err(Error::Conflict);
    }
    Ok(result)
}

fn wipe(record: &mut Value) {
    if let Value::String(value) = &mut record["secret_hex"] {
        value.zeroize();
    }
}

fn validate_record(order: &VerifiedEvent, record: &Value) -> Result<(), Error> {
    let author = record["creator_pubkey"].as_str().ok_or(Error::Conflict)?;
    let reference = record["reference_id"].as_str().ok_or(Error::Conflict)?;
    let id = local_swap_secret_storage_id(order, author, reference)?;
    if record.as_object().map(|v| v.len()) != Some(9)
        || record["version"] != "1"
        || record["storage_id"] != id
        || record["order_id"] != order.id()
        || record["network_context"] != order.value()["network_context"]
        || record["creator_party"] != order.value()["payload"]["initiator_party"]
    {
        return Err(Error::Conflict);
    }
    read_secret(record)?;
    Ok(())
}

fn validate_vault(id: &str, state: &Value) -> Result<(), Error> {
    if state["kind"] != "local_swap_secret_v1"
        || state.as_object().is_none_or(|fields| {
            fields.keys().any(|key| {
                !matches!(
                    key.as_str(),
                    "kind"
                        | "order"
                        | "local_swap_secret"
                        | "recovery_only"
                        | "restored_revision"
                        | "recovery_pending_actions"
                )
            })
        })
    {
        return Err(Error::Conflict);
    }
    let order = crate::negotiation::historical(&state["order"]).map_err(|_| Error::Conflict)?;
    validate_record(&order, &state["local_swap_secret"])?;
    if state["local_swap_secret"]["storage_id"] != id {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(crate) fn validate_bound(id: &str, state: &Value) -> Result<(), Error> {
    let Some(record) = state.get("initiator_secret") else {
        return Ok(());
    };
    let events = crate::validate_transcript_against_state(id, state)?.ok_or(Error::Conflict)?;
    validate_record(&events[0], record)?;
    let terms = &events[2].value()["payload"]["settlement"];
    let author = if terms["initiator_party"] == "maker" {
        events[0].author()
    } else {
        events[1].author()
    };
    if record["secret_hash"] != terms["secret_hash"]
        || record["creator_pubkey"] != author
        || record["creator_party"] != terms["initiator_party"]
        || (terms["initiator_party"] == "maker" && record["reference_id"] != events[1].id())
        || state
            .get("ready_event")
            .is_some_and(|ready| ready["payload"]["sender_role"] != "Initiator")
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

pub(crate) fn validate_state(id: &str, state: &Value) -> Result<(), Error> {
    if state["kind"] == "local_swap_secret_v1" {
        validate_vault(id, state)?;
    }
    validate_bound(id, state)
}

pub(crate) fn validate_transition(
    id: &str,
    previous: Option<&Value>,
    state: &Value,
    actions: &[crate::Action],
    restoring: bool,
    authorized: bool,
) -> Result<(), Error> {
    if state["kind"] == "local_swap_secret_v1" {
        validate_vault(id, state)?;
        if !actions.is_empty() || (previous.is_none() && !restoring && !authorized) {
            return Err(Error::Conflict);
        }
    }
    validate_bound(id, state)?;
    if let Some(old) = previous {
        if old["kind"] == "local_swap_secret_v1"
            && ["kind", "order", "local_swap_secret"]
                .iter()
                .any(|field| old.get(*field) != state.get(*field))
        {
            return Err(Error::Conflict);
        }
        if let Some(record) = old.get("initiator_secret") {
            if state.get("initiator_secret") != Some(record) {
                return Err(Error::Conflict);
            }
        } else if state.get("initiator_secret").is_some()
            && (!authorized || old["recovery_only"] == true || !actions.is_empty())
        {
            return Err(Error::Conflict);
        }
        if old["kind"] != "local_swap_secret_v1" && state["kind"] == "local_swap_secret_v1" {
            return Err(Error::Conflict);
        }
    } else if state.get("initiator_secret").is_some() && !restoring {
        return Err(Error::Conflict);
    }
    Ok(())
}

/// Copies the matching locally committed secret into the trade's encrypted
/// state, so its existing recovery package includes it. No funds authorization.
pub fn bind_local_swap_secret(
    journal: &mut Journal,
    agreement: &SignedAgreement,
    storage_id: &str,
) -> Result<LocalSecretHandle, Error> {
    journal.current_writer()?;
    crate::funding::ensure_signed_transcript(journal, agreement).map_err(|_| Error::Conflict)?;
    let terms = agreement.validated();
    let (_, mut vault) = journal.load(storage_id)?.ok_or(Error::Conflict)?;
    let result = (|| {
        validate_vault(storage_id, &vault)?;
        if vault["recovery_only"] == true {
            return Err(Error::Conflict);
        }
        let (revision, mut state) = journal.load(terms.trade_id())?.ok_or(Error::Conflict)?;
        if state["recovery_only"] == true {
            return Err(Error::Conflict);
        }
        let record = &vault["local_swap_secret"];
        let handle = LocalSecretHandle {
            storage_id: storage_id.into(),
            secret_hash: record["secret_hash"]
                .as_str()
                .ok_or(Error::Conflict)?
                .into(),
        };
        if let Some(old) = state.get("initiator_secret") {
            if old != record {
                return Err(Error::Conflict);
            }
            validate_bound(terms.trade_id(), &state)?;
            return Ok(handle);
        }
        if state.get("frozen_funding").is_some()
            || state["secret_exposure_possible"] == true
            || state["funding_cancel_requested"] == true
            || state.get("local_abort_event").is_some()
            || state.get("peer_abort_event").is_some()
            || ["first", "second"].iter().any(|leg| {
                state["watch_reorg_pending"][leg] == true
                    || state["settlement_observation_fault"][leg] == true
            })
        {
            return Err(Error::Conflict);
        }
        let events = crate::validate_transcript_against_state(terms.trade_id(), &state)?
            .ok_or(Error::Conflict)?;
        let source_id = if record["creator_party"] == "maker" {
            events[0].id().to_owned()
        } else {
            crate::local_take_storage_id(
                &events[0],
                record["reference_id"].as_str().ok_or(Error::Conflict)?,
            )
            .map_err(|_| Error::Conflict)?
        };
        let (_, source) = journal.load(&source_id)?.ok_or(Error::Conflict)?;
        let accepted = if record["creator_party"] == "maker" {
            &source["accepted"][events[1].id()]
        } else {
            &source["accept"]
        };
        if source["recovery_only"] == true
            || accepted != events[2].value()
            || (record["creator_party"] == "taker" && source["take_id"] != events[1].id())
        {
            return Err(Error::Conflict);
        }
        state["initiator_secret"] = record.clone();
        let committed = journal.commit_local_secret(terms.trade_id(), revision, &state);
        wipe(&mut state["initiator_secret"]);
        committed?;
        Ok(handle)
    })();
    wipe(&mut vault["local_swap_secret"]);
    result
}

/// Private runtime input only; restore quarantine does not grant new funds actions.
pub fn load_initiator_secret(
    journal: &Journal,
    agreement: &SignedAgreement,
) -> Result<Zeroizing<[u8; 32]>, Error> {
    journal.current_writer()?;
    crate::funding::ensure_signed_transcript(journal, agreement).map_err(|error| match error {
        crate::StageFundingError::Journal(error) => error,
        _ => Error::Conflict,
    })?;
    let trade = agreement.validated().trade_id();
    let (_, mut state) = journal.load(trade)?.ok_or(Error::Conflict)?;
    let result = (|| {
        if state["recovery_only"] == true {
            return Err(Error::Conflict);
        }
        validate_bound(trade, &state)?;
        read_secret(&state["initiator_secret"])
    })();
    wipe(&mut state["initiator_secret"]);
    result
}

#[cfg(test)]
#[test]
fn bound_secret_loader_preserves_storage_errors_in_transcript_reads() {
    let events: Value =
        serde_json::from_str(include_str!("../../../test-vectors/events.json")).unwrap();
    let context = &events[0]["event"]["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().unwrap(),
        quote_asset_profile: context["quote_asset_profile"].as_str().unwrap(),
        base_chain_profile: context["base_chain_profile"].as_str().unwrap(),
        quote_chain_profile: context["quote_chain_profile"].as_str().unwrap(),
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let now = purity_wire::uint(&events[0]["event"]["created_at"]).unwrap() + 1;
    let signed: Vec<_> = events
        .as_array()
        .unwrap()
        .iter()
        .take(3)
        .map(|entry| {
            purity_wire::verify(
                &serde_json::to_vec(&entry["event"]).unwrap(),
                purity_wire::VerifyTime {
                    now,
                    future_tolerance: 0,
                },
            )
            .unwrap()
        })
        .collect();
    let agreement =
        purity_swap::validate_signed_agreement(&signed[0], &signed[1], &signed[2], &assets)
            .unwrap();
    let journal = Journal::memory().unwrap();
    journal
        .connection
        .execute(
            "INSERT INTO trades(id,revision,state) VALUES(?1,1,'invalid')",
            rusqlite::params![crate::journal_trade_row(
                &journal.key,
                agreement.validated().trade_id()
            )
            .unwrap()],
        )
        .unwrap();
    assert!(matches!(
        load_initiator_secret(&journal, &agreement),
        Err(Error::Storage)
    ));
}
