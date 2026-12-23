use purity_swap_runtime::{Journal, SqliteCheckpointStore};
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    os::unix::fs::PermissionsExt,
    path::Path,
};
use zeroize::Zeroizing;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture mode required".into());
    }
    let mut input = String::new();
    io::stdin().take(32768).read_to_string(&mut input)?;
    let request: Value = serde_json::from_str(&input)?;
    let path = Path::new(request["journal_path"].as_str().ok_or("journal required")?);
    let checkpoint = Path::new(
        request["checkpoint_path"]
            .as_str()
            .ok_or("checkpoint required")?,
    );
    let key_path = Path::new(
        request["journal_key_path"]
            .as_str()
            .ok_or("key path required")?,
    );
    let metadata = std::fs::symlink_metadata(key_path)?;
    if !path.is_absolute()
        || !checkpoint.is_absolute()
        || !key_path.is_absolute()
        || !metadata.is_file()
        || metadata.file_type().is_symlink()
        || metadata.permissions().mode() & 0o077 != 0
    {
        return Err("private local fixture paths required".into());
    }
    let bytes = Zeroizing::new(std::fs::read(key_path)?);
    let key = Zeroizing::new(
        <[u8; 32]>::try_from(bytes.as_slice()).map_err(|_| "invalid fixture key size")?,
    );
    let journal = Journal::open_guarded(path, &key, SqliteCheckpointStore::open(checkpoint)?)?;
    let trade = request["trade_id"].as_str().ok_or("trade required")?;
    let (revision, state) = journal.load(trade)?.ok_or("trade unavailable")?;
    let pending = journal.pending(trade)?;
    let mut result = json!({"revision":revision,"frozen_funding":state["frozen_funding"],
        "funding_input_locators":state["funding_input_locators"],"staged_at_utc":state["staged_at_utc"],
        "funding_released":state["funding_released"]==true,
        "pending_funds":pending.iter().filter(|a|a.payload["type"]=="BROADCAST_FUNDING").count(),
        "local_funding_notice":state["local_funding_notice_event"],
        "peer_first_funding_notice":state["first_funding_notice_event"],
        "secret_exposure_possible":state["secret_exposure_possible"]==true,
        "queued_second_redeem_txid":state["queued_second_redeem"]["txid"],
        "queued_first_redeem_txid":state["queued_first_redeem"]["txid"],
        "second_redeem_confirmation":state["second_redeem_confirmation"],
        "first_redeem_confirmation":state["first_redeem_confirmation"],
        "observed_secret":state.get("observed_secret").is_some(),
        "initiator_secret_hash":state["initiator_secret"]["secret_hash"],
        "watch_reorg_pending":state["watch_reorg_pending"]});
    if request["include_inventory"] == true {
        let transcript = &state["signed_agreement_transcript"];
        let order_id = transcript["order"]["event_id"]
            .as_str()
            .ok_or("bound order required")?;
        let take_id = transcript["take"]["event_id"]
            .as_str()
            .ok_or("bound take required")?;
        let (order_revision, order) = journal.load(order_id)?.ok_or("maker order unavailable")?;
        if order["kind"] != "maker_order_v1"
            || order["order_id"] != order_id
            || order["accepted"][take_id] != transcript["accept"]
        {
            return Err("bound maker inventory required".into());
        }
        result["maker_inventory"] = json!({
            "order_id":order_id,"revision":order_revision,"inventory":order["inventory"],
            "resolution":order["maker_inventory_resolutions"][trade],
            "accepted_event_id":order["accepted"][take_id]["event_id"],
            "pending_accepts":journal.pending(order_id)?.iter().filter(|a|a.payload["type"]=="ACCEPT").count(),
        });
    }
    println!("{result}");
    Ok(())
}
