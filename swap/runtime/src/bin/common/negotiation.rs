use bitcoin::secp256k1::{Keypair, Secp256k1};
use purity_order_protocol::MarketLimits;
use purity_swap::ApprovedAssetLimits;
use purity_swap_runtime::{Journal, NegotiationError, NegotiationRelayRequest, WatchError};
use purity_wire::{VerifiedEvent, VerifyTime};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use zeroize::Zeroizing;

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Role {
    Maker,
    Taker,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct TakeGrant {
    proposal_path: PathBuf,
    lifetime_seconds: u64,
    #[serde(default)]
    generate_secret: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct AcceptGrant {
    take_id: String,
    settlement_template_path: PathBuf,
    reservation_deadline: u64,
    lifetime_seconds: u64,
    #[serde(default)]
    generate_secret: bool,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Config {
    order_path: PathBuf,
    role: Role,
    relay_urls: Vec<String>,
    mailbox_key_path: PathBuf,
    identity_key_path: Option<PathBuf>,
    max_events: usize,
    intent_id: Option<String>,
    take: Option<TakeGrant>,
    accepts: Option<Vec<AcceptGrant>>,
    #[serde(default)]
    publish_negotiation: bool,
    ready_lifetime_seconds: Option<u64>,
    #[serde(default)]
    send_ready: bool,
}
pub(super) struct Loaded<'a> {
    config: &'a Config,
    order: VerifiedEvent,
    mailbox: Zeroizing<[u8; 32]>,
    identity: Option<Zeroizing<[u8; 32]>>,
    proposal: Option<Value>,
    templates: Vec<Value>,
    storage: String,
}
fn hex32(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn ttl(v: u64) -> bool {
    (1..=3600).contains(&v)
}
fn data(path: &Path) -> Result<Value, &'static str> {
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|_| "order file unavailable")?
        .take(32769)
        .read_to_end(&mut bytes)
        .map_err(|_| "order file unavailable")?;
    if bytes.len() > 32768 {
        return Err("order file too large");
    }
    purity_wire::parse_strict(&bytes).map_err(|_| "invalid order data")
}
fn author(key: &[u8; 32]) -> Result<String, &'static str> {
    Ok(Keypair::from_seckey_slice(&Secp256k1::new(), key)
        .map_err(|_| "invalid order identity")?
        .x_only_public_key()
        .0
        .to_string())
}
pub(super) fn validate(configs: &[Config]) -> Result<(), &'static str> {
    let mut orders = BTreeSet::new();
    let mut selected = 0;
    if configs.len() > 4 {
        return Err("invalid order negotiation configuration");
    }
    for c in configs {
        let paths = [
            Some(&c.order_path),
            Some(&c.mailbox_key_path),
            c.identity_key_path.as_ref(),
        ];
        let mut ids = BTreeSet::new();
        selected += if c.role == Role::Taker {
            1
        } else {
            c.accepts.as_ref().map_or(0, Vec::len)
        };
        if !orders.insert(c.order_path.clone())
            || paths.into_iter().flatten().any(|p| !p.is_absolute())
            || c.relay_urls.is_empty()
            || c.relay_urls.len() > 4
            || c.relay_urls.iter().collect::<BTreeSet<_>>().len() != c.relay_urls.len()
            || c.relay_urls
                .iter()
                .any(|u| !purity_swap_runtime::valid_private_relay_url(u))
            || !(1..=64).contains(&c.max_events)
            || c.ready_lifetime_seconds.is_some_and(|v| !ttl(v))
            || ((c.take.is_some()
                || c.accepts.is_some()
                || c.publish_negotiation
                || c.ready_lifetime_seconds.is_some()
                || c.send_ready)
                && c.identity_key_path.is_none())
            || (c.role == Role::Maker && (c.intent_id.is_some() || c.take.is_some()))
            || (c.role == Role::Taker
                && (c.accepts.is_some() || c.intent_id.as_deref().is_none_or(|s| !hex32(s))))
            || c.take
                .as_ref()
                .is_some_and(|g| !g.proposal_path.is_absolute() || !ttl(g.lifetime_seconds))
            || c.accepts.as_ref().is_some_and(|grants| {
                grants.is_empty()
                    || grants.len() > 4
                    || grants.iter().any(|g| {
                        !hex32(&g.take_id)
                            || !ids.insert(g.take_id.clone())
                            || !g.settlement_template_path.is_absolute()
                            || !ttl(g.lifetime_seconds)
                            || g.reservation_deadline == 0
                    })
            })
        {
            return Err("invalid order negotiation configuration");
        }
    }
    if selected > 4 {
        return Err("too many selected order trades");
    }
    Ok(())
}
pub(super) fn load<'a>(
    configs: &'a [Config],
    assets: &ApprovedAssetLimits<'_>,
    forbidden: &[[u8; 32]],
    mailboxes: &[[u8; 32]],
    identities: &[[u8; 32]],
) -> Result<Vec<Loaded<'a>>, &'static str> {
    let mut loaded = Vec::new();
    let mut orders = BTreeSet::new();
    let market = MarketLimits::new(
        assets.base_asset_profile,
        8,
        assets.base_max_money,
        assets.quote_asset_profile,
        8,
        assets.quote_max_money,
    )
    .map_err(|_| "order market rejected")?;
    for c in configs {
        let value = data(&c.order_path)?;
        let order = purity_wire::verify(
            &purity_wire::canonical(&value).map_err(|_| "invalid order")?,
            VerifyTime {
                now: purity_wire::uint(&value["created_at"]).map_err(|_| "invalid order")?,
                future_tolerance: 0,
            },
        )
        .map_err(|_| "invalid order signature")?;
        purity_order_protocol::validate_order(&order, &market)
            .map_err(|_| "order market rejected")?;
        if !orders.insert(order.id().to_owned())
            || order.value()["payload"]["context"]["base_chain_profile"]
                != assets.base_chain_profile
            || order.value()["payload"]["context"]["quote_chain_profile"]
                != assets.quote_chain_profile
        {
            return Err("order profile binding rejected");
        }
        let mailbox = super::read_key(&c.mailbox_key_path)?;
        let identity = c
            .identity_key_path
            .as_ref()
            .map(super::read_key)
            .transpose()?;
        if forbidden.contains(&*mailbox)
            || identities.contains(&*mailbox)
            || identity.as_ref().is_some_and(|k| {
                forbidden.contains(&**k) || mailboxes.contains(&**k) || **k == *mailbox
            })
            || loaded.iter().any(|l: &Loaded<'_>| {
                l.identity.as_ref().is_some_and(|k| **k == *mailbox)
                    || identity.as_ref().is_some_and(|k| **k == *l.mailbox)
            })
        {
            return Err("order key roles must be independent");
        }
        let proposal = c
            .take
            .as_ref()
            .map(|g| data(&g.proposal_path))
            .transpose()?;
        let contact = if c.role == Role::Maker {
            Some(&order.value()["payload"]["contact"])
        } else {
            proposal.as_ref().map(|p| &p["contact"])
        };
        let mailbox_id =
            purity_wire::private_key_id(&mailbox).map_err(|_| "order mailbox binding rejected")?;
        if contact.is_some_and(|contact| contact["recipient_key_id"] != mailbox_id) {
            return Err("order mailbox binding rejected");
        }
        if let Some(key) = &identity {
            let own = author(key)?;
            if (c.role == Role::Maker && own != order.author())
                || (c.role == Role::Taker
                    && (own == order.author() || contact.is_some_and(|v| v["owner_pubkey"] != own)))
            {
                return Err("order identity binding rejected");
            }
        }
        let storage = if c.role == Role::Maker {
            purity_swap_runtime::order_negotiation_inbox_id(&order)
        } else {
            purity_swap_runtime::local_take_storage_id(
                &order,
                c.intent_id.as_deref().ok_or("missing take intent")?,
            )
        }
        .map_err(|_| "order namespace rejected")?;
        let templates: Vec<Value> = c
            .accepts
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .map(|g| data(&g.settlement_template_path))
            .collect::<Result<_, _>>()?;
        if c.take.as_ref().is_some_and(|grant| {
            grant.generate_secret
                && (order.value()["payload"]["initiator_party"] != "taker"
                    || proposal.as_ref().is_none_or(|value| {
                        !value.is_object() || value.get("secret_hash").is_some()
                    }))
        }) || c
            .accepts
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .zip(&templates)
            .any(|(grant, template)| {
                grant.generate_secret
                    && (order.value()["payload"]["initiator_party"] != "maker"
                        || !template.is_object()
                        || template.get("secret_hash").is_some())
            })
        {
            return Err("secret creator or precommitted hash rejected");
        }
        loaded.push(Loaded {
            config: c,
            order,
            mailbox,
            identity,
            proposal,
            templates,
            storage,
        });
    }
    Ok(loaded)
}
#[derive(Clone)]
enum Operation {
    Receive,
    SendTake,
    SendAccept(String),
    ReceiveControl(String),
    SendReady(String),
}
fn journal_state(j: &Journal, id: &str) -> Result<Option<Value>, &'static str> {
    j.load(id)
        .map(|v| v.map(|(_, s)| s))
        .map_err(|_| "order journal access failed")
}
fn active_source(j: &Journal, l: &Loaded<'_>) -> Result<bool, &'static str> {
    for id in [&l.storage, l.order.id()] {
        if journal_state(j, id)?.is_some_and(|s| s["recovery_only"] == true) {
            return Ok(false);
        }
    }
    Ok(true)
}
fn accepted_trades(j: &Journal, l: &Loaded<'_>) -> Result<Vec<String>, &'static str> {
    let mut ids = Vec::new();
    if l.config.role == Role::Maker {
        if let Some(s) = journal_state(j, l.order.id())? {
            for g in l.config.accepts.as_deref().unwrap_or(&[]) {
                if let Some(id) = s["accepted"][&g.take_id]["payload"]["trade_id"].as_str() {
                    ids.push(id.into());
                }
            }
        }
    } else if let Some(s) = journal_state(j, &l.storage)? {
        if let Some(id) = s["accept"]["payload"]["trade_id"].as_str() {
            ids.push(id.into());
        }
    }
    Ok(ids)
}
fn result<T: serde::Serialize>(value: Result<T, NegotiationError>) -> Result<Value, &'static str> {
    match value {
        Ok(v) => serde_json::to_value(v).map_err(|_| "order result unavailable"),
        Err(NegotiationError::Journal(_))
        | Err(NegotiationError::Maker(purity_swap_runtime::MakerError::Journal(_)))
        | Err(NegotiationError::Relay(purity_swap_runtime::RelayInboxError::Journal(_))) => {
            Err("order journal access failed")
        }
        Err(NegotiationError::Relay(purity_swap_runtime::RelayInboxError::Transport)) => {
            Ok(json!("unavailable"))
        }
        Err(_) => Ok(json!("rejected")),
    }
}
#[cfg(feature = "regtest-fault-injection")]
pub(super) fn validate_secret_fault(
    loaded: &[Loaded<'_>],
    fault: &super::native_secret_fault::Config,
) -> Result<(), &'static str> {
    let error = "secret fault creator rejected";
    if loaded.len() != 1 {
        return Err(error);
    }
    let l = &loaded[0];
    let creator = author(l.identity.as_deref().ok_or(error)?)?;
    let role = if l.config.role == Role::Maker {
        "maker"
    } else {
        "taker"
    };
    if l.order.id() != fault.order_id || l.order.value()["payload"]["initiator_party"] != role {
        return Err(error);
    }
    purity_swap_runtime::local_swap_secret_storage_id(&l.order, &creator, &fault.reference_id)
        .map_err(|_| error)?;
    Ok(())
}
#[cfg(feature = "regtest-fault-injection")]
fn secret_boundary(
    j: &Journal,
    faults: &super::native_secret_fault::Controller,
    l: &Loaded<'_>,
    operation: super::native_secret_fault::Operation,
    reference: &str,
    trade: Option<&str>,
) -> Result<(), &'static str> {
    use super::native_secret_fault::Operation;
    use zeroize::Zeroize;
    if !faults.enabled() {
        return Ok(());
    }
    let creator = author(l.identity.as_deref().ok_or("order identity unavailable")?)?;
    let storage = purity_swap_runtime::local_swap_secret_storage_id(&l.order, &creator, reference)
        .map_err(|_| "secret scope rejected")?;
    let will_commit = if operation == Operation::Prepare {
        purity_swap_runtime::local_swap_secret_handle(j, &storage)
            .map_err(|_| "secret scope unavailable")?
            .is_none()
    } else {
        let (_, mut state) = j
            .load(trade.ok_or("missing secret trade")?)
            .map_err(|_| "secret journal unavailable")?
            .ok_or("missing secret trade")?;
        let absent = state.get("initiator_secret").is_none();
        if let Some(Value::String(secret)) = state
            .get_mut("initiator_secret")
            .and_then(|r| r.get_mut("secret_hex"))
        {
            secret.zeroize();
        }
        absent
    };
    faults.before(
        operation,
        l.order.id(),
        reference,
        &storage,
        trade,
        will_commit,
    )
}
pub(super) fn cycle(
    j: &mut Journal,
    assets: &ApprovedAssetLimits<'_>,
    loaded: &[Loaded<'_>],
    backends: [&purity_chain_backends::ElectrumBackend; 2],
    #[cfg(feature = "regtest-fault-injection")]
    secret_faults: &super::native_secret_fault::Controller,
) -> Result<Vec<Value>, &'static str> {
    if loaded.is_empty() {
        return Ok(Vec::new());
    }
    // Snapshot precedes creation: newly signed events cannot be transmitted this cycle.
    let mut slots = Vec::new();
    let mut trades = Vec::new();
    for (i, l) in loaded.iter().enumerate() {
        let ids = accepted_trades(j, l)?;
        if active_source(j, l)? {
            let mut operations = Vec::new();
            if l.config.role == Role::Maker || journal_state(j, &l.storage)?.is_some() {
                operations.push(Operation::Receive);
            }
            if l.config.publish_negotiation {
                if l.config.role == Role::Taker && journal_state(j, &l.storage)?.is_some() {
                    operations.push(Operation::SendTake);
                }
                if l.config.role == Role::Maker {
                    if let Some(s) = journal_state(j, l.order.id())? {
                        for g in l.config.accepts.as_deref().unwrap_or(&[]) {
                            if s["accepted"].get(&g.take_id).is_some() {
                                operations.push(Operation::SendAccept(g.take_id.clone()));
                            }
                        }
                    }
                }
            }
            for id in &ids {
                if journal_state(j, id)?
                    .is_some_and(|s| s["ready_sent"] == true && s["recovery_only"] != true)
                {
                    operations.push(Operation::ReceiveControl(id.clone()));
                    if l.config.send_ready {
                        operations.push(Operation::SendReady(id.clone()));
                    }
                }
            }
            for op in operations {
                for relay in 0..l.config.relay_urls.len() {
                    slots.push((i, relay, op.clone()));
                }
            }
        }
        trades.push(ids);
    }
    #[cfg(feature = "regtest-fault-injection")]
    if secret_faults.enabled() {
        slots.clear();
    }
    let mut report = Vec::new();
    if !slots.is_empty() {
        let context = loaded[0].order.value()["network_context"]
            .as_str()
            .ok_or("order context rejected")?;
        let selected = purity_swap_runtime::claim_order_network_slot(j, context, slots.len())
            .map_err(|_| "order scheduler rejected")?;
        if let Some(index) = selected {
            let (i, relay, op) = &slots[index];
            let l = &loaded[*i];
            let url = &l.config.relay_urls[*relay];
            let request = NegotiationRelayRequest {
                url,
                mailbox_key: &l.mailbox,
                max_events: l.config.max_events,
            };
            let (kind, status) = match op {
                Operation::Receive => (
                    "receive",
                    if l.config.role == Role::Maker {
                        result(purity_swap_runtime::poll_private_take_relay(
                            j, assets, &l.order, request,
                        ))?
                    } else {
                        result(purity_swap_runtime::poll_private_accept_relay(
                            j, assets, &l.storage, request,
                        ))?
                    },
                ),
                Operation::SendTake => (
                    "send_take",
                    result(purity_swap_runtime::dispatch_private_take(
                        j,
                        assets,
                        &l.storage,
                        std::slice::from_ref(url),
                        l.identity.as_deref().ok_or("order identity unavailable")?,
                    ))?,
                ),
                Operation::SendAccept(take) => (
                    "send_accept",
                    result(purity_swap_runtime::dispatch_private_accept(
                        j,
                        assets,
                        &l.order,
                        take,
                        std::slice::from_ref(url),
                        l.identity.as_deref().ok_or("order identity unavailable")?,
                    ))?,
                ),
                Operation::ReceiveControl(id) => {
                    let status = match purity_swap_runtime::poll_private_relay_inbox(
                        j,
                        assets,
                        id,
                        url,
                        &l.mailbox,
                        l.config.max_events,
                    ) {
                        Ok(v) => json!(v),
                        Err(purity_swap_runtime::RelayInboxError::Journal(_)) => {
                            return Err("order control journal failed")
                        }
                        Err(_) => json!("unavailable_or_rejected"),
                    };
                    ("receive_control", status)
                }
                Operation::SendReady(id) => {
                    let status = match purity_swap_runtime::dispatch_private_relay_control(
                        j,
                        assets,
                        id,
                        purity_swap_runtime::PrivateControlKind::Ready,
                        std::slice::from_ref(url),
                        l.identity.as_deref().ok_or("order identity unavailable")?,
                    ) {
                        Ok(v) => json!(v),
                        Err(purity_swap_runtime::PrivateRelayDispatchError::Journal(_)) => {
                            return Err("order control journal failed")
                        }
                        Err(_) => json!("rejected"),
                    };
                    ("send_ready", status)
                }
            };
            report.push(json!({"order_id":l.order.id(),"operation":kind,"relay_index":relay,"status":status}));
        } else {
            report.push(json!({"operation":"network","status":"isolated"}));
            return Ok(report);
        }
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "local clock unavailable")?
        .as_secs();
    for (i, l) in loaded.iter().enumerate() {
        if !active_source(j, l)? {
            report.push(json!({"order_id":l.order.id(),"operation":"prepare","status":"isolated"}));
            continue;
        }
        if let Some(g) = &l.config.take {
            let mut proposal = l.proposal.as_ref().ok_or("missing take proposal")?.clone();
            if g.generate_secret {
                #[cfg(feature = "regtest-fault-injection")]
                secret_boundary(
                    j,
                    secret_faults,
                    l,
                    super::native_secret_fault::Operation::Prepare,
                    l.config.intent_id.as_deref().ok_or("missing intent")?,
                    None,
                )?;
                let outcome = purity_swap_runtime::prepare_local_swap_secret(
                    j,
                    assets,
                    purity_swap_runtime::LocalSecretRequest {
                        order: &l.order,
                        reference_id: l.config.intent_id.as_deref().ok_or("missing intent")?,
                    },
                    l.identity.as_deref().ok_or("order identity unavailable")?,
                    now,
                );
                #[cfg(feature = "regtest-fault-injection")]
                secret_faults.disarm();
                let handle = match outcome {
                    Ok(handle) => {
                        report.push(json!({"order_id":l.order.id(),"operation":"prepare_secret","status":handle}));
                        handle
                    }
                    Err(error) => {
                        let status = result::<Value>(Err(error))?;
                        report.push(json!({"order_id":l.order.id(),"operation":"prepare_secret","status":status}));
                        continue;
                    }
                };
                proposal["secret_hash"] = handle.secret_hash.into();
            }
            let prepared = purity_swap_runtime::prepare_local_take(
                j,
                assets,
                purity_swap_runtime::LocalTakeRequest {
                    order: &l.order,
                    intent_id: l.config.intent_id.as_deref().ok_or("missing intent")?,
                    proposal: &proposal,
                    lifetime_seconds: g.lifetime_seconds,
                },
                l.identity.as_deref().ok_or("order identity unavailable")?,
                now,
            );
            let status = match prepared {
                Ok(t) => json!({"storage_id":t.storage_id,"take_id":t.event.id()}),
                Err(e) => result::<Value>(Err(e))?,
            };
            report
                .push(json!({"order_id":l.order.id(),"operation":"prepare_take","status":status}));
        }
        for (g, template) in l
            .config
            .accepts
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .zip(&l.templates)
        {
            let inbox = journal_state(j, &l.storage)?;
            if inbox
                .as_ref()
                .is_none_or(|s| s["takes"].get(&g.take_id).is_none())
            {
                report.push(json!({"order_id":l.order.id(),"operation":"prepare_accept","take_id":g.take_id,"status":"awaiting_take"}));
                continue;
            }
            let mut template = template.clone();
            if g.generate_secret {
                #[cfg(feature = "regtest-fault-injection")]
                secret_boundary(
                    j,
                    secret_faults,
                    l,
                    super::native_secret_fault::Operation::Prepare,
                    &g.take_id,
                    None,
                )?;
                let outcome = purity_swap_runtime::prepare_local_swap_secret(
                    j,
                    assets,
                    purity_swap_runtime::LocalSecretRequest {
                        order: &l.order,
                        reference_id: &g.take_id,
                    },
                    l.identity.as_deref().ok_or("order identity unavailable")?,
                    now,
                );
                #[cfg(feature = "regtest-fault-injection")]
                secret_faults.disarm();
                let handle = match outcome {
                    Ok(handle) => {
                        report.push(json!({"order_id":l.order.id(),"operation":"prepare_secret","status":handle}));
                        handle
                    }
                    Err(error) => {
                        let status = result::<Value>(Err(error))?;
                        report.push(json!({"order_id":l.order.id(),"operation":"prepare_secret","status":status}));
                        continue;
                    }
                };
                template["secret_hash"] = handle.secret_hash.into();
            } else if l.order.value()["payload"]["initiator_party"] == "taker"
                && template.get("secret_hash").is_none()
            {
                template["secret_hash"] = inbox.as_ref().ok_or("missing take inbox")?["takes"]
                    [&g.take_id]["payload"]["secret_hash"]
                    .clone();
            }
            let accepted = purity_swap_runtime::prepare_local_accept(
                j,
                assets,
                purity_swap_runtime::LocalAcceptRequest {
                    order: &l.order,
                    take_id: &g.take_id,
                    settlement_template: &template,
                    reservation_deadline: g.reservation_deadline,
                    lifetime_seconds: g.lifetime_seconds,
                },
                l.identity.as_deref().ok_or("order identity unavailable")?,
                now,
            );
            let status = match accepted {
                Ok(a) => {
                    if g.generate_secret {
                        let trade = a.value()["payload"]["trade_id"]
                            .as_str()
                            .ok_or("missing trade")?;
                        let agreement = purity_swap_runtime::recover_signed_agreement_transcript(
                            j, trade, assets,
                        )
                        .map_err(|_| "secret agreement rejected")?;
                        let storage = purity_swap_runtime::local_swap_secret_storage_id(
                            &l.order,
                            l.order.author(),
                            &g.take_id,
                        )
                        .map_err(|_| "secret scope rejected")?;
                        #[cfg(feature = "regtest-fault-injection")]
                        secret_boundary(
                            j,
                            secret_faults,
                            l,
                            super::native_secret_fault::Operation::Bind,
                            &g.take_id,
                            Some(trade),
                        )?;
                        let outcome =
                            purity_swap_runtime::bind_local_swap_secret(j, &agreement, &storage);
                        #[cfg(feature = "regtest-fault-injection")]
                        secret_faults.disarm();
                        match outcome {
                            Ok(_) => {}
                            Err(purity_swap_runtime::Error::Storage) => {
                                return Err("secret journal unavailable")
                            }
                            Err(_) => {
                                report.push(json!({"order_id":l.order.id(),"operation":"bind_secret","trade_id":trade,"status":"rejected"}));
                                continue;
                            }
                        }
                    }
                    json!({"accept_id":a.id(),"trade_id":a.value()["payload"]["trade_id"]})
                }
                Err(e) => result::<Value>(Err(e))?,
            };
            report.push(json!({"order_id":l.order.id(),"operation":"prepare_accept","take_id":g.take_id,"status":status}));
        }
        if l.config.role == Role::Taker && !trades[i].is_empty() {
            result(purity_swap_runtime::resume_local_accept(
                j, assets, &l.storage,
            ))?;
        }
        for id in &trades[i] {
            if l.config.role == Role::Taker
                && l.order.value()["payload"]["initiator_party"] == "taker"
            {
                let agreement =
                    purity_swap_runtime::recover_signed_agreement_transcript(j, id, assets)
                        .map_err(|_| "secret agreement rejected")?;
                let creator = agreement.validated().terms()["taker_pubkey"]
                    .as_str()
                    .ok_or("secret creator missing")?;
                let storage = purity_swap_runtime::local_swap_secret_storage_id(
                    &l.order,
                    creator,
                    l.config.intent_id.as_deref().ok_or("missing intent")?,
                )
                .map_err(|_| "secret scope rejected")?;
                if purity_swap_runtime::local_swap_secret_handle(j, &storage)
                    .map_err(|_| "secret scope unavailable")?
                    .is_some()
                {
                    #[cfg(feature = "regtest-fault-injection")]
                    secret_boundary(
                        j,
                        secret_faults,
                        l,
                        super::native_secret_fault::Operation::Bind,
                        l.config.intent_id.as_deref().ok_or("missing intent")?,
                        Some(id),
                    )?;
                    let outcome =
                        purity_swap_runtime::bind_local_swap_secret(j, &agreement, &storage);
                    #[cfg(feature = "regtest-fault-injection")]
                    secret_faults.disarm();
                    match outcome {
                        Ok(_) => {}
                        Err(purity_swap_runtime::Error::Storage) => {
                            return Err("secret journal unavailable")
                        }
                        Err(_) => {
                            report.push(json!({"order_id":l.order.id(),"operation":"bind_secret","trade_id":id,"status":"rejected"}));
                            continue;
                        }
                    }
                }
            }
            let Some(ttl) = l.config.ready_lifetime_seconds else {
                continue;
            };
            let Some(state) = journal_state(j, id)? else {
                continue;
            };
            let status = if state["recovery_only"] == true {
                "isolated"
            } else if state["ready_sent"] == true {
                "already_prepared"
            } else {
                let key = l.identity.as_deref().ok_or("order identity unavailable")?;
                let ready = purity_swap_runtime::prepare_local_ready_with_electrum(
                    j, assets, id, key, backends, ttl,
                );
                match ready {
                    Ok(_) => "prepared",
                    Err(WatchError::Journal(_)) => return Err("order READY journal failed"),
                    Err(WatchError::Backend) => "backend_unavailable",
                    Err(_) => "rejected",
                }
            };
            report.push(json!({"order_id":l.order.id(),"operation":"prepare_ready","trade_id":id,"status":status}));
        }
    }
    Ok(report)
}
