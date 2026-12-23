use crate::{
    canonical, encoded32, sign, string, tagged, verify, Error, Result, VerifiedEvent, VerifyTime,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use hpke::{Deserializable, Kem, OpModeR, OpModeS, Serializable};
use serde_json::{json, Value};
use zeroize::Zeroizing;
type K = hpke::kem::X25519HkdfSha256;
type A = hpke::aead::ChaCha20Poly1305;
type D = hpke::kdf::HkdfSha256;
pub fn encryption_public_key(key: &[u8; 32]) -> Result<[u8; 32]> {
    let sk = <K as Kem>::PrivateKey::from_bytes(key).map_err(|_| Error::Commitment)?;
    K::sk_to_pk(&sk)
        .to_bytes()
        .as_slice()
        .try_into()
        .map_err(|_| Error::Commitment)
}
pub fn private_key_id(key: &[u8; 32]) -> Result<String> {
    Ok(hex::encode(tagged(
        "Purity/EncryptionKey/v1",
        &encryption_public_key(key)?,
    )))
}
fn context(outer: &Value) -> Result<(Value, Value, Vec<u8>)> {
    let mut header = outer.clone();
    let o = header.as_object_mut().ok_or(Error::Malformed)?;
    for key in ["payload", "event_id", "signature"] {
        o.remove(key);
    }
    let p = &outer["payload"];
    let m = json!({"encryption_version":p["encryption_version"],"kem_id":p["kem_id"],"kdf_id":p["kdf_id"],"aead_id":p["aead_id"],"padding_mode":p["padding_mode"],"recipient_mailbox":p["recipient_mailbox"],"recipient_key_id":p["recipient_key_id"]});
    let mut info = m.clone();
    info["domain"] = "Purity/Private/v1".into();
    info["network_context"] = header["network_context"].clone();
    Ok((header, m, canonical(&info)?))
}
pub fn open_private(
    outer: &VerifiedEvent,
    key: &[u8; 32],
    mailbox: &str,
    time: VerifyTime,
) -> Result<VerifiedEvent> {
    if outer.kind() != "PRIVATE" {
        return Err(Error::Malformed);
    }
    let v = outer.value();
    verify(&canonical(v)?, time)?;
    let p = &v["payload"];
    let sk = <K as Kem>::PrivateKey::from_bytes(key).map_err(|_| Error::Commitment)?;
    if p["recipient_mailbox"] != mailbox || private_key_id(key)? != string(p, "recipient_key_id")? {
        return Err(Error::Commitment);
    }
    let enc = <K as Kem>::EncappedKey::from_bytes(&encoded32(p, "enc")?)
        .map_err(|_| Error::Commitment)?;
    let (header, m, info) = context(v)?;
    let aad = canonical(&json!({"header":header,"encryption":m,"enc":p["enc"]}))?;
    let mut ctx = hpke::setup_receiver::<A, D, K>(&OpModeR::Base, &sk, &enc, &info)
        .map_err(|_| Error::Commitment)?;
    let cipher = URL_SAFE_NO_PAD
        .decode(string(p, "ciphertext")?)
        .map_err(|_| Error::Malformed)?;
    let plain = Zeroizing::new(ctx.open(&cipher, &aad).map_err(|_| Error::Commitment)?);
    if plain.len() < 4 || plain.len() > 17408 {
        return Err(Error::TooLarge);
    }
    let n = u32::from_be_bytes(plain[..4].try_into().map_err(|_| Error::Malformed)?) as usize;
    if n > 16384 || n > plain.len() - 4 {
        return Err(Error::Malformed);
    }
    let expected = match p["padding_mode"].as_str() {
        Some("none") => n + 4,
        Some("bucket-1024") => (n + 4).div_ceil(1024) * 1024,
        _ => return Err(Error::Malformed),
    };
    if plain.len() != expected || plain[4 + n..].iter().any(|x| *x != 0) {
        return Err(Error::Malformed);
    }
    let inner = verify(&plain[4..4 + n], time)?;
    if inner.kind() == "PRIVATE" || canonical(inner.value())? != plain[4..4 + n] {
        return Err(Error::Malformed);
    }
    for field in [
        "author_pubkey",
        "network_context",
        "created_at",
        "expires_at",
    ] {
        if inner.value()[field] != v[field] {
            return Err(Error::Commitment);
        }
    }
    Ok(inner)
}
/// Entropy and nonce must be freshly obtained from the caller's OS CSPRNG per call.
pub struct SealKeys<'a> {
    pub signing_key: &'a [u8; 32],
    pub nonce: &'a [u8; 32],
    pub entropy: &'a [u8; 32],
    pub aux: &'a [u8; 32],
}
pub fn seal_private(
    inner: &VerifiedEvent,
    contact: &Value,
    keys: SealKeys<'_>,
    time: VerifyTime,
) -> Result<VerifiedEvent> {
    if inner.kind() == "PRIVATE" {
        return Err(Error::Malformed);
    }
    verify(&canonical(inner.value())?, time)?;
    let pk_bytes = encoded32(contact, "encryption_pubkey")?;
    let pk = <K as Kem>::PublicKey::from_bytes(&pk_bytes).map_err(|_| Error::Commitment)?;
    let mut mb = encoded32(contact, "owner_pubkey")?.to_vec();
    mb.extend(pk_bytes);
    mb.extend(encoded32(contact, "mailbox_salt")?);
    if contact["recipient_key_id"] != hex::encode(tagged("Purity/EncryptionKey/v1", &pk_bytes))
        || contact["recipient_mailbox"] != hex::encode(tagged("Purity/Mailbox/v1", &mb))
    {
        return Err(Error::Commitment);
    }
    let mut outer = inner.value().clone();
    let o = outer.as_object_mut().ok_or(Error::Malformed)?;
    o.remove("signature");
    o.remove("event_id");
    outer["protocol"] = "purity-wire".into();
    outer["message_type"] = "PRIVATE".into();
    outer["nonce"] = hex::encode(keys.nonce).into();
    outer["extensions"] = json!([]);
    outer["payload"] = json!({"encryption_version":"1","kem_id":"32","kdf_id":"1","aead_id":"3","padding_mode":"bucket-1024","recipient_mailbox":contact["recipient_mailbox"],"recipient_key_id":contact["recipient_key_id"]});
    let (header, m, info) = context(&outer)?;
    use rand_core::SeedableRng;
    let mut rng = rand_chacha::ChaCha20Rng::from_seed(*keys.entropy);
    let (enc, mut ctx) =
        hpke::setup_sender_with_rng::<A, D, K>(&OpModeS::Base, &pk, &info, &mut rng)
            .map_err(|_| Error::Commitment)?;
    let enc = hex::encode(enc.to_bytes());
    let aad = canonical(&json!({"header":header,"encryption":m,"enc":enc}))?;
    let bytes = Zeroizing::new(canonical(inner.value())?);
    let mut plain = Zeroizing::new((bytes.len() as u32).to_be_bytes().to_vec());
    plain.extend_from_slice(&bytes);
    let len = plain.len().div_ceil(1024) * 1024;
    plain.resize(len, 0);
    outer["payload"]["enc"] = enc.into();
    outer["payload"]["ciphertext"] = URL_SAFE_NO_PAD
        .encode(ctx.seal(&plain, &aad).map_err(|_| Error::Commitment)?)
        .into();
    sign(outer, keys.signing_key, keys.aux, time)
}
