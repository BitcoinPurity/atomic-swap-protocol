use super::{Error, InclusionProof, SignetHeaderPath};
use bitcoin::{Amount, BlockHash, OutPoint, Transaction, TxOut, Txid};

const MAX_SIGNET_ANCESTRY_BLOCKS: usize = 128;
pub const MAX_SIGNET_ANCESTRY_SPENDS: usize = 1024;

/// Proofs in the order of the transactions they cover.
#[derive(Clone, Copy)]
pub struct IsolationInclusion<'a> {
    pub intended: &'a InclusionProof,
    pub opposite: &'a InclusionProof,
    pub ancestry: &'a [InclusionProof],
}

#[derive(Clone, Copy)]
pub struct SignetIndexedIsolationRequest<'a> {
    pub root_height: u64,
    pub root_vout: u32,
    pub intended_coinbase: &'a Transaction,
    pub opposite_coinbase: &'a Transaction,
    pub ancestry: &'a [(u64, u32, &'a Transaction, u32)],
    pub outpoint: OutPoint,
    pub policy: [u64; 5],
    pub inclusion: Option<IsolationInclusion<'a>>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct SignetInputIsolation {
    pub outpoint: OutPoint,
    pub output: TxOut,
    pub root_txid: Txid,
    pub opposite_coinbase_txid: Txid,
    pub intended_root_block: BlockHash,
    pub opposite_root_block: BlockHash,
    pub intended_tip: BlockHash,
    pub opposite_tip: BlockHash,
    pub creation_height: u64,
    pub creation_block: BlockHash,
}

impl SignetHeaderPath {
    pub fn verify_indexed_input_isolation(
        &self,
        opposite: &Self,
        request: SignetIndexedIsolationRequest<'_>,
    ) -> Result<SignetInputIsolation, Error> {
        if request.ancestry.len() > MAX_SIGNET_ANCESTRY_SPENDS {
            return Err(Error::Response);
        }
        if !request.intended_coinbase.is_coinbase() || !request.opposite_coinbase.is_coinbase() {
            return Err(Error::Chain);
        }
        let root = request.root_height;
        self.validate_isolation_policy(opposite, root, request.policy)?;
        let intended_root_block = self.verified_block_hash(root)?;
        let opposite_root_block = opposite.verified_block_hash(root)?;
        let root_txid = request.intended_coinbase.compute_txid();
        let opposite_coinbase_txid = request.opposite_coinbase.compute_txid();
        let prefix = bitcoin::script::Builder::new()
            .push_int(root as i64)
            .into_script();
        if root_txid == opposite_coinbase_txid
            || intended_root_block == opposite_root_block
            || [request.intended_coinbase, request.opposite_coinbase]
                .iter()
                .any(|tx| {
                    !tx.input[0]
                        .script_sig
                        .as_bytes()
                        .starts_with(prefix.as_bytes())
                })
        {
            return Err(Error::Chain);
        }
        let inclusion = request.inclusion;
        if inclusion.is_some_and(|proofs| {
            proofs.ancestry.len() != request.ancestry.len()
                || proofs.intended.position != 0
                || proofs.opposite.position != 0
        }) {
            return Err(Error::Chain);
        }
        self.check_inclusion(
            root,
            request.intended_coinbase,
            inclusion.map(|proofs| proofs.intended),
        )?;
        opposite.check_inclusion(
            root,
            request.opposite_coinbase,
            inclusion.map(|proofs| proofs.opposite),
        )?;

        let mut current = OutPoint::new(root_txid, request.root_vout);
        let mut output = checked_output(request.intended_coinbase, request.root_vout)?;
        let mut previous = (root, 0);
        let mut block_count = 0;
        for (index, &(height, position, transaction, next_vout)) in
            request.ancestry.iter().enumerate()
        {
            let proof = inclusion.map(|proofs| &proofs.ancestry[index]);
            if proof.is_some_and(|proof| proof.position != position) {
                return Err(Error::Chain);
            }
            self.check_inclusion(height, transaction, proof)?;
            if (height, position) <= previous
                || height - root < 100
                || height > self.tip_height()
                || position == 0
                || transaction.is_coinbase()
            {
                return Err(Error::Chain);
            }
            if height != previous.0 {
                block_count += 1;
                if block_count > MAX_SIGNET_ANCESTRY_BLOCKS {
                    return Err(Error::Response);
                }
            }
            (current, output) = follow_output(current, transaction, next_vout)?;
            previous = (height, position);
        }
        if current != request.outpoint {
            return Err(Error::Chain);
        }
        Ok(SignetInputIsolation {
            outpoint: current,
            output,
            root_txid,
            opposite_coinbase_txid,
            intended_root_block,
            opposite_root_block,
            intended_tip: self.tip_hash(),
            opposite_tip: opposite.tip_hash(),
            creation_height: previous.0,
            creation_block: self.verified_block_hash(previous.0)?,
        })
    }

    fn validate_isolation_policy(
        &self,
        opposite: &Self,
        root_height: u64,
        [intended_min_depth, opposite_min_depth, now_utc, intended_age, opposite_age]: [u64; 5],
    ) -> Result<(), Error> {
        let fresh = |path: &Self, max_age: u64| {
            max_age > 0
                && now_utc
                    .checked_sub(path.tip_mtp())
                    .is_some_and(|age| age <= max_age)
        };
        if self.chain == opposite.chain
            || self.network != opposite.network
            || root_height <= self.network.activation_height()
            || intended_min_depth == 0
            || opposite_min_depth == 0
            || !fresh(self, intended_age)
            || !fresh(opposite, opposite_age)
            || root_height > self.tip_height()
            || root_height > opposite.tip_height()
            || self.tip_height() - root_height + 1 < intended_min_depth
            || opposite.tip_height() - root_height + 1 < opposite_min_depth
            || self.tip_height() - root_height + 1 < 100
        {
            return Err(Error::Chain);
        }
        Ok(())
    }
}

fn follow_output(
    current: OutPoint,
    transaction: &Transaction,
    next_vout: u32,
) -> Result<(OutPoint, TxOut), Error> {
    let mut inputs = transaction
        .input
        .iter()
        .filter(|input| input.previous_output == current);
    if inputs.next().is_none() || inputs.next().is_some() {
        return Err(Error::Chain);
    }
    let outpoint = OutPoint::new(transaction.compute_txid(), next_vout);
    Ok((outpoint, checked_output(transaction, next_vout)?))
}

fn checked_output(transaction: &Transaction, vout: u32) -> Result<TxOut, Error> {
    transaction.output.iter().try_fold(0_u64, |sum, output| {
        sum.checked_add(output.value.to_sat())
            .filter(|value| *value <= Amount::MAX_MONEY.to_sat())
            .ok_or(Error::Chain)
    })?;
    transaction
        .output
        .get(vout as usize)
        .cloned()
        .ok_or(Error::Chain)
}
