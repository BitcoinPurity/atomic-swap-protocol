use super::native_inventory_fault::{private_packet, Phase, Store};
use purity_swap_runtime::CheckpointStore;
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

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    phase: Phase,
    pub trade_id: String,
    fault_id: String,
    pub marker_path: PathBuf,
    pub continue_path: PathBuf,
}
fn hex_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
impl Config {
    fn packet(&self) -> Value {
        json!({"operation":"recovery_authorization","phase":self.phase,
            "trade_id":self.trade_id,"fault_id":self.fault_id})
    }
    pub fn validate(&self, journal: &Path, key: &[u8; 32]) -> Result<(), &'static str> {
        let error = "invalid public recovery fault scope";
        let parent = journal.parent().ok_or(error)?;
        if (*key != [41; 32] && *key != [42; 32])
            || !hex_id(&self.trade_id)
            || !hex_id(&self.fault_id)
            || !journal.is_absolute()
            || [&self.marker_path, &self.continue_path].iter().any(|path| {
                !path.is_absolute() || path.parent() != Some(parent) || *path == journal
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
        if marker.as_ref().is_some_and(|value| *value != self.packet())
            || continuation
                .as_ref()
                .is_some_and(|value| *value != self.packet())
            || (marker.is_none() && continuation.is_some())
        {
            return Err(error);
        }
        Ok(())
    }
}
pub struct Controller {
    config: Option<Config>,
    armed: Arc<AtomicBool>,
}
impl Controller {
    pub fn authorize(&self, trade: &str, context: &str) -> bool {
        let Some(config) = &self.config else {
            return true;
        };
        if trade != config.trade_id || !hex_id(context) {
            return false;
        }
        let packet = config.packet();
        match private_packet(&config.marker_path) {
            Ok(Some(marker)) => {
                return marker == packet
                    && private_packet(&config.continue_path) == Ok(Some(packet))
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
            .write_all(&serde_json::to_vec(&packet).expect("public recovery fault packet"))
            .is_err()
            || marker.sync_all().is_err()
            || fs::File::open(config.marker_path.parent().expect("validated parent"))
                .and_then(|parent| parent.sync_all())
                .is_err()
        {
            return false;
        }
        println!(
            "{}",
            json!({"fixture_recovery_authorization_ready":{"fault":packet,"context":context}})
        );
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
        if config.phase == Phase::BeforeDecision {
            decision_exit(config.phase, 91);
        }
        let approved = true;
        if config.phase == Phase::AfterDecision {
            decision_exit(config.phase, 92);
        }
        self.armed.store(true, Ordering::SeqCst);
        approved
    }
}
fn decision_exit(phase: Phase, code: i32) -> ! {
    println!("{}", json!({"fixture_recovery_authorization_exit":phase}));
    std::io::stdout().flush().expect("fault exit flush");
    #[cfg(test)]
    std::panic::panic_any(code);
    #[cfg(not(test))]
    std::process::exit(code);
}
pub fn wrap<S: CheckpointStore>(config: Option<&Config>, inner: S) -> (Controller, Store<S>) {
    let armed = Arc::new(AtomicBool::new(false));
    (
        Controller {
            config: config.cloned(),
            armed: armed.clone(),
        },
        Store::new(inner, config.map(|c| c.phase), armed),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use purity_swap_runtime::{CheckpointStore, SqliteCheckpointStore};
    use std::panic::{catch_unwind, AssertUnwindSafe};

    fn config(root: &Path, phase: &str) -> Config {
        serde_json::from_value(json!({
            "phase":phase,"trade_id":"11".repeat(32),"fault_id":"22".repeat(32),
            "marker_path":root.join("fault.json"),"continue_path":root.join("continue.json")
        }))
        .unwrap()
    }
    fn setup(root: &Path, phase: &str) -> (Controller, Store<SqliteCheckpointStore>) {
        fs::set_permissions(root, fs::Permissions::from_mode(0o700)).unwrap();
        wrap(
            Some(&config(root, phase)),
            SqliteCheckpointStore::open(&root.join("checkpoint.sqlite")).unwrap(),
        )
    }
    fn release(cfg: &Config) {
        let temporary = cfg.continue_path.with_extension("tmp");
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temporary)
            .unwrap();
        file.write_all(&serde_json::to_vec(&cfg.packet()).unwrap())
            .unwrap();
        file.sync_all().unwrap();
        fs::rename(temporary, &cfg.continue_path).unwrap();
    }
    #[test]
    fn recovery_fault_requires_public_keys_private_bound_controls_and_canonical_ids() {
        let root = tempfile::tempdir().unwrap();
        fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let cfg = config(root.path(), "before_prepare");
        let journal = root.path().join("journal.sqlite");
        for key in [[41; 32], [42; 32]] {
            cfg.validate(&journal, &key).unwrap();
        }
        assert!(cfg.validate(&journal, &[43; 32]).is_err());
        let base = serde_json::to_value(&cfg).unwrap();
        for (field, value) in [
            ("phase", json!("unknown")),
            ("trade_id", json!("AB".repeat(32))),
            ("fault_id", json!("short")),
            ("approve", json!(true)),
            ("marker_path", json!(journal)),
            ("continue_path", json!(cfg.marker_path)),
            ("marker_path", json!(root.path().join("../outside.json"))),
        ] {
            let mut bad = base.clone();
            bad[field] = value;
            let parsed = serde_json::from_value::<Config>(bad);
            assert!(parsed.is_err() || parsed.unwrap().validate(&journal, &[41; 32]).is_err());
        }
        fs::write(&cfg.continue_path, b"{}").unwrap();
        fs::set_permissions(&cfg.continue_path, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(cfg.validate(&journal, &[41; 32]).is_err());
    }
    #[test]
    fn recovery_fault_rejects_symlinks_public_controls_and_unbound_restarts() {
        for case in [
            "symlink",
            "public",
            "oversize",
            "unbound",
            "continuation_only",
        ] {
            let root = tempfile::tempdir().unwrap();
            fs::set_permissions(root.path(), fs::Permissions::from_mode(0o700)).unwrap();
            let cfg = config(root.path(), "before_prepare");
            match case {
                "symlink" => {
                    std::os::unix::fs::symlink(root.path().join("absent"), &cfg.marker_path)
                        .unwrap()
                }
                "public" => {
                    fs::write(&cfg.marker_path, b"{}").unwrap();
                    fs::set_permissions(&cfg.marker_path, fs::Permissions::from_mode(0o644))
                        .unwrap();
                }
                "oversize" => {
                    fs::write(&cfg.marker_path, vec![b' '; 1025]).unwrap();
                    fs::set_permissions(&cfg.marker_path, fs::Permissions::from_mode(0o600))
                        .unwrap();
                }
                "unbound" => {
                    fs::write(&cfg.marker_path, b"{}").unwrap();
                    fs::set_permissions(&cfg.marker_path, fs::Permissions::from_mode(0o600))
                        .unwrap();
                }
                "continuation_only" => release(&cfg),
                _ => unreachable!(),
            }
            assert!(cfg
                .validate(&root.path().join("journal.sqlite"), &[41; 32])
                .is_err());
        }
    }
    #[test]
    fn checkpoint_is_unarmed_until_the_bound_authorization_callback() {
        let root = tempfile::tempdir().unwrap();
        let (controller, mut store) = setup(root.path(), "before_prepare");
        store.compare_and_swap(None, [1; 32]).unwrap();
        store.begin_checkpoint([1; 32], [2; 32]).unwrap();
        store.finish_checkpoint([1; 32], [2; 32]).unwrap();
        assert_eq!(store.current().unwrap(), Some([2; 32]));
        assert!(!controller.authorize(&"33".repeat(32), &"44".repeat(32)));
        assert!(!controller.armed.load(Ordering::SeqCst));
        assert!(!root.path().join("fault.json").exists());
    }
    #[test]
    fn recovery_callback_faults_and_checkpoint_phases_are_one_shot_on_reopen() {
        for (phase, code) in [
            ("before_decision", 91),
            ("after_decision", 92),
            ("before_prepare", 81),
            ("after_prepare", 83),
            ("after_state_commit", 82),
            ("after_finish", 84),
        ] {
            let root = tempfile::tempdir().unwrap();
            let (controller, mut store) = setup(root.path(), phase);
            store.compare_and_swap(None, [1; 32]).unwrap();
            if matches!(phase, "after_state_commit" | "after_finish") {
                store.begin_checkpoint([1; 32], [2; 32]).unwrap();
            }
            let cfg = config(root.path(), phase);
            let marker = cfg.marker_path.clone();
            let releaser = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(2);
                while !marker.is_file() {
                    assert!(Instant::now() < deadline);
                    std::thread::sleep(Duration::from_millis(5));
                }
                release(&cfg);
            });
            let fault = catch_unwind(AssertUnwindSafe(|| {
                assert!(controller.authorize(&"11".repeat(32), &"44".repeat(32)));
                if matches!(phase, "before_prepare" | "after_prepare") {
                    store.begin_checkpoint([1; 32], [2; 32]).unwrap();
                } else if matches!(phase, "after_state_commit" | "after_finish") {
                    store.finish_checkpoint([1; 32], [2; 32]).unwrap();
                }
            }));
            releaser.join().unwrap();
            assert_eq!(*fault.unwrap_err().downcast::<i32>().unwrap(), code);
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
                matches!(phase, "after_prepare" | "after_state_commit")
            );
            let (restarted, _) = setup(root.path(), phase);
            assert!(restarted.authorize(&"11".repeat(32), &"55".repeat(32)));
            assert!(!restarted.armed.load(Ordering::SeqCst));
        }
    }
    #[test]
    fn malformed_release_refuses_authorization_without_arming_checkpoint() {
        let root = tempfile::tempdir().unwrap();
        let (controller, _) = setup(root.path(), "before_prepare");
        let cfg = config(root.path(), "before_prepare");
        fs::write(&cfg.continue_path, b"{}").unwrap();
        fs::set_permissions(&cfg.continue_path, fs::Permissions::from_mode(0o600)).unwrap();
        assert!(!controller.authorize(&"11".repeat(32), &"44".repeat(32)));
        assert!(!controller.armed.load(Ordering::SeqCst));
    }

