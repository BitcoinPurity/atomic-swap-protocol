use bitcoin::{
    absolute, opcodes::all::*, script::Builder, transaction, Amount, OutPoint, PublicKey,
    ScriptBuf, Sequence, Transaction, TxIn, TxOut, Witness,
};
use bitcoin::{
    hashes::Hash,
    sighash::{EcdsaSighashType, SighashCache},
};
use serde::{Deserialize, Serialize};
use thiserror::Error;
#[derive(Debug, Error)]
pub enum Error {
    #[error("invalid HTLC or spend intent")]
    Contract,
    #[error("unsafe state transition")]
    State,
    #[error("risk gate failed")]
    Risk,
}
#[derive(Clone)]
pub struct Htlc {
    hash: [u8; 32],
    redeem: PublicKey,
    refund: PublicKey,
    locktime: u32,
}
impl Htlc {
    pub fn new(
        hash: [u8; 32],
        redeem: PublicKey,
        refund: PublicKey,
        locktime: u32,
    ) -> Result<Self, Error> {
        if locktime < 500_000_000 || !redeem.compressed || !refund.compressed || redeem == refund {
            return Err(Error::Contract);
        }
        Ok(Self {
            hash,
            redeem,
            refund,
            locktime,
        })
    }
    pub fn script(&self) -> ScriptBuf {
        Builder::new()
            .push_opcode(OP_IF)
            .push_opcode(OP_SIZE)
            .push_int(32)
            .push_opcode(OP_EQUALVERIFY)
            .push_opcode(OP_SHA256)
            .push_slice(self.hash)
            .push_opcode(OP_EQUALVERIFY)
            .push_key(&self.redeem)
            .push_opcode(OP_CHECKSIG)
            .push_opcode(OP_ELSE)
            .push_int(self.locktime.into())
            .push_opcode(OP_CLTV)
            .push_opcode(OP_DROP)
            .push_key(&self.refund)
            .push_opcode(OP_CHECKSIG)
            .push_opcode(OP_ENDIF)
            .into_script()
    }
    pub fn script_pubkey(&self) -> ScriptBuf {
        self.script().to_p2wsh()
    }
    pub fn refund_available(&self, mtp: u64) -> bool {
        mtp > u64::from(self.locktime)
    }
    pub fn spend(
        &self,
        prevout: OutPoint,
        amount: u64,
        destination: ScriptBuf,
        fee: u64,
        refund: bool,
    ) -> Result<Transaction, Error> {
        if !destination.is_p2wpkh() || fee == 0 || amount <= fee || amount - fee < 546 {
            return Err(Error::Contract);
        }
        Ok(Transaction {
            version: transaction::Version::TWO,
            lock_time: absolute::LockTime::from_consensus(if refund { self.locktime } else { 0 }),
            input: vec![TxIn {
                previous_output: prevout,
                script_sig: ScriptBuf::new(),
                sequence: Sequence::ENABLE_RBF_NO_LOCKTIME,
                witness: Witness::new(),
            }],
            output: vec![TxOut {
                value: Amount::from_sat(amount - fee),
                script_pubkey: destination,
            }],
        })
    }
    pub fn sighash(&self, tx: &Transaction, amount: u64) -> Result<[u8; 32], Error> {
        SighashCache::new(tx)
            .p2wsh_signature_hash(
                0,
                &self.script(),
                Amount::from_sat(amount),
                EcdsaSighashType::All,
            )
            .map(|h| h.to_byte_array())
            .map_err(|_| Error::Contract)
    }
    pub fn validate_spend(&self, tx: &Transaction, refund: bool) -> Result<(), Error> {
        if tx.version != transaction::Version::TWO
            || tx.input.len() != 1
            || tx.output.len() != 1
            || !tx.output[0].script_pubkey.is_p2wpkh()
            || !tx.input[0].script_sig.is_empty()
            || tx.input[0].sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || tx.lock_time.to_consensus_u32() != (if refund { self.locktime } else { 0 })
        {
            return Err(Error::Contract);
        }
        let witness = &tx.input[0].witness;
        if !witness.is_empty() {
            let items: Vec<_> = witness.iter().collect();
            if items.len() != (if refund { 3 } else { 4 })
                || items.last().copied() != Some(self.script().as_bytes())
            {
                return Err(Error::Contract);
            }
            if refund {
                if !items[1].is_empty() {
                    return Err(Error::Contract);
                }
            } else {
                if items[1].len() != 32
                    || items[2] != [1]
                    || bitcoin::hashes::sha256::Hash::hash(items[1]).to_byte_array() != self.hash
                {
                    return Err(Error::Contract);
                }
            }
        }
        Ok(())
    }

