use super::native_inventory_fault::{private_packet, Phase, Store};
use purity_swap_runtime::CheckpointStore;
use rusqlite::OptionalExtension;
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
pub enum Operation {
    Prepare,
    Bind,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub operation: Operation,
    phase: Phase,
    pub order_id: String,
    pub reference_id: String,
    fault_id: String,
    marker_path: PathBuf,
    continue_path: PathBuf,
}
fn hex_id(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
impl Config {
    fn packet(&self) -> Value {
        json!({"operation":self.operation,"phase":self.phase,"order_id":self.order_id,
            "reference_id":self.reference_id,"fault_id":self.fault_id})
    }
    pub fn validate(
        &self,
        journal: &Path,
        checkpoint: &Path,
        key: &[u8; 32],
    ) -> Result<(), &'static str> {
        let error = "invalid public secret fault scope";
        let parent = journal.parent().ok_or(error)?;
        if (*key != [41; 32] && *key != [42; 32])
            || matches!(self.phase, Phase::BeforeDecision | Phase::AfterDecision)
            || [&self.order_id, &self.reference_id, &self.fault_id]
                .iter()
                .any(|s| !hex_id(s))
            || !journal.is_absolute()
            || !checkpoint.is_absolute()
            || !self.marker_path.is_absolute()
            || !self.continue_path.is_absolute()
            || self.marker_path.parent() != Some(parent)
            || self.continue_path.parent() != Some(parent)
            || self.marker_path == self.continue_path
            || [&self.marker_path, &self.continue_path]
                .iter()
                .any(|p| *p == journal || *p == checkpoint)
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
            return Err("secret fault control binding rejected");
        }
        Ok(())
    }
    pub fn validate_grants(&self, fields: &Value) -> Result<(), &'static str> {
        let error = "public secret fault forbids extra grants";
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
            "public_regtest_secret_fault",
            "order_negotiation",
        ];
        if fields
            .as_object()
            .ok_or(error)?
            .iter()
            .any(|(k, v)| !v.is_null() && !allowed.contains(&k.as_str()))
        {
            return Err(error);
        }
        let orders = fields["order_negotiation"].as_array().ok_or(error)?;
        if orders.len() != 1 {
            return Err(error);
        }
        let c = &orders[0];
        if c["publish_negotiation"].as_bool().unwrap_or(false)
            || c["send_ready"].as_bool().unwrap_or(false)
            || !c["ready_lifetime_seconds"].is_null()
        {
            return Err(error);
        }
        match c["role"].as_str() {
            Some("maker") => {
                let grants = c["accepts"].as_array().ok_or(error)?;
                if !c["take"].is_null()
                    || !c["intent_id"].is_null()
                    || grants.len() != 1
                    || grants[0]["take_id"] != self.reference_id
                    || grants[0]["generate_secret"] != true
                {
                    return Err(error);
                }
            }
            Some("taker") => {
                if c["intent_id"] != self.reference_id
                    || !c["accepts"].is_null()
                    || (self.operation == Operation::Prepare
                        && c["take"]["generate_secret"] != true)
                    || (self.operation == Operation::Bind && !c["take"].is_null())
                {
                    return Err(error);
                }
            }
            _ => return Err(error),
        }
        Ok(())
    }
}

