use purity_swap_runtime::{CheckpointStore, Error, PendingCheckpoint, SqliteCheckpointStore};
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
pub enum Phase {
    BeforePrepare,
    AfterPrepare,
    AfterStateCommit,
    AfterFinish,
    BeforeDecision,
    AfterDecision,
}

impl Phase {
    fn code(self) -> i32 {
        match self {
            Self::BeforePrepare => 81,
            Self::AfterPrepare => 83,
            Self::AfterStateCommit => 82,
            Self::AfterFinish => 84,
            Self::BeforeDecision => 91,
            Self::AfterDecision => 92,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    phase: Phase,
    pub trade_id: String,
    fault_id: String,
    marker_path: PathBuf,
    continue_path: PathBuf,
}

pub(super) fn private_packet(path: &Path) -> Result<Option<Value>, &'static str> {
    let info = match fs::symlink_metadata(path) {
        Ok(info) => info,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("fault control unavailable"),
    };
    if !info.is_file() || info.permissions().mode() & 0o077 != 0 || info.len() > 1024 {
        return Err("fault control must be private and bounded");
    }
    serde_json::from_slice(&fs::read(path).map_err(|_| "fault control unavailable")?)
        .map(Some)
        .map_err(|_| "invalid fault control")
}

impl Config {
    fn packet(&self) -> Value {
        json!({"phase":self.phase,"trade_id":self.trade_id,"fault_id":self.fault_id})
    }

    pub fn validate(&self, journal: &Path, key: &[u8; 32]) -> Result<(), &'static str> {
        let hex_id = |v: &str| {
            v.len() == 64
                && v.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        };
        let parent = journal.parent().ok_or("fault journal parent required")?;
        if *key != [41; 32]
            || !hex_id(&self.trade_id)
            || !hex_id(&self.fault_id)
            || !journal.is_absolute()
            || !self.marker_path.is_absolute()
            || !self.continue_path.is_absolute()
            || self.marker_path.parent() != Some(parent)
            || self.continue_path.parent() != Some(parent)
            || self.marker_path == journal
            || self.continue_path == journal
            || self.marker_path == self.continue_path
        {
            return Err("invalid public inventory fault scope");
        }
        let info = fs::symlink_metadata(parent).map_err(|_| "fault parent unavailable")?;
        if !info.is_dir() || info.permissions().mode() & 0o077 != 0 {
            return Err("fault parent must be private");
        }
        let marker = private_packet(&self.marker_path)?;
        let continuation = private_packet(&self.continue_path)?;
        if marker.as_ref().is_some_and(|v| *v != self.packet())
            || continuation.as_ref().is_some_and(|v| *v != self.packet())
            || (marker.is_none() && continuation.is_some())
        {
            return Err("fault control binding rejected");
        }
        Ok(())
    }
}

pub fn validate_grants(fields: &Value, trade: &str) -> Result<(), &'static str> {
    let error = "public inventory fault forbids extra grants";
    let forbidden = [
        "funding_preparation",
        "funding_queue",
        "funding_dispatch_policy",
        "cpfp_dispatch_policy",
        "cpfp_preparation",
        "cpfp_replacement",
        "cancel_preparation",
        "cancel_replacement",
        "refund_preparation",
        "refund_replacement",
        "first_redeem_preparation",
        "first_redeem_replacement",
        "second_redeem_preparation",
        "second_redeem_replacement",
        "second_redeem_dispatch_policy",
        "watch_review",
        "relay_inbox",
        "relay_outbox",
        "order_negotiation",
    ];
    if forbidden
        .iter()
        .any(|name| fields.get(*name).is_some_and(|v| !v.is_null()))
    {
        return Err(error);
    }
    let mut grants = [
        "maker_inventory",
        "maker_cancel_inventory",
        "maker_unreleased_inventory",
    ]
    .into_iter()
    .filter_map(|name| fields.get(name).filter(|v| !v.is_null()).map(|v| (name, v)));
    let (name, grant) = grants.next().ok_or(error)?;
    if grants.next().is_some() {
        return Err(error);
    }
    let trades = grant.get("trades").and_then(Value::as_array).ok_or(error)?;
    if trades.len() != 1 {
        return Err(error);
    }
    let selected = if name == "maker_unreleased_inventory" {
        trades[0].as_str()
    } else {
        trades[0].get("trade_id").and_then(Value::as_str)
    };
    if selected != Some(trade) {
        return Err(error);
    }
    Ok(())
}

