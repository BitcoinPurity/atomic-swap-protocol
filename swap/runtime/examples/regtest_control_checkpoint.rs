#[path = "common/journal.rs"]
mod fixture_journal;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args().nth(1).as_deref() != Some("--public-regtest-fixtures") {
        return Err("public regtest fixture flag required".into());
    }
    let mut raw = String::new();
    std::io::stdin().take(32768).read_to_string(&mut raw)?;
    let request: Value = serde_json::from_str(&raw)?;
    let path = Path::new(request["journal_path"].as_str().ok_or("journal required")?);
    if !path.is_absolute() || !path.is_file() {
        return Err("existing public fixture journal required".into());
    }
    let storage = request["storage_id"].as_str().ok_or("storage required")?;
    let id = request["event_id"].as_str().ok_or("event required")?;
    let kind = request["message_type"].as_str().ok_or("type required")?;
    if !matches!(
        kind,
        "TAKE" | "ACCEPT" | "READY" | "ABORT" | "ABORT_ACK" | "FUNDING_NOTICE"
    ) {
        return Err("unsupported public fixture control".into());
    }
    let mut journal = fixture_journal::open(&request, path, false)?;
    let (_, state) = journal.load(storage)?.ok_or("record missing")?;
    let event = match kind {
        "TAKE" => state["take"].clone(),
        "ACCEPT" => state["accepted"]
            .as_object()
            .ok_or("accepted events missing")?
            .values()
            .find(|v| v["event_id"] == id)
            .ok_or("accepted event missing")?
            .clone(),
        "ABORT" => state["local_abort_event"].clone(),
        "ABORT_ACK" => state["local_abort_ack_event"].clone(),
        "FUNDING_NOTICE" => state["local_funding_notice_event"].clone(),
        _ => state["ready_event"].clone(),
    };
    if event["event_id"] != id || event["message_type"] != kind {
        return Err("control binding mismatch".into());
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs();
    let operation = request["operation"].as_str().ok_or("operation required")?;
    let result = match operation {
        "inspect" => json!("Inspected"),
        "ack" => {
            if journal.has_unacked_action(storage, id)? {
                journal.ack(storage, id)?;
                json!("Acked")
            } else {
                json!("AlreadyAcked")
            }
        }
        "requeue" => json!(match kind {
            "READY" => journal.requeue_ready(storage, now)?,
            "ABORT" => journal.requeue_abort(storage, now)?,
            "ABORT_ACK" => journal.requeue_abort_ack(storage, now)?,
            "FUNDING_NOTICE" => journal.requeue_local_funding_notice(storage, now)?,
            _ => journal.requeue_negotiation(storage, id, now)?,
        }),
        "publish" => {
            let accepted = journal.with_pending_action(
                storage,
                id,
                |action| -> Result<(), Box<dyn std::error::Error>> {
                    if action.payload != json!({"type":kind,"event":event}) {
                        return Err("outbox mismatch".into());
                    }
                    let urls = request["relay_urls"].as_array().ok_or("relays required")?;
                    if urls.len() != 2 {
                        return Err("two loopback relays required".into());
                    }
                    let mut outer = Value::Null;
                    for url in urls {
                        let packet = if outer.is_null() {
                            json!({"url":url,"inner":event,"contact":request["contact"]})
                        } else {
                            json!({"url":url,"outer":outer})
                        };
                        let mut child = Command::new("node")
                            .arg("tests/regtest/private_relay_publish.mjs")
                            .env("PURITY_PUBLIC_REGTEST_FIXTURES", "1")
                            .stdin(Stdio::piped())
                            .stdout(Stdio::piped())
                            .stderr(Stdio::piped())
                            .spawn()?;
                        child
                            .stdin
                            .take()
                            .ok_or("stdin")?
                            .write_all(serde_json::to_string(&packet)?.as_bytes())?;
                        let output = child.wait_with_output()?;
                        if !output.status.success() {
                            return Err("public fixture relay publication rejected".into());
                        }
                        let value: Value = serde_json::from_slice(&output.stdout)?;
                        if value["accepted"] != true {
                            return Err("relay ACK missing".into());
                        }
                        if !outer.is_null() && value["event"] != outer {
                            return Err("relay event changed".into());
                        }
                        outer = value["event"].clone();
                    }
                    if request["exit_after_relay_acceptance"] == true {
                        println!(
                            "{}",
                            json!({"phase":"relay_accepted_before_ack","event_id":id,"outer":outer})
                        );
                        std::io::stdout().flush()?;
                        std::process::exit(85);
                    }
                    Ok(())
                },
            )?;
            if let Some(accepted) = accepted {
                accepted?;
                journal.ack(storage, id)?;
                json!("TransportAccepted")
            } else {
                json!("NoPending")
            }
        }
        _ => return Err("invalid public fixture operation".into()),
    };
    println!(
        "{}",
        json!({"result":result,"event":event,"pending":journal.has_unacked_action(storage,id)?})
    );
    Ok(())
}
