use super::native_inventory_fault::Phase;
use bitcoin::hashes::{sha256, Hash};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub phase: Phase,
    trade_id: String,
    package_sha256: String,
}

impl Config {
    pub fn validate(&self, key: &[u8; 32], backup: &[u8; 32]) -> Result<(), &'static str> {
        if !matches!(
            self.phase,
            Phase::BeforePrepare
                | Phase::AfterPrepare
                | Phase::AfterStateCommit
                | Phase::AfterFinish
        ) {
            return Err("invalid public import fault scope");
        }
        validate_binding(key, backup, &self.trade_id, &self.package_sha256)
    }

    pub fn bind(&self, bytes: &[u8], trade: &str) -> Result<(), &'static str> {
        bind_package(bytes, trade, &self.trade_id, &self.package_sha256)
    }
}

pub(super) fn validate_binding(
    key: &[u8; 32],
    backup: &[u8; 32],
    trade: &str,
    hash: &str,
) -> Result<(), &'static str> {
    let canonical = |value: &str| {
        value.len() == 64
            && value
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    };
    if ![[41; 32], [42; 32]].contains(key)
        || ![[57; 32], [59; 32]].contains(backup)
        || !canonical(trade)
        || !canonical(hash)
    {
        return Err("invalid public import fault scope");
    }
    Ok(())
}

pub(super) fn bind_package(
    bytes: &[u8],
    trade: &str,
    expected_trade: &str,
    hash: &str,
) -> Result<(), &'static str> {
    if trade != expected_trade || sha256::Hash::hash(bytes).to_string() != hash {
        return Err("public import fault package binding rejected");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn import_scope_accepts_only_four_checkpoints_and_public_independent_keys() {
        for phase in [
            "before_prepare",
            "after_prepare",
            "after_state_commit",
            "after_finish",
        ] {
            let cfg: Config = serde_json::from_value(json!({"phase":phase,
                "trade_id":"11".repeat(32),"package_sha256":"22".repeat(32)}))
            .unwrap();
            for key in [[41; 32], [42; 32]] {
                for backup in [[57; 32], [59; 32]] {
                    cfg.validate(&key, &backup).unwrap();
                }
            }
            assert!(cfg.validate(&[43; 32], &[57; 32]).is_err());
            assert!(cfg.validate(&[42; 32], &[58; 32]).is_err());
            for (field, value) in [
                ("phase", json!("before_decision")),
                ("phase", json!("after_decision")),
                ("trade_id", json!("AB".repeat(32))),
                ("package_sha256", json!("short")),
                ("approve", json!(true)),
            ] {
                let mut bad = json!({"phase":phase,"trade_id":"11".repeat(32),"package_sha256":"22".repeat(32)});
                bad[field] = value;
                let parsed = serde_json::from_value::<Config>(bad);
                assert!(parsed.is_err() || parsed.unwrap().validate(&[42; 32], &[57; 32]).is_err());
            }
        }
    }

    #[test]
    fn import_fault_commits_to_exact_package_bytes_and_trade() {
        let bytes = b"encrypted fixture package\n";
        let trade = "11".repeat(32);
        let cfg: Config = serde_json::from_value(json!({"phase":"after_finish",
            "trade_id":trade,"package_sha256":sha256::Hash::hash(bytes).to_string()}))
        .unwrap();
        cfg.validate(&[42; 32], &[57; 32]).unwrap();
        cfg.bind(bytes, &trade).unwrap();
        assert!(cfg.bind(b"encrypted fixture package", &trade).is_err());
        assert!(cfg.bind(bytes, &"22".repeat(32)).is_err());
    }
}
