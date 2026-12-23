use bitcoin::{consensus::serialize, OutPoint, Txid};
use purity_chain_backends::{
    ElectrumBackend, RegtestRuntimeProfile, TransactionLocation, TransactionObservation,
};
use purity_swap::{validate_signed_agreement, ApprovedAssetLimits, SettlementPolicy};
use purity_swap_runtime::{verify_regtest_receipt, RegtestReceiptLegProof, RegtestReceiptRequest};
use purity_wire::VerifyTime;
use serde_json::{json, Value};
use std::{
    io::{self, Read},
    time::{SystemTime, UNIX_EPOCH},
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    let [mode, bitcoin_url, purity_url] = args.as_slice() else {
        return Err("usage: regtest_receipt_proof --public-regtest-fixtures BITCOIN_ELECTRUM_URL PURITY_ELECTRUM_URL".into());
    };
    if mode != "--public-regtest-fixtures" {
        return Err("public regtest fixture mode required".into());
    }
    let mut bytes = Vec::new();
    io::stdin().take(16_000_001).read_to_end(&mut bytes)?;
    if bytes.len() > 16_000_000 {
        return Err("fixture too large".into());
    }
    let report: Value = serde_json::from_slice(&bytes)?;
    if report["scope"] != "native-independent-multi-taker-v1" {
        return Err("private full multi-taker fixture required".into());
    }
    let verify = |value: &Value| {
        purity_wire::verify(
            &purity_wire::canonical(value)?,
            VerifyTime {
                now: purity_wire::uint(&value["created_at"])?,
                future_tolerance: 0,
            },
        )
    };
    let order = verify(&report["order"])?;
    let context = &order.value()["payload"]["context"];
    let assets = ApprovedAssetLimits {
        base_asset_profile: context["base_asset_profile"].as_str().ok_or("asset")?,
        quote_asset_profile: context["quote_asset_profile"].as_str().ok_or("asset")?,
        base_chain_profile: context["base_chain_profile"].as_str().ok_or("chain")?,
        quote_chain_profile: context["quote_chain_profile"].as_str().ok_or("chain")?,
        base_max_money: 2_100_000_000_000_000,
        quote_max_money: 2_100_000_000_000_000,
        base_dust: 546,
        quote_dust: 546,
    };
    let mut receipts = Vec::new();
    for trade in report["trades"].as_array().ok_or("trades")? {
        let agreement = validate_signed_agreement(
            &order,
            &verify(&trade["take"])?,
            &verify(&trade["accept"])?,
            &assets,
        )?;
        let review = &trade["inventory"]["resolution"]["review"];
        let policy: SettlementPolicy = serde_json::from_value(review["policy"].clone())?;
        let mut data = Vec::new();
        for (leg, term) in [
            ("first", agreement.validated().first()),
            ("second", agreement.validated().second()),
        ] {
            let record = &trade[leg];
            let name = record["chain"].as_str().ok_or("missing leg chain")?;
            let endpoint = match name {
                "bitcoin" => bitcoin_url,
                "purity" => purity_url,
                _ => return Err("invalid leg chain".into()),
            };
            let profile = RegtestRuntimeProfile::parse(&purity_wire::canonical(
                &report["chains"][name]["profile"],
            )?)?;
            if profile.id() != term.chain_profile || profile.chain().as_str() != name {
                return Err("chain profile mismatch".into());
            }
            let backend = ElectrumBackend::from_runtime_profile(endpoint, &profile)?;
            let point = OutPoint::new(
                record["funding"]["txid"]
                    .as_str()
                    .ok_or("missing funding ID")?
                    .parse::<Txid>()?,
                0,
            );
            let indexed = backend
                .observe_script_outpoint_at(point, &term.htlc.script_pubkey(), None)
                .map_err(|_| "Electrum could not locate the receipt outpoint")?;
            let funding = indexed.funding.ok_or("missing indexed funding")?;
            let redeem = indexed.spender.ok_or("missing indexed spend")?.transaction;
            let position = |field: &str, observation: &TransactionObservation| {
                let expected = &record[field];
                let TransactionLocation::Confirmed { block, .. } = observation.location else {
                    return Err("unconfirmed receipt transaction");
                };
                if expected["txid"] != observation.transaction.compute_txid().to_string()
                    || expected["blockhash"] != block.to_string()
                    || expected["hex"] != hex::encode(serialize(&observation.transaction))
                {
                    return Err("receipt transaction or witnesses differ from Electrum");
                }
                indexed
                    .path
                    .height_of_block(block)
                    .ok_or("unavailable Electrum height")
            };
            let funding_height = position("funding", &funding)?;
            let redeem_height = position("redeem", &redeem)?;
            let redeem_mtp = indexed
                .path
                .median_time_past_at(redeem_height)
                .ok_or("unavailable Electrum block MTP")?;
            data.push((
                funding,
                redeem,
                funding_height,
                redeem_height,
                redeem_mtp,
                backend,
            ));
        }
        for (funding, _, _, _, _, backend) in &data {
            let (height, tip) = backend.tip_position()?;
            if height != funding.tip.height || tip.block_hash().to_string() != funding.tip.tip_hash
            {
                return Err("Electrum tip changed while checking the receipt".into());
            }
        }
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
        let proof = |i: usize| RegtestReceiptLegProof {
            funding: &data[i].0,
            redeem: &data[i].1,
            funding_height: data[i].2,
            redeem_height: data[i].3,
            redeem_block_mtp: data[i].4,
            funding_vout: 0,
        };
        let verified = verify_regtest_receipt(&RegtestReceiptRequest {
            agreement: &agreement,
            order: &order,
            first: proof(0),
            second: proof(1),
            policy: &policy,
            recent_reorg_depth: [0, 0],
            utc_lower: now,
            utc_upper: now,
        })?;
        receipts.push(json!({"receipt_id":verified.receipt_id(),"receipt_body":verified.body()}));
    }
    println!(
        "{}",
        json!({"scope":"historical-regtest-receipt-proof-v1","receipts":receipts,"signing_or_publication":false})
    );
    Ok(())
}