    #[test]
    fn journal_reopen_rejects_ambiguous_prepare_and_recovers_committed_state() {
        for phase in [
            "before_prepare",
            "after_prepare",
            "after_state_commit",
            "after_finish",
        ] {
            let root = tempfile::tempdir().unwrap();
            let (controller, store) = setup(root.path(), phase);
            let path = root.path().join("journal.sqlite");
            let checkpoint = root.path().join("checkpoint.sqlite");
            let trade = "11".repeat(32);
            let mut journal =
                purity_swap_runtime::Journal::create_guarded(&path, &[41; 32], store).unwrap();
            journal
                .commit(&trade, 0, &json!({"local_note":"before"}), &[])
                .unwrap();
            let cfg = config(root.path(), phase);
            let marker = cfg.marker_path.clone();
            let releaser = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(2);
                while !marker.is_file() {
                    assert!(Instant::now() < deadline);
                    std::thread::sleep(Duration::from_millis(5));
                }
                release(&cfg);
            });
            assert!(controller.authorize(&trade, &"44".repeat(32)));
            releaser.join().unwrap();
            assert!(catch_unwind(AssertUnwindSafe(|| {
                journal
                    .commit(&trade, 1, &json!({"local_note":"after"}), &[])
                    .unwrap();
            }))
            .is_err());
            drop(journal);
            let before = fs::read(&path).unwrap();
            let before_checkpoint = fs::read(&checkpoint).unwrap();
            let reopened = purity_swap_runtime::Journal::open_guarded(
                &path,
                &[41; 32],
                SqliteCheckpointStore::open(&checkpoint).unwrap(),
            );
            if phase == "after_prepare" {
                assert!(reopened.is_err());
                assert_eq!(fs::read(&path).unwrap(), before);
                assert_eq!(fs::read(&checkpoint).unwrap(), before_checkpoint);
            } else {
                let restored = reopened.unwrap().load(&trade).unwrap().unwrap();
                let committed = phase != "before_prepare";
                assert_eq!(restored.0, if committed { 2 } else { 1 });
                assert_eq!(
                    restored.1,
                    json!({"local_note":if committed {"after"} else {"before"}})
                );
                assert!(SqliteCheckpointStore::open(&checkpoint)
                    .unwrap()
                    .pending_checkpoint()
                    .unwrap()
                    .is_none());
            }
        }
    }
}
