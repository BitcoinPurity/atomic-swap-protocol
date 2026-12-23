use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use thiserror::Error;
#[derive(Debug, Error, PartialEq, Eq)]
pub enum Error {
    #[error("invalid integer price or fill granularity")]
    Price,
    #[error("inventory closed or insufficient")]
    Inventory,
    #[error("conflicting or unknown reservation")]
    Conflict,
}
type Result<T> = std::result::Result<T, Error>;
#[derive(Clone, Debug)]
pub struct MarketLimits {
    base_profile: String,
    base_decimals: u32,
    base_max_money: u64,
    quote_profile: String,
    quote_max_money: u64,
}
impl MarketLimits {
    pub fn new(
        base_profile: &str,
        base_decimals: u32,
        base_max_money: u64,
        quote_profile: &str,
        quote_decimals: u32,
        quote_max_money: u64,
    ) -> Result<Self> {
        let valid_id = |id: &str| {
            id.len() == 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        };
        if !valid_id(base_profile)
            || !valid_id(quote_profile)
            || base_profile == quote_profile
            || base_decimals > 18
            || quote_decimals > 18
            || base_max_money == 0
            || quote_max_money == 0
        {
            return Err(Error::Price);
        }
        Ok(Self {
            base_profile: base_profile.into(),
            base_decimals,
            base_max_money,
            quote_profile: quote_profile.into(),
            quote_max_money,
        })
    }
    pub fn base_decimals(&self) -> u32 {
        self.base_decimals
    }
}
#[derive(Clone, Copy, Debug)]
pub struct Price {
    n: u64,
    d: u64,
    scale: u64,
}
fn gcd(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        let c = a % b;
        a = b;
        b = c
    }
    a
}
impl Price {
    pub fn new(n: u64, d: u64, decimals: u32) -> Result<Self> {
        if n == 0 || d == 0 || decimals > 18 || gcd(n.into(), d.into()) != 1 {
            return Err(Error::Price);
        }
        Ok(Self {
            n,
            d,
            scale: 10u64.pow(decimals),
        })
    }
    pub fn step(&self) -> u128 {
        let den = u128::from(self.scale) * u128::from(self.d);
        den / gcd(u128::from(self.n), den)
    }
    pub fn quote(&self, base: u64) -> Result<u64> {
        let n = u128::from(base) * u128::from(self.n);
        let d = u128::from(self.scale) * u128::from(self.d);
        if base == 0 || n % d != 0 {
            return Err(Error::Price);
        }
        u64::try_from(n / d).map_err(|_| Error::Price)
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Resolution {
    Settled,
    RefundConfirmed,
    CancelConfirmed,
    UnreleasedAborted,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reservation {
    take: String,
    amount: u64,
    resolution: Option<Resolution>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Inventory {
    remaining: u64,
    reserved: u64,
    min_fill: u64,
    step: u64,
    closed: bool,
    trades: BTreeMap<String, Reservation>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InventorySnapshot {
    remaining: u64,
    reserved: u64,
    min_fill: u64,
    step: u64,
    closed: bool,
    trades: BTreeMap<String, Reservation>,
}
impl Inventory {
    pub fn new(amount: u64, min_fill: u64, step: u64) -> Result<Self> {
        if step == 0
            || amount == 0
            || min_fill == 0
            || min_fill > amount
            || !amount.is_multiple_of(step)
            || !min_fill.is_multiple_of(step)
        {
            return Err(Error::Price);
        }
        Ok(Self {
            remaining: amount,
            reserved: 0,
            min_fill,
            step,
            closed: false,
            trades: BTreeMap::new(),
        })
    }
    pub fn restore(
        snapshot: &serde_json::Value,
        initial_amount: u64,
        min_fill: u64,
        step: u64,
    ) -> Result<Self> {
        Self::new(initial_amount, min_fill, step)?;
        let raw: InventorySnapshot =
            serde_json::from_value(snapshot.clone()).map_err(|_| Error::Inventory)?;
        let restored = Self {
            remaining: raw.remaining,
            reserved: raw.reserved,
            min_fill: raw.min_fill,
            step: raw.step,
            closed: raw.closed,
            trades: raw.trades,
        };
        if restored.min_fill != min_fill
            || restored.step != step
            || restored.remaining > initial_amount
            || !restored.remaining.is_multiple_of(step)
            || restored.reserved > restored.remaining
        {
            return Err(Error::Inventory);
        }
        let mut seen_takes = BTreeSet::new();
        let mut unresolved = 0u64;
        let mut settled = 0u64;
        for (trade, reservation) in &restored.trades {
            if trade.is_empty()
                || reservation.take.is_empty()
                || !seen_takes.insert(&reservation.take)
                || reservation.amount == 0
                || !reservation.amount.is_multiple_of(step)
            {
                return Err(Error::Inventory);
            }
            if reservation.resolution == Some(Resolution::Settled) {
                settled = settled
                    .checked_add(reservation.amount)
                    .ok_or(Error::Inventory)?;
            } else if reservation.resolution.is_none() {
                unresolved = unresolved
                    .checked_add(reservation.amount)
                    .ok_or(Error::Inventory)?;
            }
        }
        if unresolved != restored.reserved
            || restored.remaining.checked_add(settled) != Some(initial_amount)
        {
            return Err(Error::Inventory);
        }
        Ok(restored)
    }
    pub fn remaining(&self) -> u64 {
        self.remaining
    }
    pub fn available(&self) -> u64 {
        self.remaining - self.reserved
    }
    pub fn close(&mut self) {
        self.closed = true;
    }
    pub fn reserve(&mut self, take: &str, trade: &str, amount: u64) -> Result<u64> {
        if let Some(r) = self.trades.get(trade) {
            return if r.take == take && r.amount == amount {
                Ok(amount)
            } else {
                Err(Error::Conflict)
            };
        }
        if take.is_empty() || trade.is_empty() || self.trades.values().any(|r| r.take == take) {
            return Err(Error::Conflict);
        }
        if self.closed
            || amount == 0
            || amount > self.available()
            || !amount.is_multiple_of(self.step)
            || (amount < self.min_fill && !(self.reserved == 0 && amount == self.remaining))
        {
            return Err(Error::Inventory);
        }
        self.reserved = self.reserved.checked_add(amount).ok_or(Error::Inventory)?;
        self.trades.insert(
            trade.into(),
            Reservation {
                take: take.into(),
                amount,
                resolution: None,
            },
        );
        Ok(amount)
    }
    pub fn resolve(&mut self, trade: &str, proof: Resolution) -> Result<()> {
        let r = self.trades.get_mut(trade).ok_or(Error::Conflict)?;
        if let Some(old) = r.resolution {
            return if old == proof {
                Ok(())
            } else {
                Err(Error::Conflict)
            };
        }
        self.reserved -= r.amount;
        if proof == Resolution::Settled {
            self.remaining -= r.amount;
        }
        r.resolution = Some(proof);
        Ok(())
    }
}

pub fn validate_order(order: &purity_wire::VerifiedEvent, limits: &MarketLimits) -> Result<()> {
    if order.kind() != "ORDER" {
        return Err(Error::Conflict);
    }
    let payload = &order.value()["payload"];
    purity_wire::validate_market_assets(&payload["context"]).map_err(|_| Error::Conflict)?;
    if payload["context"]["base_asset_profile"] != limits.base_profile
        || payload["context"]["quote_asset_profile"] != limits.quote_profile
    {
        return Err(Error::Conflict);
    }
    let u = |value: &serde_json::Value| purity_wire::uint(value).map_err(|_| Error::Price);
    let price = Price::new(
        u(&payload["price"]["N"])?,
        u(&payload["price"]["D"])?,
        limits.base_decimals,
    )?;
    let amount = u(&payload["amount"])?;
    let min_fill = u(&payload["min_fill"])?;
    let step = u64::try_from(price.step()).map_err(|_| Error::Price)?;
    Inventory::new(amount, min_fill, step)?;
    if amount > limits.base_max_money || price.quote(amount)? > limits.quote_max_money {
        return Err(Error::Price);
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub enum ViewChange {
    Applied,
    Duplicate,
    MissingPredecessor,
    Equivocation,
}
pub struct OrderView {
    order: purity_wire::VerifiedEvent,
    revision: u64,
    previous: String,
    remaining: u64,
    reserved: u64,
    terminal: bool,
    suppressed: bool,
    seen: BTreeMap<u64, String>,
}
impl OrderView {
    pub fn new(order: purity_wire::VerifiedEvent, limits: &MarketLimits) -> Result<Self> {
        validate_order(&order, limits)?;
        let remaining =
            purity_wire::uint(&order.value()["payload"]["amount"]).map_err(|_| Error::Price)?;
        if remaining == 0 {
            return Err(Error::Price);
        }
        Ok(Self {
            previous: order.id().into(),
            order,
            revision: 0,
            remaining,
            reserved: 0,
            terminal: false,
            suppressed: false,
            seen: BTreeMap::new(),
        })
    }
    pub fn can_take(&self, now: u64) -> bool {
        !self.terminal
            && !self.suppressed
            && self
                .seen
                .last_key_value()
                .is_none_or(|(revision, _)| *revision <= self.revision)
            && self.remaining > self.reserved
            && now < purity_wire::uint(&self.order.value()["expires_at"]).unwrap_or(0)
    }
    pub fn apply(&mut self, e: &purity_wire::VerifiedEvent) -> Result<ViewChange> {
        let p = &e.value()["payload"];
        if !matches!(e.kind(), "CANCEL" | "ORDER_UPDATE")
            || e.author() != self.order.author()
            || e.value()["network_context"] != self.order.value()["network_context"]
            || p["order_id"] != self.order.id()
        {
            return Err(Error::Conflict);
        }
        let revision = purity_wire::uint(&p["revision"]).map_err(|_| Error::Conflict)?;
        if revision == 0 {
            return Err(Error::Conflict);
        }
        let update_amounts = if e.kind() == "ORDER_UPDATE" {
            let remaining =
                purity_wire::uint(&p["remaining_amount"]).map_err(|_| Error::Inventory)?;
            let reserved =
                purity_wire::uint(&p["reserved_amount"]).map_err(|_| Error::Inventory)?;
            let initial = purity_wire::uint(&self.order.value()["payload"]["amount"])
                .map_err(|_| Error::Inventory)?;
            if remaining > initial
                || reserved > remaining
                || (p["status"] == "FILLED") != (remaining == 0)
                || (revision == self.revision + 1 && remaining > self.remaining)
            {
                return Err(Error::Inventory);
            }
            Some((remaining, reserved))
        } else {
            None
        };
        if let Some(old) = self.seen.get(&revision) {
            if old != e.id() {
                self.suppressed = true;
                return Ok(ViewChange::Equivocation);
            }
            if revision <= self.revision {
                return Ok(ViewChange::Duplicate);
            }
        } else {
            if self.seen.len() >= 4096 {
                return Err(Error::Conflict);
            }
            self.seen.insert(revision, e.id().into());
        }
        if revision != self.revision + 1 || p["previous_update_id"] != self.previous {
            return Ok(ViewChange::MissingPredecessor);
        }
        if self.terminal {
            return Err(Error::Conflict);
        }
        if e.kind() == "CANCEL" {
            self.terminal = true;
        } else {
            let (remaining, reserved) = update_amounts.ok_or(Error::Inventory)?;
            self.remaining = remaining;
            self.reserved = reserved;
            self.terminal = remaining == 0 || p["status"] == "CANCELLED";
        }
        self.revision = revision;
        self.previous = e.id().into();
        Ok(ViewChange::Applied)
    }
}

pub fn validate_take(
    order: &purity_wire::VerifiedEvent,
    take: &purity_wire::VerifiedEvent,
    limits: &MarketLimits,
) -> Result<()> {
    validate_order(order, limits)?;
    if order.kind() != "ORDER"
        || take.kind() != "TAKE"
        || order.author() == take.author()
        || take.value()["payload"]["order_id"] != order.id()
        || order.value()["network_context"] != take.value()["network_context"]
    {
        return Err(Error::Conflict);
    }
    let o = &order.value()["payload"];
    let t = &take.value()["payload"];
    if o["context"]["base_asset_profile"] != limits.base_profile
        || o["context"]["quote_asset_profile"] != limits.quote_profile
    {
        return Err(Error::Conflict);
    }
    let u = |x: &serde_json::Value| purity_wire::uint(x).map_err(|_| Error::Price);
    let price = Price::new(
        u(&o["price"]["N"])?,
        u(&o["price"]["D"])?,
        limits.base_decimals,
    )?;
    let fill = u(&t["fill_amount"])?;
    let order_amount = u(&o["amount"])?;
    let min_fill = u(&o["min_fill"])?;
    let step = u64::try_from(price.step()).map_err(|_| Error::Price)?;
    Inventory::new(order_amount, min_fill, step)?;
    let quote = price.quote(fill)?;
    if fill != u(&t["base_amount"])?
        || quote != u(&t["quote_amount"])?
        || fill > order_amount
        || !fill.is_multiple_of(step)
        || order_amount > limits.base_max_money
        || price.quote(order_amount)? > limits.quote_max_money
        || quote > limits.quote_max_money
    {
        return Err(Error::Price);
    }
    if (o["initiator_party"] == "taker") != t.get("secret_hash").is_some() {
        return Err(Error::Conflict);
    }
    let mut profiles = vec![
        o["context"]["base_chain_profile"].clone(),
        o["context"]["quote_chain_profile"].clone(),
    ];
    profiles.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    for field in ["keysets", "destinations"] {
        let actual: Vec<_> = t[field]
            .as_array()
            .ok_or(Error::Conflict)?
            .iter()
            .map(|x| x["chain_profile"].clone())
            .collect();
        if actual != profiles {
            return Err(Error::Conflict);
        }
    }
    let constraints = &t["constraints"];
    for entries in [&constraints["fees"], &constraints["risk"]["chains"]] {
        let actual: Vec<_> = entries
            .as_array()
            .ok_or(Error::Conflict)?
            .iter()
            .map(|entry| entry["chain_profile"].clone())
            .collect();
        if actual != profiles {
            return Err(Error::Conflict);
        }
    }
    if u(&constraints["min_lock_gap"])? > u(&constraints["max_lock_gap"])?
        || u(&constraints["latest_first_funding_utc"])?
            >= u(&constraints["latest_second_funding_utc"])?
        || u(&constraints["latest_second_funding_utc"])? >= u(&constraints["latest_reveal_utc"])?
    {
        return Err(Error::Conflict);
    }
    Ok(())
}
/// Caller must validate settlement semantics in swap and persist ACCEPT + inventory atomically before sending.
pub fn prepare_accept(
    order: &purity_wire::VerifiedEvent,
    take: &purity_wire::VerifiedEvent,
    accept: &purity_wire::VerifiedEvent,
    limits: &MarketLimits,
    inventory: &mut Inventory,
) -> Result<()> {
    validate_take(order, take, limits)?;
    let p = &accept.value()["payload"];
    let t = &p["settlement"];
    let u = |x: &serde_json::Value| purity_wire::uint(x).map_err(|_| Error::Conflict);
    if accept.kind() != "ACCEPT"
        || accept.author() != order.author()
        || accept.value()["network_context"] != order.value()["network_context"]
        || p["order_id"] != order.id()
        || p["take_id"] != take.id()
        || p["fill_amount"] != take.value()["payload"]["fill_amount"]
        || p["price"] != order.value()["payload"]["price"]
        || t["taker_pubkey"] != take.author()
        || t["initiator_party"] != order.value()["payload"]["initiator_party"]
        || u(&p["reservation_deadline"])? <= u(&accept.value()["created_at"])?
        || u(&p["reservation_deadline"])? >= u(&t["deadlines"]["first_funding_utc"])?
    {
        return Err(Error::Conflict);
    }
    let order_payload = &order.value()["payload"];
    let take_payload = &take.value()["payload"];
    if t["context"] != order_payload["context"] {
        return Err(Error::Conflict);
    }
    for (chosen, available) in [
        (
            &t["swap_version"],
            &order_payload["capabilities"]["swap_versions"],
        ),
        (
            &t["swap_version"],
            &take_payload["constraints"]["swap_versions"],
        ),
        (
            &t["template_id"],
            &order_payload["capabilities"]["template_ids"],
        ),
        (
            &t["template_id"],
            &take_payload["constraints"]["template_ids"],
        ),
    ] {
        if !available
            .as_array()
            .ok_or(Error::Conflict)?
            .contains(chosen)
        {
            return Err(Error::Conflict);
        }
    }
    let maker_initiates = order_payload["initiator_party"] == "maker";
    let first_is_base = (order_payload["side"] == "SELL") == maker_initiates;
    for (leg, is_base, taker_funds) in [
        (&t["first"], first_is_base, !maker_initiates),
        (&t["second"], !first_is_base, maker_initiates),
    ] {
        let prefix = if is_base { "base" } else { "quote" };
        let context = &order_payload["context"];
        let chain = &context[format!("{prefix}_chain_profile")];
        let asset = &context[format!("{prefix}_asset_profile")];
        let amount = if is_base {
            &take_payload["base_amount"]
        } else {
            &take_payload["quote_amount"]
        };
        if &leg["chain_profile"] != chain
            || &leg["asset_profile"] != asset
            || &leg["amount"] != amount
        {
            return Err(Error::Conflict);
        }
        let keyset = take_payload["keysets"]
            .as_array()
            .ok_or(Error::Conflict)?
            .iter()
            .find(|entry| &entry["chain_profile"] == chain)
            .ok_or(Error::Conflict)?;
        let destination = take_payload["destinations"]
            .as_array()
            .ok_or(Error::Conflict)?
            .iter()
            .find(|entry| &entry["chain_profile"] == chain)
            .ok_or(Error::Conflict)?;
        let (key_field, script_field) = if taker_funds {
            ("refund_pubkey", "refund_script")
        } else {
            ("redeem_pubkey", "payout_script")
        };
        if leg[key_field] != keyset[key_field] || leg[script_field] != destination[script_field] {
            return Err(Error::Conflict);
        }
    }
    if t["initiator_party"] == "taker" && t["secret_hash"] != take.value()["payload"]["secret_hash"]
    {
        return Err(Error::Conflict);
    }
    inventory.reserve(
        take.id(),
        p["trade_id"].as_str().ok_or(Error::Conflict)?,
        u(&p["fill_amount"])?,
    )?;
    Ok(())
}

pub fn validate_reject(
    order: &purity_wire::VerifiedEvent,
    take: &purity_wire::VerifiedEvent,
    reject: &purity_wire::VerifiedEvent,
) -> Result<()> {
    if order.kind() != "ORDER"
        || take.kind() != "TAKE"
        || reject.kind() != "REJECT"
        || reject.author() != order.author()
        || take.author() == order.author()
        || take.value()["payload"]["order_id"] != order.id()
        || reject.value()["payload"]["order_id"] != order.id()
        || reject.value()["payload"]["take_id"] != take.id()
        || order.value()["network_context"] != take.value()["network_context"]
        || order.value()["network_context"] != reject.value()["network_context"]
    {
        return Err(Error::Conflict);
    }
    Ok(())
}

/// Validates the two signed public claims. Chain inclusion and spend evidence are separate.
pub fn validate_receipt_pair(
    order: &purity_wire::VerifiedEvent,
    take: &purity_wire::VerifiedEvent,
    accept: &purity_wire::VerifiedEvent,
    first: &purity_wire::VerifiedEvent,
    second: &purity_wire::VerifiedEvent,
) -> Result<()> {
    if order.kind() != "ORDER"
        || take.kind() != "TAKE"
        || accept.kind() != "ACCEPT"
        || first.kind() != "TRADE_RECEIPT"
        || second.kind() != "TRADE_RECEIPT"
        || order.author() == take.author()
        || accept.author() != order.author()
        || take.value()["payload"]["order_id"] != order.id()
        || accept.value()["payload"]["order_id"] != order.id()
        || accept.value()["payload"]["take_id"] != take.id()
        || first.author() == second.author()
        || ![order.author(), take.author()].contains(&first.author())
        || ![order.author(), take.author()].contains(&second.author())
        || first.value()["payload"]["receipt_id"] != second.value()["payload"]["receipt_id"]
        || first.value()["payload"]["receipt_body"] != second.value()["payload"]["receipt_body"]
    {
        return Err(Error::Conflict);
    }
    let context = &order.value()["network_context"];
    if [take, accept, first, second]
        .iter()
        .any(|event| &event.value()["network_context"] != context)
    {
        return Err(Error::Conflict);
    }
    let body = &first.value()["payload"]["receipt_body"];
    let accepted = &accept.value()["payload"];
    let order_payload = &order.value()["payload"];
    let take_payload = &take.value()["payload"];
    if body["trade_id"] != accepted["trade_id"]
        || body["order_id"] != order.id()
        || body["agreement_id"] != accepted["agreement_id"]
        || body["maker_pubkey"] != order.author()
        || body["taker_pubkey"] != take.author()
        || body["context"] != order_payload["context"]
        || body["base_amount"] != take_payload["base_amount"]
        || body["quote_amount"] != take_payload["quote_amount"]
        || body["price"] != order_payload["price"]
        || accepted["fill_amount"] != take_payload["fill_amount"]
        || accepted["price"] != order_payload["price"]
    {
        return Err(Error::Conflict);
    }
    let block_mtp =
        |leg: &str| purity_wire::uint(&body[leg]["block_mtp"]).map_err(|_| Error::Conflict);
    if purity_wire::uint(&body["settled_time_mtp"]).map_err(|_| Error::Conflict)?
        != block_mtp("first")?.max(block_mtp("second")?)
    {
        return Err(Error::Conflict);
    }
    Ok(())
}
