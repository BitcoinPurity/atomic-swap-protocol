use crate::Error;
use bitcoin::consensus::deserialize;
use purity_swap::Htlc;
use serde_json::json;

pub(crate) fn checked_submission_fee(fee_sat: &str) -> Result<u64, Error> {
    let fee = purity_wire::uint(&json!(fee_sat)).map_err(|_| Error::Config)?;
    if !(1..=2_100_000_000_000_000).contains(&fee) {
        return Err(Error::Config);
    }
    Ok(fee)
}

pub(crate) fn canonical_transaction(
    raw: &str,
    max_hex_len: usize,
) -> Result<bitcoin::Transaction, Error> {
    if raw.len() > max_hex_len
        || !raw
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(Error::Config);
    }
    let bytes = hex::decode(raw).map_err(|_| Error::Config)?;
    let tx: bitcoin::Transaction = deserialize(&bytes).map_err(|_| Error::Config)?;
    if bitcoin::consensus::serialize(&tx) != bytes {
        return Err(Error::Config);
    }
    Ok(tx)
}

pub(crate) fn checked_htlc_tx(
    raw: &str,
    refund: bool,
) -> Result<(bitcoin::Transaction, Htlc), Error> {
    let tx = canonical_transaction(raw, 2_000)?;
    let [input] = tx.input.as_slice() else {
        return Err(Error::Config);
    };
    let prevout = input.previous_output;
    if prevout.is_null() || prevout.vout != 0 || input.witness.len() != if refund { 3 } else { 4 } {
        return Err(Error::Config);
    }
    let witness_script = bitcoin::Script::from_bytes(input.witness.last().ok_or(Error::Config)?);
    let mut pushes = witness_script
        .instructions_minimal()
        .filter_map(|instruction| match instruction {
            Ok(bitcoin::script::Instruction::PushBytes(bytes)) => Some(bytes),
            _ => None,
        });
    // The canonical first push is the secret size, followed by the hash and redeem key.
    let hash = pushes.nth(1).ok_or(Error::Config)?.as_bytes();
    let redeem = pushes.next().ok_or(Error::Config)?.as_bytes();
    let lock = pushes.next().ok_or(Error::Config)?.as_bytes();
    let locktime = match lock {
        [a, b, c, d] | [a, b, c, d, 0] => u32::from_le_bytes([*a, *b, *c, *d]),
        _ => return Err(Error::Config),
    };
    let refund_key = pushes.next().ok_or(Error::Config)?.as_bytes();
    let htlc = Htlc::new(
        hash.try_into().map_err(|_| Error::Config)?,
        bitcoin::PublicKey::from_slice(redeem).map_err(|_| Error::Config)?,
        bitcoin::PublicKey::from_slice(refund_key).map_err(|_| Error::Config)?,
        locktime,
    )
    .map_err(|_| Error::Config)?;
    htlc.validate_spend(&tx, refund)
        .map_err(|_| Error::Config)?;
    let signature = input.witness.iter().next().ok_or(Error::Config)?;
    if !bitcoin::ecdsa::Signature::from_slice(signature)
        .is_ok_and(|sig| sig.sighash_type == bitcoin::EcdsaSighashType::All)
    {
        return Err(Error::Config);
    }
    Ok((tx, htlc))
}
