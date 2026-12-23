use super::native_inventory_fault::{private_packet, Phase, Store as FaultStore};
use purity_swap_runtime::{CheckpointStore, Error, PendingCheckpoint};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    Template,
    Exposure,
    Queue,
}
impl Stage {
    fn matches(self, fields: &[String], actions: &[&str]) -> bool {
        let expected: &[&str] = match self {
            Self::Template => &["second_redeem_preparation"],
            Self::Exposure => &["exposure_record", "secret_exposure_possible", "secret_hex"],
            Self::Queue => &["queued_second_redeem"],
        };
        let expected_actions: &[&str] = if self == Self::Queue {
            &["BROADCAST_SECOND_REDEEM"]
        } else {
            &[]
        };
        fields
            .iter()
            .map(String::as_str)
            .eq(expected.iter().copied())
            && actions == expected_actions
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    stage: Stage,
    phase: Phase,
    pub trade_id: String,
    fault_id: String,
    marker_path: PathBuf,
    continue_path: PathBuf,
}
impl Config {
    fn packet(&self) -> Value {
        json!({"stage":self.stage,"phase":self.phase,"trade_id":self.trade_id,"fault_id":self.fault_id})
    }
    pub fn validate(
        &self,
        journal: &Path,
        checkpoint: &Path,
        key: &[u8; 32],
    ) -> Result<(), &'static str> {
        let error = "invalid public reveal fault scope";
        let parent = journal.parent().ok_or(error)?;
        if (*key != [41; 32] && *key != [42; 32])
            || matches!(self.phase, Phase::BeforeDecision | Phase::AfterDecision)
            || [&self.trade_id, &self.fault_id].iter().any(|s| {
                s.len() != 64
                    || !s
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
            || !journal.is_absolute()
            || !checkpoint.is_absolute()
            || [&self.marker_path, &self.continue_path].iter().any(|p| {
                !p.is_absolute() || p.parent() != Some(parent) || *p == journal || *p == checkpoint
            })
            || self.marker_path == self.continue_path
        {
            return Err(error);
        }
        let info = fs::symlink_metadata(parent).map_err(|_| error)?;
        if !info.is_dir() || info.permissions().mode() & 0o077 != 0 {
            return Err(error);
        }
        let marker = private_packet(&self.marker_path)?;
        let continuation = private_packet(&self.continue_path)?;
        if marker.as_ref().is_some_and(|v| *v != self.packet())
            || continuation.as_ref().is_some_and(|v| *v != self.packet())
            || (marker.is_none() && continuation.is_some())
        {
            return Err("reveal fault control binding rejected");
        }
        Ok(())
    }
    pub fn validate_grants(&self, fields: &Value) -> Result<(), &'static str> {
        let error = "public reveal fault forbids extra grants";
        let allowed = [
            "config_version",
            "journal_path",
            "checkpoint_path",
            "journal_key_path",
            "base_asset_profile_path",
            "quote_asset_profile_path",
            "base_dust_sat",
            "quote_dust_sat",
            "max_blocks",
            "interval_ms",
            "bitcoin",
            "purity",
            "public_regtest_reveal_fault",
            "second_redeem_preparation",
        ];
        if fields
            .as_object()
            .ok_or(error)?
            .iter()
            .any(|(k, v)| !v.is_null() && !allowed.contains(&k.as_str()))
        {
            return Err(error);
        }
        let grant = &fields["second_redeem_preparation"];
        let trades = grant["trades"].as_array().ok_or(error)?;
        if grant["preparation_policy"]["use_bound_local_secret"] != true
            || trades.len() != 1
            || trades[0]["trade_id"] != self.trade_id
            || !trades[0]["secret_path"].is_null()
        {
            return Err(error);
        }
        Ok(())
    }
}
pub struct Store<S: CheckpointStore> {
    inner: FaultStore<S>,
    config: Option<Config>,
    journal: PathBuf,
    key: [u8; 32],
    armed: Arc<AtomicBool>,
}
pub fn wrap<S: CheckpointStore>(
    config: Option<&Config>,
    inner: S,
    journal: &Path,
    checkpoint: &Path,
    key: &[u8; 32],
) -> Result<Store<S>, &'static str> {
    if let Some(c) = config {
        c.validate(journal, checkpoint, key)?;
    }
    let armed = Arc::new(AtomicBool::new(false));
    Ok(Store {
        inner: FaultStore::new(inner, config.map(|c| c.phase), armed.clone()),
        config: config.cloned(),
        journal: journal.into(),
        key: *key,
        armed,
    })
}
impl<S: CheckpointStore> CheckpointStore for Store<S> {
    fn current(&self) -> Result<Option<[u8; 32]>, Error> {
        self.inner.current()
    }
    fn compare_and_swap(&mut self, e: Option<[u8; 32]>, n: [u8; 32]) -> Result<(), Error> {
        self.inner.compare_and_swap(e, n)
    }
    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, Error> {
        self.inner.pending_checkpoint()
    }
    fn begin_checkpoint(&mut self, e: [u8; 32], n: [u8; 32]) -> Result<(), Error> {
        self.inner.begin_checkpoint(e, n)
    }
    fn finish_checkpoint(&mut self, e: [u8; 32], n: [u8; 32]) -> Result<(), Error> {
        self.inner.finish_checkpoint(e, n)
    }
    fn abort_checkpoint(&mut self, e: [u8; 32], n: [u8; 32]) -> Result<(), Error> {
        self.inner.abort_checkpoint(e, n)
    }
    fn before_regtest_commit(
        &mut self,
        id: &str,
        revision: u64,
        fields: &[String],
        actions: &[&str],
    ) -> Result<(), Error> {
        self.inner
            .before_regtest_commit(id, revision, fields, actions)?;
        let Some(c) = &self.config else {
            return Ok(());
        };
        if id != c.trade_id || !c.stage.matches(fields, actions) {
            return Ok(());
        }
        let packet = c.packet();
        if let Some(marker) = private_packet(&c.marker_path).map_err(|_| Error::Conflict)? {
            return if marker == packet
                && private_packet(&c.continue_path).map_err(|_| Error::Conflict)? == Some(packet)
            {
                Ok(())
            } else {
                Err(Error::Conflict)
            };
        }
        let db = rusqlite::Connection::open_with_flags(
            &self.journal,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|_| Error::Storage)?;
        let observed: u64 = db
            .query_row(
                "SELECT revision FROM trades WHERE id=?",
                [purity_swap_runtime::journal_trade_row(&self.key, id)?],
                |r| r.get(0),
            )
            .map_err(|_| Error::Storage)?;
        if observed != revision {
            return Err(Error::Conflict);
        }
        drop(db);
        let mut marker = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&c.marker_path)
            .map_err(|_| Error::Storage)?;
        marker
            .write_all(&serde_json::to_vec(&packet).map_err(|_| Error::Storage)?)
            .and_then(|_| marker.sync_all())
            .map_err(|_| Error::Storage)?;
        println!(
            "{}",
            json!({"fixture_reveal_ready":{"packet":packet,"revision":revision,"fields":fields,"actions":actions}})
        );
        std::io::stdout().flush().map_err(|_| Error::Storage)?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            match private_packet(&c.continue_path).map_err(|_| Error::Conflict)? {
                Some(value) if value == packet => break,
                None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                _ => return Err(Error::Conflict),
            }
        }
        self.armed.store(true, Ordering::SeqCst);
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;
    fn config(root: &std::path::Path) -> Config {
        serde_json::from_value(json!({"stage":"template","phase":"before_prepare","trade_id":"11".repeat(32),
            "fault_id":"22".repeat(32),"marker_path":root.join("marker"),"continue_path":root.join("continue")})).unwrap()
    }
    #[test]
    fn reveal_selector_uses_exact_changes_and_action_types_not_commit_ordinals() {
        let fields = |xs: &[&str]| xs.iter().map(|s| (*s).to_string()).collect::<Vec<_>>();
        for (stage, names, actions) in [
            (Stage::Template, vec!["second_redeem_preparation"], vec![]),
            (
                Stage::Exposure,
                vec!["exposure_record", "secret_exposure_possible", "secret_hex"],
                vec![],
            ),
            (
                Stage::Queue,
                vec!["queued_second_redeem"],
                vec!["BROADCAST_SECOND_REDEEM"],
            ),
        ] {
            assert!(stage.matches(&fields(&names), &actions));
            assert!(!stage.matches(&fields(&["watch_cursors"]), &[]));
            let mut extra = names.clone();
            extra.push("funding_cancel_requested");
            assert!(!stage.matches(&fields(&extra), &actions));
            assert!(!stage.matches(&fields(&names), &["BROADCAST_FUNDING"]));
        }
    }
    #[test]
    fn reveal_scope_is_private_bound_and_forbids_other_authority() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let cfg = config(root.path());
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        cfg.validate(&journal, &checkpoint, &[41; 32]).unwrap();
        cfg.validate(&journal, &checkpoint, &[42; 32]).unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[43; 32]).is_err());
        let good = json!({"second_redeem_preparation":{"preparation_policy":{"use_bound_local_secret":true},"trades":[{"trade_id":cfg.trade_id,"key_path":"/public/regtest/key"}]}});
        cfg.validate_grants(&good).unwrap();
        for field in [
            "second_redeem_dispatch_policy",
            "funding_preparation",
            "relay_inbox",
            "order_negotiation",
            "watch_review",
            "public_regtest_secret_fault",
            "future_grant",
        ] {
            let mut bad = good.clone();
            bad[field] = json!([]);
            assert!(cfg.validate_grants(&bad).is_err(), "{field}");
        }
        for edit in [
            json!({"trade_id":"33".repeat(32),"key_path":"/public/regtest/key"}),
            json!({"trade_id":cfg.trade_id,"key_path":"/public/regtest/key","secret_path":"/public/secret"}),
        ] {
            let mut bad = good.clone();
            bad["second_redeem_preparation"]["trades"] = json!([edit]);
            assert!(cfg.validate_grants(&bad).is_err());
        }
        let mut bad = good.clone();
        bad["second_redeem_preparation"]["preparation_policy"]["use_bound_local_secret"] =
            json!(false);
        assert!(cfg.validate_grants(&bad).is_err());
        let mut bad = cfg.clone();
        bad.marker_path = checkpoint.clone();
        assert!(bad.validate(&journal, &checkpoint, &[41; 32]).is_err());
        let mut bad = cfg.clone();
        bad.phase = Phase::BeforeDecision;
        assert!(bad.validate(&journal, &checkpoint, &[41; 32]).is_err());
    }
}