    /// Learns a public hash preimage from the bound input, without validating settlement.
    pub fn public_preimage(&self, tx: &Transaction, prevout: OutPoint) -> Result<[u8; 32], Error> {
        let mut inputs = tx
            .input
            .iter()
            .filter(|input| input.previous_output == prevout);
        let input = inputs.next().ok_or(Error::Contract)?;
        if inputs.next().is_some() {
            return Err(Error::Contract);
        }
        let bytes = input
            .witness
            .iter()
            .find(|item| {
                item.len() == 32
                    && bitcoin::hashes::sha256::Hash::hash(item).to_byte_array() == self.hash
            })
            .ok_or(Error::Contract)?;
        let mut secret = [0; 32];
        secret.copy_from_slice(bytes);
        Ok(secret)
    }

    /// Classifies a spend of `prevout` by its witness path: `false` for the
    /// redeem branch, `true` for the refund branch. Unlike
    /// `verify_signed_spend` it accepts any transaction shape the script
    /// allows. A redeem is recognised by its preimage, which authenticates
    /// itself against the hash; a refund must carry a valid refund-key
    /// signature over the actual input.
    pub fn spend_branch(
        &self,
        tx: &Transaction,
        prevout: OutPoint,
        output: &TxOut,
    ) -> Result<bool, Error> {
        if output.script_pubkey != self.script_pubkey() {
            return Err(Error::Contract);
        }
        let mut inputs = tx
            .input
            .iter()
            .enumerate()
            .filter(|(_, input)| input.previous_output == prevout);
        let (index, input) = inputs.next().ok_or(Error::Contract)?;
        if inputs.next().is_some() || input.witness.last() != Some(self.script().as_bytes()) {
            return Err(Error::Contract);
        }
        if self.public_preimage(tx, prevout).is_ok() {
            return Ok(false);
        }
        let items: Vec<_> = input.witness.iter().collect();
        if items.len() != 3 || !items[1].is_empty() {
            return Err(Error::Contract);
        }
        let signature =
            bitcoin::ecdsa::Signature::from_slice(items[0]).map_err(|_| Error::Contract)?;
        let digest = SighashCache::new(tx)
            .p2wsh_signature_hash(index, &self.script(), output.value, signature.sighash_type)
            .map_err(|_| Error::Contract)?;
        bitcoin::secp256k1::Secp256k1::verification_only()
            .verify_ecdsa(
                &bitcoin::secp256k1::Message::from_digest(digest.to_byte_array()),
                &signature.signature,
                &self.refund.inner,
            )
            .map_err(|_| Error::Contract)?;
        Ok(true)
    }

