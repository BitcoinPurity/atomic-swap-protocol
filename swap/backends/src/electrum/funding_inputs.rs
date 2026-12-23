use super::ElectrumBackend;
use crate::{
    check_regtest_funding_inputs, CheckedFundingInputs, Error, FundingInputLocator,
    FundingInputPolicy, RegtestIsolatedInput, UtxoAvailability, UtxoObservation,
};
use bitcoin::{script::Builder, OutPoint, Transaction};
use std::{
    collections::{BTreeSet, HashSet},
    time::{SystemTime, UNIX_EPOCH},
};

impl ElectrumBackend {
    /// Rechecks frozen input locations using the two selected Electrum indexes.
    pub fn recheck_regtest_funding_inputs(
        &self,
        opposite: &Self,
        funding: &Transaction,
        locators: &[FundingInputLocator],
        policy: &FundingInputPolicy<'_>,
    ) -> Result<CheckedFundingInputs, Error> {
        if self.profile.chain() == opposite.profile.chain()
            || !(1..=16).contains(&funding.input.len())
            || funding.input.len() != locators.len()
            || policy.min_root_depth == 0
            || policy.max_age_seconds == 0
            || locators.iter().zip(&funding.input).any(|(locator, input)| {
                locator.outpoint != input.previous_output
                    || locator.steps.len() > 128
                    || locator.root_height <= policy.min_root_height
            })
        {
            return Err(Error::Chain);
        }
        let root_heights: BTreeSet<_> =
            locators.iter().map(|locator| locator.root_height).collect();
        let mut own_heights = root_heights.clone();
        own_heights.extend(
            locators
                .iter()
                .flat_map(|locator| locator.steps.iter().map(|step| step.height)),
        );
        let mut own = self.connect()?;
        let mut other = opposite.connect()?;
        let own_path = self.read_path(&mut own, &own_heights.into_iter().collect::<Vec<_>>())?;
        let other_path =
            opposite.read_path(&mut other, &root_heights.into_iter().collect::<Vec<_>>())?;
        let own_tip = own_path.tip_observation();
        let other_tip = other_path.tip_observation();
        for (expected, actual) in [
            (policy.intended_path.tip_observation(), own_tip),
            (policy.opposite_path.tip_observation(), other_tip),
        ] {
            if !expected.same_chain_state(actual) {
                return Err(Error::Chain);
            }
        }
        let mut proofs = Vec::with_capacity(locators.len());
        let mut remaining_bytes = 16_000_000;
        for locator in locators {
            let height = locator.root_height;
            if own_path.block_hash_at(height) != Some(locator.intended_root_block)
                || other_path.block_hash_at(height) != Some(locator.opposite_root_block)
                || locator.intended_root_block == locator.opposite_root_block
                || [own_tip, other_tip]
                    .iter()
                    .any(|tip| tip.height - height + 1 < policy.min_root_depth)
            {
                return Err(Error::Chain);
            }
            let root = own.coinbase(height, &mut remaining_bytes)?;
            let other_root = other.coinbase(height, &mut remaining_bytes)?;
            let root_id = root.compute_txid();
            let prefix = Builder::new().push_int(height as i64).into_script();
            if root_id != locator.root_txid
                || other_root.compute_txid() == root_id
                || [&root, &other_root].iter().any(|tx| {
                    !tx.input[0]
                        .script_sig
                        .as_bytes()
                        .starts_with(prefix.as_bytes())
                })
            {
                return Err(Error::Chain);
            }
            let mut point = OutPoint::new(root_id, locator.root_vout);
            let mut output = root
                .output
                .get(locator.root_vout as usize)
                .ok_or(Error::Chain)?
                .clone();
            let mut last_height = height;
            let mut seen = HashSet::from([root_id]);
            for step in &locator.steps {
                if step.height < last_height
                    || step.height - height < 100
                    || own_path.block_hash_at(step.height) != Some(step.block_hash)
                    || !seen.insert(step.txid)
                    || !own
                        .history(&output.script_pubkey, own_tip.height)?
                        .contains(&(step.txid, step.height as i64))
                {
                    return Err(Error::Chain);
                }
                let tx = own.transaction(step.txid, &mut remaining_bytes)?;
                if !tx.input.iter().any(|input| input.previous_output == point) {
                    return Err(Error::Chain);
                }
                output = tx
                    .output
                    .get(step.next_output_vout as usize)
                    .ok_or(Error::Chain)?
                    .clone();
                point = OutPoint::new(step.txid, step.next_output_vout);
                last_height = step.height;
            }
            if point != locator.outpoint
                || own_tip.height - height + 1 < 100
                || !output.script_pubkey.is_p2wpkh()
            {
                return Err(Error::Chain);
            }
            proofs.push(RegtestIsolatedInput::from_indexed(
                locator,
                output,
                &own_path,
                &other_path,
            )?);
        }
        let mut observations = Vec::with_capacity(proofs.len());
        for proof in &proofs {
            let outpoint = proof.outpoint();
            let output = proof.output();
            let locator = proof.recovery_locator();
            let height = locator
                .steps
                .last()
                .map_or(locator.root_height, |step| step.height);
            if super::unspent_entry(
                &own.unspent(&output.script_pubkey, own_tip.height)?,
                outpoint,
            ) != Some((height as i64, output.value.to_sat()))
            {
                return Err(Error::Chain);
            }
            observations.push(UtxoObservation {
                outpoint,
                amount_sat: output.value.to_sat(),
                script_pubkey: output.script_pubkey.clone(),
                availability: UtxoAvailability::Unspent,
                tip: own_tip.clone(),
            });
        }
        for (session, tip) in [(&mut own, own_tip), (&mut other, other_tip)] {
            let (height, header) = session.tip()?;
            if height != tip.height || header.block_hash().to_string() != tip.tip_hash {
                return Err(Error::Chain);
            }
        }
        let now_utc = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Error::Response)?
            .as_secs();
        check_regtest_funding_inputs(
            funding,
            &observations,
            &proofs,
            &FundingInputPolicy { now_utc, ..*policy },
        )
    }
}