pub struct Controller {
    config: Option<Config>,
    journal: PathBuf,
    key: [u8; 32],
    armed: Arc<AtomicBool>,
}

impl Controller {
    fn record_approval_revision(&self, trade: &str, restart: bool) -> bool {
        let Ok(db) = rusqlite::Connection::open_with_flags(
            &self.journal,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ) else {
            return false;
        };
        let Ok(row) = purity_swap_runtime::journal_trade_row(&self.key, trade) else {
            return false;
        };
        let Ok(revision) = db.query_row("SELECT revision FROM trades WHERE id=?", [row], |row| {
            row.get::<_, u64>(0)
        }) else {
            return false;
        };
        println!(
            "{}",
            json!({"fixture_inventory_approval_revision":{"trade_id":trade,"revision":revision,"restart":restart}})
        );
        std::io::stdout().flush().expect("approval revision flush");
        true
    }

    pub fn authorize(&self, trade: &str) -> bool {
        let Some(config) = &self.config else {
            return true;
        };
        if trade != config.trade_id {
            return false;
        }
        let packet = config.packet();
        match private_packet(&config.marker_path) {
            Ok(Some(marker)) => {
                return marker == packet
                    && private_packet(&config.continue_path) == Ok(Some(packet))
                    && self.record_approval_revision(trade, true)
            }
            Err(_) => return false,
            Ok(None) => {}
        }
        let Ok(mut marker) = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&config.marker_path)
        else {
            return false;
        };
        if marker
            .write_all(&serde_json::to_vec(&packet).expect("public fault marker"))
            .is_err()
            || marker.sync_all().is_err()
        {
            return false;
        }
        println!("{}", json!({"fixture_inventory_ready":packet}));
        std::io::stdout().flush().expect("fault ready flush");
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            match private_packet(&config.continue_path) {
                Ok(Some(value)) if value == packet => break,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => return false,
            }
        }
        if !self.record_approval_revision(trade, false) {
            return false;
        }
        if config.phase == Phase::BeforeDecision {
            exit(config.phase);
        }
        let approved = true;
        if config.phase == Phase::AfterDecision {
            exit(config.phase);
        }
        self.armed.store(true, Ordering::SeqCst);
        approved
    }
}

type BoundaryHook = Box<dyn Fn(Phase) -> Result<(), Error> + Send + Sync>;

pub struct Store<S: CheckpointStore> {
    inner: S,
    phase: Option<Phase>,
    armed: Arc<AtomicBool>,
    phase_hook: Option<BoundaryHook>,
}

pub fn wrap(
    config: Option<&Config>,
    inner: SqliteCheckpointStore,
    journal: &Path,
    key: &[u8; 32],
) -> Result<(Controller, Store<SqliteCheckpointStore>), &'static str> {
    if let Some(config) = config {
        config.validate(journal, key)?;
    }
    let armed = Arc::new(AtomicBool::new(false));
    Ok((
        Controller {
            config: config.cloned(),
            journal: journal.to_path_buf(),
            key: *key,
            armed: armed.clone(),
        },
        Store {
            inner,
            phase: config.map(|c| c.phase),
            armed,
            phase_hook: None,
        },
    ))
}

fn exit(phase: Phase) -> ! {
    let marker = match phase {
        Phase::BeforeDecision | Phase::AfterDecision => json!({"fixture_approval_exit":phase}),
        _ => json!({"fixture_checkpoint_exit":{"phase":phase,"ordinal":1}}),
    };
    println!("{marker}");
    std::io::stdout().flush().expect("fault marker flush");
    #[cfg(test)]
    std::panic::panic_any(phase.code());
    #[cfg(not(test))]
    std::process::exit(phase.code());
}