    pub fn verify_signed_spend(
        &self,
        tx: &Transaction,
        prevout: OutPoint,
        output: &TxOut,
        refund: bool,
    ) -> Result<(), Error> {
        self.validate_spend(tx, refund)?;
        if tx.input[0].previous_output != prevout
            || output.script_pubkey != self.script_pubkey()
            || output.value.to_sat() <= tx.output[0].value.to_sat()
            || tx.output[0].value.to_sat() < 546
        {
            return Err(Error::Contract);
        }
        let signature = tx.input[0]
            .witness
            .iter()
            .next()
            .ok_or(Error::Contract)
            .and_then(|bytes| {
                bitcoin::ecdsa::Signature::from_slice(bytes).map_err(|_| Error::Contract)
            })?;
        if signature.sighash_type != EcdsaSighashType::All {
            return Err(Error::Contract);
        }
        let digest = self.sighash(tx, output.value.to_sat())?;
        let pubkey = if refund { &self.refund } else { &self.redeem };
        bitcoin::secp256k1::Secp256k1::verification_only()
            .verify_ecdsa(
                &bitcoin::secp256k1::Message::from_digest(digest),
                &signature.signature,
                &pubkey.inner,
            )
            .map_err(|_| Error::Contract)
    }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum Role {
    Initiator,
    Participant,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TradeState {
    pub role: Role,
    pub ready_sent: bool,
    pub peer_ready: bool,
    pub watch_installed: bool,
    pub funding_released: bool,
    pub secret_exposure_possible: bool,
    pub settled: bool,
    pub recovery_only: bool,
}
#[derive(Clone, Debug)]
pub struct Gate {
    pub first_confirmed: bool,
    pub second_confirmed: bool,
    pub first_unspent: bool,
    pub second_unspent: bool,
    pub now: u64,
    pub latest_reveal: u64,
    pub observed_at: u64,
    pub max_age: u64,
    pub remaining_budget_ok: bool,
}
impl Gate {
    pub fn evaluate(&self) -> Result<(), Error> {
        if !self.first_confirmed
            || !self.second_confirmed
            || !self.first_unspent
            || !self.second_unspent
            || !self.remaining_budget_ok
            || self.now >= self.latest_reveal
            || self.observed_at > self.now
            || self.now - self.observed_at > self.max_age
        {
            return Err(Error::Risk);
        }
        Ok(())
    }
}
impl TradeState {
    pub fn new(role: Role) -> Self {
        Self {
            role,
            ready_sent: false,
            peer_ready: false,
            watch_installed: false,
            funding_released: false,
            secret_exposure_possible: false,
            settled: false,
            recovery_only: false,
        }
    }
    pub fn ready(&mut self, watch_installed: bool) -> Result<(), Error> {
        if !watch_installed || self.recovery_only {
            return Err(Error::State);
        }
        self.watch_installed = true;
        self.ready_sent = true;
        Ok(())
    }
    pub fn can_fund(&self, now: u64, deadline: u64) -> Result<(), Error> {
        if !self.ready_sent
            || !self.peer_ready
            || !self.watch_installed
            || self.recovery_only
            || now >= deadline
        {
            return Err(Error::State);
        }
        Ok(())
    }
    pub fn mark_exposure(&mut self, gate: &Gate) -> Result<(), Error> {
        if self.role != Role::Initiator || self.recovery_only || !self.funding_released {
            return Err(Error::State);
        }
        gate.evaluate()?;
        self.secret_exposure_possible = true;
        Ok(())
    }
    pub fn reorg(&mut self) {
        self.settled = false;
        self.recovery_only = true;
    }
    pub fn abort(&mut self) {
        self.recovery_only = true;
    }
    pub fn release_on_abort(&self) -> Result<(), Error> {
        if self.funding_released || self.secret_exposure_possible || self.ready_sent {
            return Err(Error::State);
        }
        Ok(())
    }
}

/// Locally approved intent. Never derive this authorization from an untrusted SignRequest.
pub struct SpendIntent<'a> {
    pub contract: &'a Htlc,
    pub prevout: OutPoint,
    pub amount: u64,
    pub destination: ScriptBuf,
    pub fee_cap: u64,
    pub min_net_amount: u64,
    pub refund: bool,
}
/// No preimage is part of a signing request; all witness data must be empty.
pub struct SignRequest {
    pub unsigned_tx: Transaction,
}
pub fn sign_htlc_spend(
    intent: &SpendIntent<'_>,
    request: &SignRequest,
    key: &[u8; 32],
) -> Result<bitcoin::ecdsa::Signature, Error> {
    let (hash, expected) = validate_htlc_sign_request(intent, request)?;
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let key = bitcoin::secp256k1::SecretKey::from_slice(key).map_err(|_| Error::Contract)?;
    if bitcoin::secp256k1::PublicKey::from_secret_key(&secp, &key) != expected {
        return Err(Error::Contract);
    }
    Ok(bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
        &bitcoin::secp256k1::Message::from_digest(hash),
        &key,
    )))
}

