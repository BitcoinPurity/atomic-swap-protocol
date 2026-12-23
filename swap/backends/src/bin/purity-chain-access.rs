use axum::{
    extract::{DefaultBodyLimit, FromRequest, Request, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use bitcoin::{
    consensus::{deserialize, serialize},
    OutPoint, ScriptBuf, Transaction,
};
use purity_chain_backends::{
    AccessRequest, ElectrumBackend, Error, RegtestRuntimeProfile, RegtestScriptSource,
    TipObservation, TransactionLocation, TransactionObservation, TransactionPollState,
};
use serde_json::json;
use std::io::Read;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
#[derive(Clone)]
struct App {
    backend: Arc<ElectrumBackend>,
    origins: Vec<String>,
    slots: Arc<Semaphore>,
}

fn electrum_script(value: String) -> Result<ScriptBuf, Error> {
    if value.is_empty()
        || value.len() > 20_000
        || !value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        return Err(Error::Config);
    }
    Ok(ScriptBuf::from_bytes(
        hex::decode(value).map_err(|_| Error::Config)?,
    ))
}

fn electrum_tip(tip: &TipObservation) -> serde_json::Value {
    json!({"hash":tip.tip_hash,"height":tip.height.to_string(),"mtp":tip.mtp.to_string(),
        "block_time":tip.block_time.to_string(),"chainwork":tip.chainwork,
        "observed_at_utc":tip.observed_at_utc.to_string()})
}

fn electrum_transaction(observed: &TransactionObservation) -> Result<serde_json::Value, Error> {
    let tx = &observed.transaction;
    let location = match observed.location {
        TransactionLocation::Confirmed {
            block,
            confirmations,
        } => json!({"status":"confirmed",
            "block_hash":block,"confirmations":confirmations.to_string(),
            "height":(observed.tip.height + 1 - confirmations).to_string()}),
        TransactionLocation::Mempool => json!({"status":"mempool"}),
        TransactionLocation::Orphaned { .. } => return Err(Error::Response),
    };
    Ok(
        json!({"txid":tx.compute_txid(),"wtxid":tx.compute_wtxid(),"tx_hex":hex::encode(serialize(tx)),"location":location}),
    )
}
fn allowed(app: &App, headers: &HeaderMap) -> bool {
    headers
        .get("origin")
        .and_then(|x| x.to_str().ok())
        .is_some_and(|o| app.origins.iter().any(|s| s == o))
}
fn cors(mut response: Response, headers: &HeaderMap) -> Response {
    if let Some(origin) = headers.get("origin") {
        response
            .headers_mut()
            .insert("access-control-allow-origin", origin.clone());
        response
            .headers_mut()
            .insert("vary", "Origin".parse().unwrap());
    }
    response
}
async fn preflight(State(app): State<App>, headers: HeaderMap) -> Response {
    if !allowed(&app, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut r = StatusCode::NO_CONTENT.into_response();
    r.headers_mut().insert(
        "access-control-allow-methods",
        "POST, OPTIONS".parse().unwrap(),
    );
    r.headers_mut().insert(
        "access-control-allow-headers",
        "content-type".parse().unwrap(),
    );
    cors(r, &headers)
}
async fn access(State(app): State<App>, headers: HeaderMap, body: Request) -> Response {
    if !allowed(&app, &headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(permit) = app.slots.clone().try_acquire_owned() else {
        return cors(StatusCode::TOO_MANY_REQUESTS.into_response(), &headers);
    };
    let body = match tokio::time::timeout(Duration::from_secs(5), String::from_request(body, &app))
        .await
    {
        Ok(Ok(body)) => body,
        Ok(Err(error)) => return cors(error.into_response(), &headers),
        Err(_) => return cors(StatusCode::REQUEST_TIMEOUT.into_response(), &headers),
    };
    let Ok(request) = serde_json::from_str::<AccessRequest>(&body) else {
        return cors(
            (
                StatusCode::BAD_REQUEST,
                Json(json!({"error":"InvalidRequest"})),
            )
                .into_response(),
            &headers,
        );
    };
    let result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let backend = &app.backend;
        let refund = matches!(request, AccessRequest::ElectrumRefundBroadcast { .. });
        let result = match request {
            AccessRequest::Tip {} => {
                let (height, header) = backend.tip_position()?;
                json!({"chain":"regtest","source":"electrum","bestblockhash":header.block_hash(),"blocks":height})
            }
            AccessRequest::ElectrumPositions { heights, expected_tip_hash } => {
                if heights.is_empty() || heights.len() > 128 {
                    return Err(Error::Config);
                }
                let heights = heights.into_iter().map(|height| {
                    purity_wire::uint(&json!(height)).map_err(|_| Error::Config)
                }).collect::<Result<Vec<_>, _>>()?;
                let path = backend.observe_regtest_headers_at(backend.bound_runtime_profile_id(), &heights)
                    .map_err(|_| Error::Chain)?;
                let tip = path.tip_observation();
                if path.block_hash_at(tip.height) != Some(expected_tip_hash) {
                    return Err(Error::Chain);
                }
                let positions = heights.into_iter().map(|height| {
                    let hash = path.block_hash_at(height).ok_or(Error::Chain)?;
                    Ok(json!({"height":height.to_string(),"block_hash":hash}))
                }).collect::<Result<Vec<_>, Error>>()?;
                json!({"tip_hash":tip.tip_hash,"tip_height":tip.height.to_string(),"tip":electrum_tip(tip),"positions":positions})
            }
            AccessRequest::ElectrumCoinbase { height, expected_tip_hash } => {
                let height = purity_wire::uint(&json!(height)).map_err(|_| Error::Config)?;
                let observation = backend.observe_coinbase_at(height, expected_tip_hash).map_err(|_| Error::Chain)?;
                json!({"format":"regtest-electrum-coinbase-v1", "tip":electrum_tip(&observation.tip),
                    "transaction":electrum_transaction(&observation)?})
            }
            AccessRequest::ElectrumScriptHistory { script_pubkey, from_height, expected_tip_hash } => {
                let script = electrum_script(script_pubkey)?;
                let from = purity_wire::uint(&json!(from_height)).map_err(|_| Error::Config)?;
                let history = backend.confirmed_script_history(&script, from, expected_tip_hash).map_err(|_| Error::Chain)?;
                let tip = history.path.tip_observation();
                let rows = history.transactions.into_iter().map(|row| {
                    let block = history.path.block_hash_at(row.height).ok_or(Error::Response)?;
                    Ok(json!({"txid":row.transaction.compute_txid(),"height":row.height.to_string(),
                        "block_hash":block,"tx_hex":hex::encode(serialize(&row.transaction))}))
                }).collect::<Result<Vec<_>, Error>>()?;
                json!({"format":"regtest-electrum-script-history-v1","tip":electrum_tip(tip),
                    "script_pubkey":hex::encode(script.as_bytes()),"from_height":from.to_string(),
                    "next_height":history.next_height.to_string(),"transactions":rows})
            }
            AccessRequest::ElectrumScriptMempool { script_pubkey, expected_tip_hash } => {
                let script = electrum_script(script_pubkey)?;
                let pool = backend.observe_script_mempool(&script).map_err(|_| Error::Chain)?;
                if pool.tip.tip_hash != expected_tip_hash.to_string() {
                    return Err(Error::Chain);
                }
                let transactions = pool.transactions.into_iter().map(|transaction| {
                    electrum_transaction(&TransactionObservation {
                        transaction,
                        location:TransactionLocation::Mempool,
                        tip:pool.tip.clone(),
                    })
                }).collect::<Result<Vec<_>, Error>>()?;
                json!({"format":"regtest-electrum-script-mempool-v1","tip":electrum_tip(&pool.tip),
                    "script_pubkey":hex::encode(script.as_bytes()),"transactions":transactions})
            }
            AccessRequest::ElectrumScriptTransaction { script_pubkey, txid, expected_tip_hash } => {
                let script = electrum_script(script_pubkey)?;
                let poll = backend.observe_script_transaction(txid, &script).map_err(|_| Error::Chain)?;
                let tip = poll.path.tip_observation();
                if tip.tip_hash != expected_tip_hash.to_string() {
                    return Err(Error::Chain);
                }
                let transaction = match poll.state {
                    TransactionPollState::NotFound => None,
                    TransactionPollState::Confirmed { observation, .. }
                        | TransactionPollState::Mempool(observation) => Some(electrum_transaction(&observation)?),
                    _ => return Err(Error::Response),
                };
                json!({"format":"regtest-electrum-script-transaction-v1","tip":electrum_tip(tip),
                    "script_pubkey":hex::encode(script.as_bytes()),"txid":txid,"transaction":transaction})
            }
            AccessRequest::ElectrumOutpoint { script_pubkey, txid, vout, expected_tip_hash } => {
                let script = electrum_script(script_pubkey)?;
                let index = u32::try_from(purity_wire::uint(&json!(&vout)).map_err(|_| Error::Config)?)
                    .map_err(|_| Error::Config)?;
                let observed = backend.observe_script_outpoint_at(OutPoint::new(txid, index), &script, Some(expected_tip_hash)).map_err(|_| Error::Chain)?;
                let funding = observed.funding.as_ref().map(electrum_transaction).transpose()?;
                let spender = observed.spender.as_ref().map(|spend| electrum_transaction(&spend.transaction)).transpose()?;
                let (parent_mtp, block_mtp) = match observed.spender.as_ref().map(|spend| &spend.transaction.location) {
                    Some(TransactionLocation::Confirmed { block, .. }) => {
                        let height = observed.path.height_of_block(*block).ok_or(Error::Chain)?;
                        let parent = height.checked_sub(1).and_then(|at| observed.path.median_time_past_at(at)).ok_or(Error::Chain)?;
                        let current = observed.path.median_time_past_at(height).ok_or(Error::Chain)?;
                        (Some(parent.to_string()), Some(current.to_string()))
                    }
                    _ => (None, None),
                };
                json!({"format":"regtest-electrum-outpoint-v1","tip":electrum_tip(observed.path.tip_observation()),
                    "txid":txid,"vout":vout,"script_pubkey":hex::encode(script.as_bytes()),"available":observed.available,
                    "funding":funding,"spender":spender,"spend_parent_mtp":parent_mtp,"spend_block_mtp":block_mtp})
            }
            AccessRequest::ElectrumFee { blocks, expected_tip_hash } => {
                let target = u32::try_from(purity_wire::uint(&json!(&blocks)).map_err(|_| Error::Config)?)
                    .map_err(|_| Error::Config)?;
                let quote = backend.estimate_fee(target, backend.bound_runtime_profile_id())?;
                if quote.tip.tip_hash != expected_tip_hash.to_string() {
                    return Err(Error::Chain);
                }
                let estimate = quote.estimate.map(|rate| json!({
                    "blocks":rate.blocks.to_string(),"sat_per_kvb":rate.sat_per_kvb.to_string()
                }));
                json!({"format":"regtest-electrum-fee-v1","requested_blocks":blocks,
                    "tip":electrum_tip(&quote.tip),"estimate":estimate})
            }
            AccessRequest::ElectrumTransaction { txid, height, expected_tip_hash } => {
                let height=purity_wire::uint(&json!(height)).map_err(|_|Error::Config)?;
                let observation=backend.confirmed_transaction_at(txid,height,expected_tip_hash)?;
                json!({"format":"regtest-electrum-transaction-v1","tip":electrum_tip(&observation.tip),
                    "transaction":electrum_transaction(&observation)?})
            }
            AccessRequest::ElectrumFundingBroadcast { raw, txid, wtxid, expected_tip_hash } => {
                if raw.len() > 800_000 { return Err(Error::Config); }
                let bytes = hex::decode(&raw).map_err(|_| Error::Config)?;
                let transaction: Transaction = deserialize(&bytes).map_err(|_| Error::Config)?;
                if raw != hex::encode(serialize(&transaction))
                    || transaction.compute_txid() != txid || transaction.compute_wtxid() != wtxid
                    || !(1..=32).contains(&transaction.input.len())
                    || !(1..=3).contains(&transaction.output.len())
                    || !transaction.output[0].script_pubkey.is_p2wsh()
                    || transaction.output.iter().skip(1).any(|out| !out.script_pubkey.is_p2wpkh())
                    || transaction.input.iter().any(|input| {
                        !input.script_sig.is_empty() || input.witness.len() != 2
                    })
                {
                    return Err(Error::Config);
                }
                let path = backend.observe_regtest_headers_at(backend.bound_runtime_profile_id(), &[])
                    .map_err(|_| Error::Chain)?;
                let tip = path.tip_observation();
                if tip.tip_hash != expected_tip_hash.to_string() { return Err(Error::Chain); }
                serde_json::to_value(backend.broadcast_signed(&transaction, tip, |id, witness| {
                    if id == txid && witness == wtxid { Ok(()) } else { Err(Error::Chain) }
                })?).map_err(|_| Error::Response)?
            }
            AccessRequest::ElectrumCancelBroadcast { raw, txid, wtxid, fee_sat, expected_tip_hash } => {
                serde_json::to_value(backend.broadcast_regtest_cancel(&raw, txid, wtxid, &fee_sat, expected_tip_hash)?)
                    .map_err(|_| Error::Response)?
            }
            AccessRequest::ElectrumCpfpBroadcast { raw, txid, wtxid, parent_wtxid, fee_sat, expected_tip_hash } => {
                serde_json::to_value(backend.broadcast_regtest_cpfp(&raw, txid, wtxid, parent_wtxid, &fee_sat, expected_tip_hash)?)
                    .map_err(|_| Error::Response)?
            }
            AccessRequest::ElectrumRefundBroadcast { raw, txid, wtxid, fee_sat, expected_tip_hash }
            | AccessRequest::ElectrumRedeemBroadcast { raw, txid, wtxid, fee_sat, expected_tip_hash } => {
                serde_json::to_value(backend.broadcast_regtest_htlc_spend(&raw, txid, wtxid, &fee_sat, expected_tip_hash, refund)?)
                    .map_err(|_| Error::Response)?
            }
        };
        Ok(json!({"version":"experimental-1","profile":backend.bound_runtime_profile_id(),"network":"regtest","result":result}))
    })
    .await;
    let response = match result {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(Error::Config)) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":"InvalidRequest"})),
        )
            .into_response(),
        Ok(Err(error)) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({"error":error.to_string()})),
        )
            .into_response(),
        Err(_) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    };
    cors(response, &headers)
}
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if std::env::var_os("PURITY_ACCESS_SIGNET_CHAIN").is_some() {
        return Err(
            "Signet uses the Electrum gateway (tools/browser_static_server.py --signet-electrum)"
                .into(),
        );
    }
    let endpoint =
        std::env::var("PURITY_ELECTRUM_URL").map_err(|_| "PURITY_ELECTRUM_URL is required")?;
    let mut raw = Vec::new();
    std::fs::File::open(
        std::env::var_os("PURITY_RUNTIME_PROFILE_PATH").ok_or("runtime profile required")?,
    )?
    .take(32_769)
    .read_to_end(&mut raw)?;
    let profile = RegtestRuntimeProfile::parse(&raw)?;
    let backend = ElectrumBackend::from_runtime_profile(&endpoint, &profile)?;
    let app = App {
        backend: Arc::new(backend),
        origins: std::env::var("PURITY_ACCESS_ORIGINS")
            .unwrap_or("http://127.0.0.1:8080,http://localhost:8080".into())
            .split(',')
            .map(str::to_owned)
            .collect(),
        slots: Arc::new(Semaphore::new(4)),
    };
    let bind = std::env::var("PURITY_ACCESS_BIND").unwrap_or("127.0.0.1:8788".into());
    let bind: SocketAddr = match bind.strip_prefix("localhost:") {
        Some(port) => SocketAddr::from(([127, 0, 0, 1], port.parse()?)),
        None => bind.parse()?,
    };
    if !bind.ip().to_canonical().is_loopback() {
        return Err("regtest chain access requires a loopback bind address".into());
    }
    let listener = tokio::net::TcpListener::bind(bind).await?;
    eprintln!("chain access listening {}", listener.local_addr()?);
    let router = Router::new()
        .route("/v1/query", post(access).options(preflight))
        .layer(DefaultBodyLimit::max(900_000))
        .with_state(app);
    // Bound open connections and time out a request that never arrives.
    let accepted = Arc::new(Semaphore::new(64));
    let shutdown = tokio::signal::ctrl_c();
    tokio::pin!(shutdown);
    loop {
        let (stream, _) = tokio::select! {
            incoming = listener.accept() => match incoming {
                Ok(incoming) => incoming,
                Err(_) => continue,
            },
            _ = &mut shutdown => break,
        };
        let Ok(permit) = accepted.clone().try_acquire_owned() else {
            continue;
        };
        let service = hyper_util::service::TowerToHyperService::new(router.clone());
        tokio::spawn(async move {
            let _permit = permit;
            let _ = hyper::server::conn::http1::Builder::new()
                .timer(hyper_util::rt::TokioTimer::new())
                .header_read_timeout(Duration::from_secs(5))
                .serve_connection(hyper_util::rt::TokioIo::new(stream), service)
                .await;
        });
    }
    Ok(())
}
