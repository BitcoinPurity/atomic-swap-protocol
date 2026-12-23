use crate::{Error, Role, SignedAgreement};
use bitcoin::{
    secp256k1::{ecdsa, schnorr, Message, Secp256k1, XOnlyPublicKey},
    PublicKey,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::str::FromStr;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct RecoveryKeyProof {
    pub identity_signature: String,
    pub first_signature: String,
    pub second_signature: String,
}

pub fn recovery_key_commitment(agreement: &SignedAgreement, role: Role) -> Value {
    let terms = agreement.validated().terms();
    let initiator = role == Role::Initiator;
    let maker = (terms["initiator_party"] == "maker") == initiator;
    json!({
        "identity_pubkey": terms[if maker { "maker_pubkey" } else { "taker_pubkey" }],
        "first_pubkey": terms["first"][if initiator { "refund_pubkey" } else { "redeem_pubkey" }],
        "second_pubkey": terms["second"][if initiator { "redeem_pubkey" } else { "refund_pubkey" }]
    })
}

impl RecoveryKeyProof {
    pub fn verify(&self, context: &str, keys: &Value) -> Result<(), Error> {
        let proof = self;
        let hash: [u8; 32] = hex::decode(context)
            .map_err(|_| Error::State)?
            .try_into()
            .map_err(|_| Error::State)?;
        let message = Message::from_digest(hash);
        let secp = Secp256k1::verification_only();
        let identity =
            XOnlyPublicKey::from_str(keys["identity_pubkey"].as_str().ok_or(Error::State)?)
                .map_err(|_| Error::State)?;
        let signature =
            schnorr::Signature::from_str(&proof.identity_signature).map_err(|_| Error::State)?;
        if signature.to_string() != proof.identity_signature {
            return Err(Error::State);
        }
        secp.verify_schnorr(&signature, &message, &identity)
            .map_err(|_| Error::State)?;
        for (field, encoded) in [
            ("first_pubkey", &proof.first_signature),
            ("second_pubkey", &proof.second_signature),
        ] {
            let public = PublicKey::from_str(keys[field].as_str().ok_or(Error::State)?)
                .map_err(|_| Error::State)?;
            let signature = ecdsa::Signature::from_str(encoded).map_err(|_| Error::State)?;
            let mut normalized = signature;
            normalized.normalize_s();
            if normalized != signature || !public.compressed || signature.to_string() != *encoded {
                return Err(Error::State);
            }
            secp.verify_ecdsa(&message, &signature, &public.inner)
                .map_err(|_| Error::State)?;
        }
        Ok(())
    }
}