/// Sends the complete secret-free intent to a user-controlled signer only after
/// local template validation, then verifies its signature before accepting it.
/// External signers must independently check the intent and request.
pub fn sign_htlc_spend_with<F>(
    intent: &SpendIntent<'_>,
    request: &SignRequest,
    signer: F,
) -> Result<bitcoin::ecdsa::Signature, Error>
where
    F: FnOnce(&SpendIntent<'_>, &SignRequest) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let (hash, expected) = validate_htlc_sign_request(intent, request)?;
    let signature = signer(intent, request)?;
    if signature.sighash_type != EcdsaSighashType::All {
        return Err(Error::Contract);
    }
    let mut normalized = signature.signature;
    normalized.normalize_s();
    if normalized != signature.signature {
        return Err(Error::Contract);
    }
    bitcoin::secp256k1::Secp256k1::verification_only()
        .verify_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(hash),
            &signature.signature,
            &expected,
        )
        .map_err(|_| Error::Contract)?;
    Ok(signature)
}

fn validate_htlc_sign_request(
    intent: &SpendIntent<'_>,
    request: &SignRequest,
) -> Result<([u8; 32], bitcoin::secp256k1::PublicKey), Error> {
    let tx = &request.unsigned_tx;
    if tx.input.iter().any(|i| !i.witness.is_empty()) || tx.output.len() != 1 {
        return Err(Error::Contract);
    }
    let net = tx.output[0].value.to_sat();
    let fee = intent.amount.checked_sub(net).ok_or(Error::Contract)?;
    if fee > intent.fee_cap || net < intent.min_net_amount {
        return Err(Error::Contract);
    }
    let rebuilt = intent.contract.spend(
        intent.prevout,
        intent.amount,
        intent.destination.clone(),
        fee,
        intent.refund,
    )?;
    if rebuilt != *tx {
        return Err(Error::Contract);
    }
    let expected = if intent.refund {
        intent.contract.refund
    } else {
        intent.contract.redeem
    };
    let hash = intent.contract.sighash(tx, intent.amount)?;
    Ok((hash, expected.inner))
}

/// Locally authorized recovery intent; the caller must establish termination and unconfirmed funding.
pub struct CancelIntent<'a> {
    pub funding: &'a Transaction,
    pub prevouts: &'a [TxOut],
    pub return_script: ScriptBuf,
    pub min_fee_increment: u64,
    pub fee_cap: u64,
}
/// An unsigned cancellation has no secret or witness data.
pub struct CancelSignRequest {
    pub unsigned_tx: Transaction,
}
pub fn sign_funding_cancel(
    intent: &CancelIntent<'_>,
    request: &CancelSignRequest,
    keys: &[[u8; 32]],
) -> Result<Vec<bitcoin::ecdsa::Signature>, Error> {
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let pubkeys = keys
        .iter()
        .map(|key| {
            let secret =
                bitcoin::secp256k1::SecretKey::from_slice(key).map_err(|_| Error::Contract)?;
            Ok(PublicKey::new(secret.public_key(&secp)))
        })
        .collect::<Result<Vec<_>, Error>>()?;
    sign_funding_cancel_with(intent, request, &pubkeys, |intent, request| {
        keys.iter()
            .zip(intent.prevouts)
            .enumerate()
            .map(|(index, (key, prevout))| {
                let secret =
                    bitcoin::secp256k1::SecretKey::from_slice(key).map_err(|_| Error::Contract)?;
                let hash = SighashCache::new(&request.unsigned_tx)
                    .p2wpkh_signature_hash(
                        index,
                        &prevout.script_pubkey,
                        prevout.value,
                        EcdsaSighashType::All,
                    )
                    .map_err(|_| Error::Contract)?;
                Ok(bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
                    &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
                    &secret,
                )))
            })
            .collect()
    })
}