pub struct Controller {
    config: Option<Config>,
    journal: PathBuf,
    key: [u8; 32],
    armed: Arc<AtomicBool>,
}
impl Controller {
    pub fn disarm(&self) {
        self.armed.store(false, Ordering::SeqCst);
    }
    pub fn enabled(&self) -> bool {
        self.config.is_some()
    }
    pub fn before(
        &self,
        operation: Operation,
        order: &str,
        reference: &str,
        storage: &str,
        trade: Option<&str>,
        will_commit: bool,
    ) -> Result<(), &'static str> {
        let Some(config) = &self.config else {
            return Ok(());
        };
        if operation != config.operation {
            return Ok(());
        }
        if order != config.order_id
            || reference != config.reference_id
            || !hex_id(storage)
            || trade.is_some_and(|s| !hex_id(s))
            || (operation == Operation::Bind) != trade.is_some()
        {
            return Err("secret fault scope rejected");
        }
        let packet = config.packet();
        if let Some(marker) = private_packet(&config.marker_path)? {
            if marker == packet && private_packet(&config.continue_path)? == Some(packet) {
                return Ok(());
            }
            return Err("secret fault control binding rejected");
        }
        if !will_commit {
            return Err("secret fault target already committed");
        }
        let db = rusqlite::Connection::open_with_flags(
            &self.journal,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .map_err(|_| "secret fault journal unavailable")?;
        let revision = db
            .query_row(
                "SELECT revision FROM trades WHERE id=?",
                [
                    purity_swap_runtime::journal_trade_row(&self.key, trade.unwrap_or(storage))
                        .map_err(|_| "secret fault journal unavailable")?,
                ],
                |r| r.get::<_, u64>(0),
            )
            .optional()
            .map_err(|_| "secret fault journal unavailable")?
            .unwrap_or(0);
        drop(db);
        let mut marker = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&config.marker_path)
            .map_err(|_| "secret fault marker unavailable")?;
        marker
            .write_all(&serde_json::to_vec(&packet).map_err(|_| "secret fault marker unavailable")?)
            .and_then(|_| marker.sync_all())
            .map_err(|_| "secret fault marker unavailable")?;
        println!(
            "{}",
            json!({"fixture_secret_ready":{"packet":packet,"storage_id":storage,"trade_id":trade,"revision":revision}})
        );
        std::io::stdout()
            .flush()
            .map_err(|_| "secret fault output unavailable")?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            match private_packet(&config.continue_path)? {
                Some(value) if value == packet => break,
                None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                _ => return Err("secret fault continuation rejected"),
            }
        }
        self.armed.store(true, Ordering::SeqCst);
        Ok(())
    }
}
pub fn wrap<S: CheckpointStore>(
    config: Option<&Config>,
    inner: S,
    journal: &Path,
    checkpoint: &Path,
    key: &[u8; 32],
) -> Result<(Controller, Store<S>), &'static str> {
    if let Some(c) = config {
        c.validate(journal, checkpoint, key)?;
    }
    let armed = Arc::new(AtomicBool::new(false));
    Ok((
        Controller {
            config: config.cloned(),
            journal: journal.to_path_buf(),
            key: *key,
            armed: armed.clone(),
        },
        Store::new(inner, config.map(|c| c.phase), armed),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::os::unix::fs::PermissionsExt;

    fn config(root: &std::path::Path, operation: &str, phase: &str) -> Config {
        serde_json::from_value(json!({"operation":operation,"phase":phase,
            "order_id":"11".repeat(32),"reference_id":"22".repeat(32),"fault_id":"33".repeat(32),
            "marker_path":root.join("marker.json"),"continue_path":root.join("continue.json")}))
        .unwrap()
    }
    fn grant(operation: &str, role: &str) -> Value {
        let mut c = json!({"role":role,"publish_negotiation":false,"send_ready":false});
        if role == "taker" {
            c["intent_id"] = json!("22".repeat(32));
            if operation == "prepare" {
                c["take"] = json!({"generate_secret":true});
            }
        } else {
            c["accepts"] = json!([{"take_id":"22".repeat(32),"generate_secret":true}]);
        }
        json!({"order_negotiation":[c]})
    }
    #[test]
    fn secret_fault_grants_require_one_local_creator_and_no_other_authority() {
        let root = tempfile::tempdir().unwrap();
        for operation in ["prepare", "bind"] {
            let cfg = config(root.path(), operation, "before_prepare");
            for role in ["maker", "taker"] {
                let good = grant(operation, role);
                cfg.validate_grants(&good).unwrap();
                for field in [
                    "funding_preparation",
                    "watch_review",
                    "relay_inbox",
                    "relay_outbox",
                    "maker_inventory",
                    "public_regtest_inventory_fault",
                    "future_grant",
                ] {
                    let mut bad = good.clone();
                    bad[field] = json!([]);
                    assert!(cfg.validate_grants(&bad).is_err(), "{field}");
                }
                for (field, value) in [
                    ("publish_negotiation", json!(true)),
                    ("send_ready", json!(true)),
                    ("ready_lifetime_seconds", json!(300)),
                    ("intent_id", json!("44".repeat(32))),
                ] {
                    if field == "intent_id" && role == "maker" {
                        continue;
                    }
                    let mut bad = good.clone();
                    bad["order_negotiation"][0][field] = value;
                    assert!(cfg.validate_grants(&bad).is_err(), "{field}");
                }
                let mut bad = good.clone();
                let duplicate = bad["order_negotiation"][0].clone();
                bad["order_negotiation"]
                    .as_array_mut()
                    .unwrap()
                    .push(duplicate);
                assert!(cfg.validate_grants(&bad).is_err());
                let mut bad = good;
                if role == "maker" {
                    bad["order_negotiation"][0]["accepts"][0]["take_id"] = json!("44".repeat(32));
                } else if operation == "prepare" {
                    bad["order_negotiation"][0]["take"]["generate_secret"] = json!(false);
                } else {
                    bad["order_negotiation"][0]["take"] = json!({"generate_secret":true});
                }
                assert!(cfg.validate_grants(&bad).is_err());
            }
        }
    }
    #[test]
    fn secret_fault_requires_public_keys_private_controls_and_checkpoint_phases() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        let cfg = config(root.path(), "prepare", "before_prepare");
        for key in [41, 42] {
            cfg.validate(&journal, &checkpoint, &[key; 32]).unwrap();
        }
        assert!(cfg.validate(&journal, &checkpoint, &[43; 32]).is_err());
        let base = serde_json::to_value(cfg).unwrap();
        for (field, value) in [
            ("phase", json!("before_decision")),
            ("phase", json!("after_decision")),
            ("operation", json!("unknown")),
            ("order_id", json!("AB".repeat(32))),
            ("reference_id", json!("22")),
            ("fault_id", json!("zz".repeat(32))),
            ("marker_path", json!(checkpoint)),
            ("continue_path", json!(journal)),
            ("approve", json!(true)),
        ] {
            let mut raw = base.clone();
            raw[field] = value;
            let parsed = serde_json::from_value::<Config>(raw);
            assert!(
                parsed.is_err()
                    || parsed
                        .unwrap()
                        .validate(&journal, &checkpoint, &[41; 32])
                        .is_err(),
                "{field}"
            );
        }
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(config(root.path(), "bind", "after_finish")
            .validate(&journal, &checkpoint, &[41; 32])
            .is_err());
    }
    #[test]
    fn secret_pause_arms_exact_checkpoint_once_and_restart_does_not_rearm() {
        use purity_swap_runtime::{CheckpointStore, SqliteCheckpointStore};
        use std::{
            panic::{catch_unwind, AssertUnwindSafe},
            sync::atomic::Ordering,
        };
        for operation in ["prepare", "bind"] {
            for (phase, code) in [
                ("before_prepare", 81),
                ("after_prepare", 83),
                ("after_state_commit", 82),
                ("after_finish", 84),
            ] {
                let root = tempfile::tempdir().unwrap();
                std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700))
                    .unwrap();
                let journal = root.path().join("journal.sqlite");
                let checkpoint = root.path().join("checkpoint.sqlite");
                let db = rusqlite::Connection::open(&journal).unwrap();
                db.execute_batch("CREATE TABLE trades(id TEXT PRIMARY KEY,revision INTEGER);CREATE TABLE writer_fence(id INTEGER PRIMARY KEY,epoch INTEGER);INSERT INTO writer_fence VALUES(1,7);").unwrap();
                db.execute(
                    "INSERT INTO trades VALUES(?,7)",
                    [
                        purity_swap_runtime::journal_trade_row(&[42; 32], &"55".repeat(32))
                            .unwrap(),
                    ],
                )
                .unwrap();
                drop(db);
                let cfg = config(root.path(), operation, phase);
                let packet = cfg.packet();
                let (controller, mut store) = wrap(
                    Some(&cfg),
                    SqliteCheckpointStore::open(&checkpoint).unwrap(),
                    &journal,
                    &checkpoint,
                    &[42; 32],
                )
                .unwrap();
                store.compare_and_swap(None, [1; 32]).unwrap();
                store.begin_checkpoint([1; 32], [2; 32]).unwrap();
                store.finish_checkpoint([1; 32], [2; 32]).unwrap();
                let marker = cfg.marker_path.clone();
                let continuation = cfg.continue_path.clone();
                let pause = std::thread::spawn(move || {
                    let trade = (operation == "bind").then(|| "55".repeat(32));
                    controller
                        .before(
                            if operation == "bind" {
                                Operation::Bind
                            } else {
                                Operation::Prepare
                            },
                            &"11".repeat(32),
                            &"22".repeat(32),
                            &"44".repeat(32),
                            trade.as_deref(),
                            true,
                        )
                        .unwrap();
                    controller
                });
                let deadline = std::time::Instant::now() + std::time::Duration::from_secs(2);
                while !marker.exists() {
                    assert!(std::time::Instant::now() < deadline);
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
                let before = std::fs::read(&journal).unwrap();
                let temp = continuation.with_extension("tmp");
                std::fs::write(&temp, serde_json::to_vec(&packet).unwrap()).unwrap();
                std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o600)).unwrap();
                std::fs::rename(temp, continuation).unwrap();
                let controller = pause.join().unwrap();
                assert!(controller.armed.load(Ordering::SeqCst));
                assert_eq!(std::fs::read(&journal).unwrap(), before);
                let exit = catch_unwind(AssertUnwindSafe(|| {
                    store.begin_checkpoint([2; 32], [3; 32]).unwrap();
                    store.finish_checkpoint([2; 32], [3; 32]).unwrap();
                }));
                assert_eq!(*exit.unwrap_err().downcast::<i32>().unwrap(), code);
                assert_eq!(
                    store.current().unwrap(),
                    Some(if phase == "after_finish" {
                        [3; 32]
                    } else {
                        [2; 32]
                    })
                );
                assert_eq!(
                    store.pending_checkpoint().unwrap().is_some(),
                    phase == "after_prepare" || phase == "after_state_commit"
                );
                assert!(!controller.armed.load(Ordering::SeqCst));
                let (restarted, _) = wrap(
                    Some(&cfg),
                    SqliteCheckpointStore::open(&checkpoint).unwrap(),
                    &journal,
                    &checkpoint,
                    &[42; 32],
                )
                .unwrap();
                restarted
                    .before(
                        if operation == "bind" {
                            Operation::Bind
                        } else {
                            Operation::Prepare
                        },
                        &"11".repeat(32),
                        &"22".repeat(32),
                        &"44".repeat(32),
                        (operation == "bind").then_some(
                            "5555555555555555555555555555555555555555555555555555555555555555",
                        ),
                        false,
                    )
                    .unwrap();
                assert!(!restarted.armed.load(Ordering::SeqCst));
            }
        }
    }
    #[test]
    fn wrong_scope_committed_target_and_bad_control_never_arm() {
        use purity_swap_runtime::SqliteCheckpointStore;
        use std::sync::atomic::Ordering;
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        let cfg = config(root.path(), "prepare", "before_prepare");
        let (controller, _) = wrap(
            Some(&cfg),
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
            &journal,
            &checkpoint,
            &[41; 32],
        )
        .unwrap();
        for (order, reference, will_commit) in [
            ("44".repeat(32), "22".repeat(32), true),
            ("11".repeat(32), "44".repeat(32), true),
            ("11".repeat(32), "22".repeat(32), false),
        ] {
            assert!(controller
                .before(
                    Operation::Prepare,
                    &order,
                    &reference,
                    &"66".repeat(32),
                    None,
                    will_commit
                )
                .is_err());
            assert!(!controller.armed.load(Ordering::SeqCst));
            assert!(!cfg.marker_path.exists());
        }
        std::fs::write(&cfg.marker_path, b"{}").unwrap();
        std::fs::set_permissions(&cfg.marker_path, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert!(controller
            .before(
                Operation::Prepare,
                &"11".repeat(32),
                &"22".repeat(32),
                &"66".repeat(32),
                None,
                true
            )
            .is_err());
        assert!(!controller.armed.load(Ordering::SeqCst));
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
    }
    #[test]
    fn control_symlinks_public_files_and_orphan_continuations_are_rejected() {
        for (size, mode) in [(2, 0o644), (1025, 0o600)] {
            let root = tempfile::tempdir().unwrap();
            std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
            let cfg = config(root.path(), "prepare", "before_prepare");
            std::fs::write(&cfg.marker_path, vec![b' '; size]).unwrap();
            std::fs::set_permissions(&cfg.marker_path, std::fs::Permissions::from_mode(mode))
                .unwrap();
            assert!(cfg
                .validate(
                    &root.path().join("journal.sqlite"),
                    &root.path().join("checkpoint.sqlite"),
                    &[41; 32]
                )
                .is_err());
        }
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        let cfg = config(root.path(), "prepare", "before_prepare");
        std::fs::write(
            &cfg.continue_path,
            serde_json::to_vec(&cfg.packet()).unwrap(),
        )
        .unwrap();
        std::fs::set_permissions(&cfg.continue_path, std::fs::Permissions::from_mode(0o600))
            .unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
        std::os::unix::fs::symlink(&cfg.continue_path, &cfg.marker_path).unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
    }
    #[test]
    fn completed_or_rejected_secret_operation_disarms_following_commits() {
        use purity_swap_runtime::{CheckpointStore, SqliteCheckpointStore};
        use std::sync::atomic::Ordering;
        let root = tempfile::tempdir().unwrap();
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        let (controller, mut store) = wrap(
            None,
            SqliteCheckpointStore::open(&checkpoint).unwrap(),
            &journal,
            &checkpoint,
            &[43; 32],
        )
        .unwrap();
        assert!(!controller.enabled());
        controller
            .before(Operation::Prepare, "wrong", "wrong", "wrong", None, false)
            .unwrap();
        controller.armed.store(true, Ordering::SeqCst);
        controller.disarm();
        assert!(!controller.armed.load(Ordering::SeqCst));
        store.compare_and_swap(None, [1; 32]).unwrap();
        store.begin_checkpoint([1; 32], [2; 32]).unwrap();
        store.finish_checkpoint([1; 32], [2; 32]).unwrap();
        assert_eq!(store.current().unwrap(), Some([2; 32]));
    }
}
