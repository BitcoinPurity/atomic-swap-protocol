use bitcoin::Transaction;
use purity_chain_backends::{
    CheckedFundingInputs, ElectrumBackend, FundingInputLocator, FundingInputPolicy,
};

pub fn checked_coinbase_inputs(
    funding: &Transaction,
    intended: &ElectrumBackend,
    opposite: &ElectrumBackend,
    policy: &FundingInputPolicy<'_>,
) -> Result<CheckedFundingInputs, Box<dyn std::error::Error>> {
    let [input] = funding.input.as_slice() else {
        return Err("fixture candidate requires one coinbase input".into());
    };
    let point = input.previous_output;
    if point.vout != 0 {
        return Err("fixture candidate must spend coinbase output zero".into());
    }
    let locator = FundingInputLocator {
        outpoint: point,
        root_txid: point.txid,
        root_height: 1,
        root_vout: 0,
        intended_root_block: policy
            .intended_path
            .block_hash_at(1)
            .ok_or("intended coinbase position")?,
        opposite_root_block: policy
            .opposite_path
            .block_hash_at(1)
            .ok_or("opposite coinbase position")?,
        steps: vec![],
    };
    Ok(intended.recheck_regtest_funding_inputs(opposite, funding, &[locator], policy)?)
}