/// Validates the full owner-return template before calling a signer, then
/// checks every SIGHASH_ALL low-S signature against the committed input key.
pub fn sign_funding_cancel_with<F>(
    intent: &CancelIntent<'_>,
    request: &CancelSignRequest,
    pubkeys: &[PublicKey],
    signer: F,
) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>
where
    F: FnOnce(
        &CancelIntent<'_>,
        &CancelSignRequest,
    ) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>,
{
    let hashes = funding_cancel_sighashes(intent, request, pubkeys)?;
    let signatures = signer(intent, request)?;
    if signatures.len() != pubkeys.len() {
        return Err(Error::Contract);
    }
    let secp = bitcoin::secp256k1::Secp256k1::verification_only();
    for ((signature, pubkey), hash) in signatures.iter().zip(pubkeys).zip(hashes) {
        let mut normalized = signature.signature;
        normalized.normalize_s();
        if signature.sighash_type != EcdsaSighashType::All || normalized != signature.signature {
            return Err(Error::Contract);
        }
        secp.verify_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(hash),
            &signature.signature,
            &pubkey.inner,
        )
        .map_err(|_| Error::Contract)?;
    }
    Ok(signatures)
}

pub fn funding_cancel_sighashes(
    intent: &CancelIntent<'_>,
    request: &CancelSignRequest,
    pubkeys: &[PublicKey],
) -> Result<Vec<[u8; 32]>, Error> {
    let funding = intent.funding;
    let tx = &request.unsigned_tx;
    if funding.version != transaction::Version::TWO
        || funding.lock_time != absolute::LockTime::ZERO
        || funding.input.is_empty()
        || funding.input.len() != intent.prevouts.len()
        || pubkeys.len() != intent.prevouts.len()
        || !intent.return_script.is_p2wpkh()
        || intent.min_fee_increment == 0
        || tx.version != transaction::Version::TWO
        || tx.lock_time != absolute::LockTime::ZERO
        || tx.input.len() != funding.input.len()
        || tx.output.len() != 1
        || tx.output[0].script_pubkey != intent.return_script
        || tx.output[0].value.to_sat() < 546
    {
        return Err(Error::Contract);
    }
    let mut seen = std::collections::BTreeSet::new();
    for ((original, proposed), prevout) in funding.input.iter().zip(&tx.input).zip(intent.prevouts)
    {
        if !seen.insert(original.previous_output)
            || original.previous_output != proposed.previous_output
            || !original.script_sig.is_empty()
            || original.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
            || !prevout.script_pubkey.is_p2wpkh()
            || !proposed.script_sig.is_empty()
            || !proposed.witness.is_empty()
            || proposed.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
        {
            return Err(Error::Contract);
        }
    }
    let total_in = intent
        .prevouts
        .iter()
        .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
        .ok_or(Error::Contract)?;
    let funding_out = funding
        .output
        .iter()
        .try_fold(0u64, |sum, output| sum.checked_add(output.value.to_sat()))
        .ok_or(Error::Contract)?;
    let funding_fee = total_in.checked_sub(funding_out).ok_or(Error::Contract)?;
    let cancel_fee = total_in
        .checked_sub(tx.output[0].value.to_sat())
        .ok_or(Error::Contract)?;
    if cancel_fee > intent.fee_cap
        || cancel_fee
            < funding_fee
                .checked_add(intent.min_fee_increment)
                .ok_or(Error::Contract)?
    {
        return Err(Error::Contract);
    }
    let mut owns_return = false;
    for (pubkey, prevout) in pubkeys.iter().zip(intent.prevouts) {
        if !pubkey.compressed {
            return Err(Error::Contract);
        }
        let owned_script =
            ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().map_err(|_| Error::Contract)?);
        if owned_script != prevout.script_pubkey {
            return Err(Error::Contract);
        }
        owns_return |= owned_script == intent.return_script;
    }
    if !owns_return {
        return Err(Error::Contract);
    }
    intent
        .prevouts
        .iter()
        .enumerate()
        .map(|(index, prevout)| {
            SighashCache::new(tx)
                .p2wpkh_signature_hash(
                    index,
                    &prevout.script_pubkey,
                    prevout.value,
                    EcdsaSighashType::All,
                )
                .map(|hash| hash.to_byte_array())
                .map_err(|_| Error::Contract)
        })
        .collect()
}