impl<S: CheckpointStore> Store<S> {
    pub(super) fn new(inner: S, phase: Option<Phase>, armed: Arc<AtomicBool>) -> Self {
        Self {
            inner,
            phase,
            armed,
            phase_hook: None,
        }
    }
    #[allow(dead_code)]
    pub(super) fn pause_before_exit<F: Fn(Phase) -> Result<(), Error> + Send + Sync + 'static>(
        mut self,
        hook: F,
    ) -> Self {
        self.phase_hook = Some(Box::new(hook));
        self
    }
    fn exit_at(&self, phase: Phase) -> Result<(), Error> {
        if self.phase == Some(phase) && self.armed.swap(false, Ordering::SeqCst) {
            if let Some(hook) = &self.phase_hook {
                hook(phase)?;
            }
            exit(phase);
        }
        Ok(())
    }
}

impl<S: CheckpointStore> CheckpointStore for Store<S> {
    fn before_regtest_commit(
        &mut self,
        id: &str,
        revision: u64,
        fields: &[String],
        actions: &[&str],
    ) -> Result<(), Error> {
        self.inner
            .before_regtest_commit(id, revision, fields, actions)
    }
    fn current(&self) -> Result<Option<[u8; 32]>, Error> {
        self.inner.current()
    }
    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), Error> {
        self.inner.compare_and_swap(expected, next)
    }
    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, Error> {
        self.inner.pending_checkpoint()
    }
    fn begin_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.exit_at(Phase::BeforePrepare)?;
        self.inner.begin_checkpoint(expected, next)?;
        self.exit_at(Phase::AfterPrepare)?;
        Ok(())
    }
    fn finish_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.exit_at(Phase::AfterStateCommit)?;
        self.inner.finish_checkpoint(expected, next)?;
        self.exit_at(Phase::AfterFinish)?;
        Ok(())
    }
    fn abort_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use purity_swap_runtime::CheckpointStore;
    use std::panic::{catch_unwind, AssertUnwindSafe};

    fn config(root: &std::path::Path, phase: &str) -> Config {
        serde_json::from_value(serde_json::json!({
            "phase":phase,"trade_id":"11".repeat(32),"fault_id":"22".repeat(32),
            "marker_path":root.join("fault-marker.json"),"continue_path":root.join("continue.json")
        }))
        .unwrap()
    }
    fn setup(root: &std::path::Path, phase: &str) -> (Controller, Store<SqliteCheckpointStore>) {
        std::fs::set_permissions(root, std::os::unix::fs::PermissionsExt::from_mode(0o700))
            .unwrap();
        let cfg = config(root, phase);
        let db = rusqlite::Connection::open(root.join("journal.sqlite")).unwrap();
        db.execute_batch("CREATE TABLE IF NOT EXISTS trades(id TEXT PRIMARY KEY, revision INTEGER); CREATE TABLE IF NOT EXISTS writer_fence(id INTEGER PRIMARY KEY, epoch INTEGER); INSERT OR IGNORE INTO writer_fence VALUES(1,37);").unwrap();
        db.execute(
            "INSERT OR IGNORE INTO trades VALUES(?,7)",
            [purity_swap_runtime::journal_trade_row(&[41; 32], &"11".repeat(32)).unwrap()],
        )
        .unwrap();
        drop(db);
        wrap(
            Some(&cfg),
            purity_swap_runtime::SqliteCheckpointStore::open(&root.join("checkpoint.sqlite"))
                .unwrap(),
            &root.join("journal.sqlite"),
            &[41; 32],
        )
        .unwrap()
    }

    #[test]
    fn inventory_grant_requires_one_kind_one_matching_trade_and_no_extra_authority() {
        let trade = "11".repeat(32);
        for field in [
            "maker_inventory",
            "maker_cancel_inventory",
            "maker_unreleased_inventory",
        ] {
            let grant = if field == "maker_unreleased_inventory" {
                json!({"trades":[trade]})
            } else {
                json!({"trades":[{"trade_id":trade,"policy":{}}]})
            };
            let valid = json!({field:grant});
            validate_grants(&valid, &trade).unwrap();
            for bad in [
                json!({}),
                json!({field:{"trades":[]}}),
                json!({field:{"trades":["00".repeat(32)]}}),
                json!({field:{"trades":[{"trade_id":"00".repeat(32)}]}}),
            ] {
                assert!(validate_grants(&bad, &trade).is_err());
            }
            for other in [
                "maker_inventory",
                "maker_cancel_inventory",
                "maker_unreleased_inventory",
                "relay_inbox",
                "funding_preparation",
                "watch_review",
            ] {
                if other == field {
                    continue;
                }
                let mut mixed = valid.clone();
                mixed[other] = json!({"trades":[]});
                assert!(validate_grants(&mixed, &trade).is_err());
            }
            let mut duplicate = valid;
            let item = duplicate[field]["trades"][0].clone();
            duplicate[field]["trades"]
                .as_array_mut()
                .unwrap()
                .push(item);
            assert!(validate_grants(&duplicate, &trade).is_err());
        }
    }

    #[test]
    fn unknown_phase_fields_and_noncanonical_ids_are_rejected() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(
            root.path(),
            std::os::unix::fs::PermissionsExt::from_mode(0o700),
        )
        .unwrap();
        config(root.path(), "before_prepare")
            .validate(&root.path().join("journal.sqlite"), &[41; 32])
            .unwrap();
        let base = serde_json::to_value(config(root.path(), "before_prepare")).unwrap();
        for (field, value) in [
            ("phase", serde_json::json!("unknown")),
            ("trade_id", serde_json::json!("AB".repeat(32))),
            ("fault_id", serde_json::json!("11")),
            ("approve", serde_json::json!(true)),
        ] {
            let mut raw = base.clone();
            raw[field] = value;
            let parsed = serde_json::from_value::<Config>(raw);
            assert!(
                parsed.is_err()
                    || parsed
                        .unwrap()
                        .validate(&root.path().join("journal.sqlite"), &[41; 32])
                        .is_err()
            );
        }
    }
    #[test]
    fn public_fixture_key_private_controls_and_colocated_paths_are_required() {
        let root = tempfile::tempdir().unwrap();
        let mut cfg = config(root.path(), "before_prepare");
        assert!(cfg
            .validate(&root.path().join("journal.sqlite"), &[42; 32])
            .is_err());
        cfg.continue_path = root.path().join("journal.sqlite");
        assert!(cfg
            .validate(&root.path().join("journal.sqlite"), &[41; 32])
            .is_err());
        cfg = config(root.path(), "before_prepare");
        std::fs::set_permissions(
            root.path(),
            std::os::unix::fs::PermissionsExt::from_mode(0o755),
        )
        .unwrap();
        assert!(cfg
            .validate(&root.path().join("journal.sqlite"), &[41; 32])
            .is_err());
    }
    #[test]
    fn disarmed_checkpoint_delegates_without_exiting() {
        let root = tempfile::tempdir().unwrap();
        let (controller, mut store) = setup(root.path(), "before_prepare");
        store.compare_and_swap(None, [1; 32]).unwrap();
        store.begin_checkpoint([1; 32], [2; 32]).unwrap();
        store.finish_checkpoint([1; 32], [2; 32]).unwrap();
        assert_eq!(store.current().unwrap(), Some([2; 32]));
        assert_eq!(store.pending_checkpoint().unwrap(), None);
        assert!(!controller.armed.load(std::sync::atomic::Ordering::SeqCst));
    }
    #[test]
    fn armed_checkpoint_exit_matches_exact_store_boundary() {
        for phase in [
            "before_prepare",
            "after_prepare",
            "after_state_commit",
            "after_finish",
        ] {
            let root = tempfile::tempdir().unwrap();
            let (controller, mut store) = setup(root.path(), phase);
            store.compare_and_swap(None, [1; 32]).unwrap();
            if phase == "after_state_commit" || phase == "after_finish" {
                store.begin_checkpoint([1; 32], [2; 32]).unwrap();
            }
            controller
                .armed
                .store(true, std::sync::atomic::Ordering::SeqCst);
            let exited = catch_unwind(AssertUnwindSafe(|| {
                if phase == "before_prepare" || phase == "after_prepare" {
                    store.begin_checkpoint([1; 32], [2; 32]).unwrap();
                } else {
                    store.finish_checkpoint([1; 32], [2; 32]).unwrap();
                }
            }));
            let code = exited.unwrap_err().downcast::<i32>().unwrap();
            assert_eq!(*code, config(root.path(), phase).phase.code());
            assert_eq!(
                store.current().unwrap(),
                Some(if phase == "after_finish" {
                    [2; 32]
                } else {
                    [1; 32]
                })
            );
            assert_eq!(
                store.pending_checkpoint().unwrap().is_some(),
                phase == "after_prepare" || phase == "after_state_commit"
            );
        }
    }
    #[test]
    fn writer_pause_hook_error_preserves_exact_boundary_and_disarms_once() {
        for phase in [
            "before_prepare",
            "after_prepare",
            "after_state_commit",
            "after_finish",
        ] {
            let root = tempfile::tempdir().unwrap();
            let (controller, store) = setup(root.path(), phase);
            let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
            let count = calls.clone();
            let expected = config(root.path(), phase).phase;
            let mut store = store.pause_before_exit(move |observed| {
                assert_eq!(observed, expected);
                count.fetch_add(1, Ordering::SeqCst);
                Err(Error::Storage)
            });
            store.compare_and_swap(None, [1; 32]).unwrap();
            store.begin_checkpoint([1; 32], [2; 32]).unwrap();
            store.finish_checkpoint([1; 32], [2; 32]).unwrap();
            assert_eq!(calls.load(Ordering::SeqCst), 0);
            if matches!(phase, "after_state_commit" | "after_finish") {
                store.begin_checkpoint([2; 32], [3; 32]).unwrap();
            }
            controller.armed.store(true, Ordering::SeqCst);
            let result = if matches!(phase, "before_prepare" | "after_prepare") {
                store.begin_checkpoint([2; 32], [3; 32])
            } else {
                store.finish_checkpoint([2; 32], [3; 32])
            };
            assert!(matches!(result, Err(Error::Storage)));
            assert_eq!(calls.load(Ordering::SeqCst), 1);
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
                matches!(phase, "after_prepare" | "after_state_commit")
            );
            assert!(!controller.armed.load(Ordering::SeqCst));
        }
    }

    #[test]
    fn approval_fault_consumes_durable_marker_and_restart_does_not_fault_again() {
        for phase in ["before_decision", "after_decision"] {
            let root = tempfile::tempdir().unwrap();
            let (controller, _) = setup(root.path(), phase);
            let cfg = config(root.path(), phase);
            let marker = cfg.marker_path.clone();
            let release = cfg.continue_path.clone();
            let packet = serde_json::to_vec(&cfg.packet()).unwrap();
            let child = std::thread::spawn(move || controller.authorize(&"11".repeat(32)));
            let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
            while !marker.is_file() {
                assert!(std::time::Instant::now() < until);
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            use std::io::Write;
            use std::os::unix::fs::OpenOptionsExt;
            let temporary = release.with_extension("tmp");
            std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(&temporary)
                .unwrap()
                .write_all(&packet)
                .unwrap();
            std::fs::rename(temporary, release).unwrap();
            assert!(child.join().is_err());
            let (restarted, _) = setup(root.path(), phase);
            assert!(restarted.authorize(&"11".repeat(32)));
            assert!(!restarted.armed.load(std::sync::atomic::Ordering::SeqCst));
            assert!(!restarted.authorize(&"33".repeat(32)));
        }
    }
    #[test]
    fn approval_revision_reads_sqlite_without_writer_takeover() {
        let root = tempfile::tempdir().unwrap();
        let (controller, _) = setup(root.path(), "before_prepare");
        let before = std::fs::read(root.path().join("journal.sqlite")).unwrap();
        assert!(controller.record_approval_revision(&"11".repeat(32), false));
        assert!(!controller.record_approval_revision(&"33".repeat(32), true));
        assert_eq!(
            std::fs::read(root.path().join("journal.sqlite")).unwrap(),
            before
        );
    }

    #[test]
    fn malformed_continue_does_not_authorize_or_arm_checkpoint() {
        let root = tempfile::tempdir().unwrap();
        let (controller, _) = setup(root.path(), "before_prepare");
        let cfg = config(root.path(), "before_prepare");
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(cfg.continue_path)
            .unwrap()
            .write_all(b"{}")
            .unwrap();
        assert!(!controller.authorize(&"11".repeat(32)));
        assert!(!controller.armed.load(std::sync::atomic::Ordering::SeqCst));
    }
}