/// Locally authorized fee bump for the frozen funding transaction's owned change.
pub struct CpfpIntent<'a> {
    pub funding: &'a Transaction,
    pub change_vout: u32,
    pub fee_cap: u64,
    pub min_net_amount: u64,
}
/// Unsigned CPFP child; no witness data may be supplied by a requester.
pub struct CpfpSignRequest {
    pub unsigned_tx: Transaction,
}
pub fn sign_cpfp(
    intent: &CpfpIntent<'_>,
    request: &CpfpSignRequest,
    key: &[u8; 32],
) -> Result<bitcoin::ecdsa::Signature, Error> {
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let secret = bitcoin::secp256k1::SecretKey::from_slice(key).map_err(|_| Error::Contract)?;
    let pubkey = PublicKey::new(secret.public_key(&secp));
    sign_cpfp_with(intent, request, &pubkey, |intent, request| {
        let change = &intent.funding.output[intent.change_vout as usize];
        let hash = SighashCache::new(&request.unsigned_tx)
            .p2wpkh_signature_hash(
                0,
                &change.script_pubkey,
                change.value,
                EcdsaSighashType::All,
            )
            .map_err(|_| Error::Contract)?;
        Ok(bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
            &secret,
        )))
    })
}

pub fn sign_cpfp_with<F>(
    intent: &CpfpIntent<'_>,
    request: &CpfpSignRequest,
    pubkey: &PublicKey,
    signer: F,
) -> Result<bitcoin::ecdsa::Signature, Error>
where
    F: FnOnce(&CpfpIntent<'_>, &CpfpSignRequest) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let hash = cpfp_sighash(intent, request, pubkey)?;
    let signature = signer(intent, request)?;
    let mut normalized = signature.signature;
    normalized.normalize_s();
    if signature.sighash_type != EcdsaSighashType::All || normalized != signature.signature {
        return Err(Error::Contract);
    }
    bitcoin::secp256k1::Secp256k1::verification_only()
        .verify_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(hash),
            &signature.signature,
            &pubkey.inner,
        )
        .map_err(|_| Error::Contract)?;
    Ok(signature)
}

pub fn cpfp_sighash(
    intent: &CpfpIntent<'_>,
    request: &CpfpSignRequest,
    pubkey: &PublicKey,
) -> Result<[u8; 32], Error> {
    let funding = intent.funding;
    let change = funding
        .output
        .get(intent.change_vout as usize)
        .ok_or(Error::Contract)?;
    let other = funding
        .output
        .get(
            1usize
                .checked_sub(intent.change_vout as usize)
                .ok_or(Error::Contract)?,
        )
        .ok_or(Error::Contract)?;
    let tx = &request.unsigned_tx;
    if funding.version != transaction::Version::TWO
        || funding.lock_time != absolute::LockTime::ZERO
        || funding.input.is_empty()
        || funding.output.len() != 2
        || funding.input.iter().any(|input| {
            !input.script_sig.is_empty() || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
        })
        || !other.script_pubkey.is_p2wsh()
        || !change.script_pubkey.is_p2wpkh()
        || tx.version != transaction::Version::TWO
        || tx.lock_time != absolute::LockTime::ZERO
        || tx.input.len() != 1
        || tx.output.len() != 1
        || tx.input[0].previous_output != OutPoint::new(funding.compute_txid(), intent.change_vout)
        || !tx.input[0].script_sig.is_empty()
        || !tx.input[0].witness.is_empty()
        || tx.input[0].sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
        || tx.output[0].script_pubkey != change.script_pubkey
    {
        return Err(Error::Contract);
    }
    let net = tx.output[0].value.to_sat();
    let fee = change
        .value
        .to_sat()
        .checked_sub(net)
        .ok_or(Error::Contract)?;
    if fee == 0 || fee > intent.fee_cap || net < intent.min_net_amount.max(546) {
        return Err(Error::Contract);
    }
    if !pubkey.compressed {
        return Err(Error::Contract);
    }
    if ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().map_err(|_| Error::Contract)?)
        != change.script_pubkey
    {
        return Err(Error::Contract);
    }
    let hash = SighashCache::new(tx)
        .p2wpkh_signature_hash(
            0,
            &change.script_pubkey,
            change.value,
            EcdsaSighashType::All,
        )
        .map_err(|_| Error::Contract)?;
    Ok(hash.to_byte_array())
}

/// Prevouts and ownership of change must be verified by the caller's chain/wallet adapter.
pub fn validate_funding(
    tx: &Transaction,
    prevouts: &[TxOut],
    contract: &Htlc,
    amount: u64,
    owned_change: &ScriptBuf,
    cpfp_reserve: u64,
    fee_cap: u64,
) -> Result<u32, Error> {
    if tx.version != transaction::Version::TWO
        || tx.lock_time != absolute::LockTime::ZERO
        || tx.input.is_empty()
        || tx.input.len() != prevouts.len()
        || tx.output.len() != 2
        || !owned_change.is_p2wpkh()
        || amount < 546
        || cpfp_reserve.checked_add(546).is_none()
    {
        return Err(Error::Contract);
    }
    let mut seen = std::collections::BTreeSet::new();
    for (input, prev) in tx.input.iter().zip(prevouts) {
        if !seen.insert(input.previous_output)
            || !input.script_sig.is_empty()
            || !prev.script_pubkey.is_p2wpkh()
            || input.sequence != Sequence::ENABLE_RBF_NO_LOCKTIME
        {
            return Err(Error::Contract);
        }
    }
    let mut htlc = None;
    let mut change = false;
    for (i, out) in tx.output.iter().enumerate() {
        if out.script_pubkey == contract.script_pubkey() && out.value.to_sat() == amount {
            if htlc.replace(i as u32).is_some() {
                return Err(Error::Contract);
            }
        } else if out.script_pubkey == *owned_change && out.value.to_sat() >= cpfp_reserve + 546 {
            change = true;
        } else {
            return Err(Error::Contract);
        }
    }
    let total_in = prevouts
        .iter()
        .try_fold(0u64, |a, o| a.checked_add(o.value.to_sat()))
        .ok_or(Error::Contract)?;
    let total_out = tx
        .output
        .iter()
        .try_fold(0u64, |a, o| a.checked_add(o.value.to_sat()))
        .ok_or(Error::Contract)?;
    let fee = total_in.checked_sub(total_out).ok_or(Error::Contract)?;
    if !change || fee == 0 || fee > fee_cap {
        return Err(Error::Contract);
    }
    htlc.ok_or(Error::Contract)
}

/// Locally approved funding intent; agreement, READY and isolation checks precede this boundary.
pub struct FundingIntent<'a> {
    pub contract: &'a Htlc,
    pub amount: u64,
    pub prevouts: &'a [TxOut],
    pub owned_change: ScriptBuf,
    pub cpfp_reserve: u64,
    pub fee_cap: u64,
}
/// Unsigned funding transaction; callers cannot supply witness signatures.
pub struct FundingSignRequest {
    pub unsigned_tx: Transaction,
}
pub fn sign_funding(
    intent: &FundingIntent<'_>,
    request: &FundingSignRequest,
    input_keys: &[[u8; 32]],
    change_key: &[u8; 32],
) -> Result<Vec<bitcoin::ecdsa::Signature>, Error> {
    let secp = bitcoin::secp256k1::Secp256k1::new();
    let pubkey = |bytes: &[u8; 32]| {
        let secret =
            bitcoin::secp256k1::SecretKey::from_slice(bytes).map_err(|_| Error::Contract)?;
        Ok(PublicKey::new(
            bitcoin::secp256k1::PublicKey::from_secret_key(&secp, &secret),
        ))
    };
    let input_pubkeys = input_keys
        .iter()
        .map(pubkey)
        .collect::<Result<Vec<_>, _>>()?;
    let change_pubkey = pubkey(change_key)?;
    sign_funding_with(
        intent,
        request,
        &input_pubkeys,
        change_pubkey,
        |checked, unsigned, index| {
            let secret = bitcoin::secp256k1::SecretKey::from_slice(&input_keys[index])
                .map_err(|_| Error::Contract)?;
            let prevout = &checked.prevouts[index];
            let hash = SighashCache::new(&unsigned.unsigned_tx)
                .p2wpkh_signature_hash(
                    index,
                    &prevout.script_pubkey,
                    prevout.value,
                    EcdsaSighashType::All,
                )
                .map_err(|_| Error::Contract)?;
            Ok(bitcoin::ecdsa::Signature::sighash_all(secp.sign_ecdsa(
                &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
                &secret,
            )))
        },
    )
}

/// Validates the complete funding template before invoking an external signer,
/// then verifies each returned signature against the corresponding native P2WPKH input.
/// The signer receives no swap preimage and must independently approve the intent.
pub fn sign_funding_with<F>(
    intent: &FundingIntent<'_>,
    request: &FundingSignRequest,
    input_pubkeys: &[PublicKey],
    change_pubkey: PublicKey,
    mut signer: F,
) -> Result<Vec<bitcoin::ecdsa::Signature>, Error>
where
    F: FnMut(
        &FundingIntent<'_>,
        &FundingSignRequest,
        usize,
    ) -> Result<bitcoin::ecdsa::Signature, Error>,
{
    let tx = &request.unsigned_tx;
    if input_pubkeys.len() != intent.prevouts.len()
        || tx.input.iter().any(|input| !input.witness.is_empty())
    {
        return Err(Error::Contract);
    }
    validate_funding(
        tx,
        intent.prevouts,
        intent.contract,
        intent.amount,
        &intent.owned_change,
        intent.cpfp_reserve,
        intent.fee_cap,
    )?;
    if ScriptBuf::new_p2wpkh(&change_pubkey.wpubkey_hash().map_err(|_| Error::Contract)?)
        != intent.owned_change
    {
        return Err(Error::Contract);
    }
    for (pubkey, prevout) in input_pubkeys.iter().zip(intent.prevouts) {
        if ScriptBuf::new_p2wpkh(&pubkey.wpubkey_hash().map_err(|_| Error::Contract)?)
            != prevout.script_pubkey
        {
            return Err(Error::Contract);
        }
    }
    let secp = bitcoin::secp256k1::Secp256k1::verification_only();
    let mut signatures = Vec::with_capacity(input_pubkeys.len());
    for (index, (pubkey, prevout)) in input_pubkeys.iter().zip(intent.prevouts).enumerate() {
        let hash = SighashCache::new(tx)
            .p2wpkh_signature_hash(
                index,
                &prevout.script_pubkey,
                prevout.value,
                EcdsaSighashType::All,
            )
            .map_err(|_| Error::Contract)?;
        let signature = signer(intent, request, index)?;
        if signature.sighash_type != EcdsaSighashType::All {
            return Err(Error::Contract);
        }
        let mut normalized = signature.signature;
        normalized.normalize_s();
        if normalized != signature.signature {
            return Err(Error::Contract);
        }
        secp.verify_ecdsa(
            &bitcoin::secp256k1::Message::from_digest(hash.to_byte_array()),
            &signature.signature,
            &pubkey.inner,
        )
        .map_err(|_| Error::Contract)?;
        signatures.push(signature);
    }
    Ok(signatures)
}

mod risk;
pub use risk::{
    check_signed_reveal_chain_risk, evaluate_cancellation, evaluate_reveal, evaluate_settlement,
    CancellationEvidence, CancellationPolicy, CancellationReview, ChainEvidence, ChainRisk,
    RevealEvidence, RevealPolicy, SettlementChainEvidence, SettlementChainRisk, SettlementOutcome,
    SettlementPolicy, SettlementReview,
};
mod agreement;
pub use agreement::{
    validate_agreement, validate_signed_agreement, AgreementApproval, ApprovedAssetLimits,
    ObservedChainCapabilities, ReadyPair, SignedAgreement, ValidatedAgreement, ValidatedLeg,
};

mod recovery_keys;
pub use recovery_keys::{recovery_key_commitment, RecoveryKeyProof};
