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
    Freeze,
    Queue,
    BeforeSign,
    AfterSign,
}
impl Stage {
    fn matches(self, fields: &[String], actions: &[&str]) -> bool {
        match self {
            Self::Queue => {
                fields.iter().map(String::as_str).eq(["funding_released"])
                    && actions == ["BROADCAST_FUNDING"]
            }
            Self::Freeze => {
                let required = ["frozen_funding", "funding_input_locators", "staged_at_utc"];
                let allowed = [
                    "first_funding_notice_event",
                    "first_funding_notice_event_id",
                    "first_funding_outpoint",
                    "frozen_funding",
                    "funding_input_locators",
                    "funding_released",
                    "peer_first_funding_confirmation",
                    "peer_ready_event",
                    "peer_ready_event_id",
                    "staged_at_utc",
                ];
                actions.is_empty()
                    && required
                        .iter()
                        .all(|name| fields.iter().any(|field| field == name))
                    && fields.iter().all(|name| allowed.contains(&name.as_str()))
                    && fields.windows(2).all(|pair| pair[0] < pair[1])
            }
            Self::BeforeSign | Self::AfterSign => false,
        }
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
        let error = "invalid public funding fault scope";
        let parent = journal.parent().ok_or(error)?;
        if (*key != [41; 32] && *key != [42; 32])
            || matches!(self.phase, Phase::BeforeDecision | Phase::AfterDecision)
            || (matches!(self.stage, Stage::BeforeSign | Stage::AfterSign)
                && self.phase != Phase::BeforePrepare)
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
            return Err("funding fault control binding rejected");
        }
        Ok(())
    }
    pub fn validate_grants(&self, fields: &Value) -> Result<(), &'static str> {
        let error = "public funding fault forbids extra grants";
        let grant_name = match self.stage {
            Stage::Freeze | Stage::BeforeSign | Stage::AfterSign => "funding_preparation",
            Stage::Queue => "funding_queue",
        };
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
            "public_regtest_funding_fault",
            grant_name,
        ];
        if fields
            .as_object()
            .ok_or(error)?
            .iter()
            .any(|(k, v)| !v.is_null() && !allowed.contains(&k.as_str()))
        {
            return Err(error);
        }
        let trades = fields[grant_name]["trades"].as_array().ok_or(error)?;
        if trades.len() != 1 || trades[0]["trade_id"] != self.trade_id {
            return Err(error);
        }
        Ok(())
    }
    pub fn signing_edge(&self, trade: &str, input_count: usize, edge: Stage) -> Result<(), Error> {
        if self.trade_id != trade || self.stage != edge {
            return Ok(());
        }
        let code = match edge {
            Stage::BeforeSign => 95,
            Stage::AfterSign => 96,
            _ => return Ok(()),
        };
        if !(1..=16).contains(&input_count) {
            return Err(Error::Conflict);
        }
        let packet = self.packet();
        if let Some(marker) = private_packet(&self.marker_path).map_err(|_| Error::Conflict)? {
            return if marker == packet
                && private_packet(&self.continue_path).map_err(|_| Error::Conflict)? == Some(packet)
            {
                Ok(())
            } else {
                Err(Error::Conflict)
            };
        }
        let mut marker = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&self.marker_path)
            .map_err(|_| Error::Storage)?;
        marker
            .write_all(&serde_json::to_vec(&packet).map_err(|_| Error::Storage)?)
            .and_then(|_| marker.sync_all())
            .map_err(|_| Error::Storage)?;
        println!(
            "{}",
            json!({"fixture_funding_sign_ready":{"packet":packet,"input_count":input_count}})
        );
        std::io::stdout().flush().map_err(|_| Error::Storage)?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            match private_packet(&self.continue_path).map_err(|_| Error::Conflict)? {
                Some(value) if value == packet => break,
                None if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
                _ => return Err(Error::Conflict),
            }
        }
        println!("{}", json!({"fixture_funding_sign_exit":{"stage":edge}}));
        std::io::stdout().flush().map_err(|_| Error::Storage)?;
        #[cfg(test)]
        std::panic::panic_any(code);
        #[cfg(not(test))]
        std::process::exit(code);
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
            json!({"fixture_funding_ready":{"packet":packet,"revision":revision,"fields":fields,"actions":actions}})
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

    fn config(root: &std::path::Path, stage: &str) -> Config {
        serde_json::from_value(json!({"stage":stage,"phase":"before_prepare","trade_id":"11".repeat(32),
            "fault_id":"22".repeat(32),"marker_path":root.join("marker"),"continue_path":root.join("continue")})).unwrap()
    }

    #[test]
    fn signing_scope_is_preparation_only_without_checkpoint_selection() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        for stage in ["before_sign", "after_sign"] {
            let cfg = config(root.path(), stage);
            cfg.validate(&journal, &checkpoint, &[41; 32]).unwrap();
            let grant = json!({"funding_preparation":{"trades":[{"trade_id":cfg.trade_id}]}});
            cfg.validate_grants(&grant).unwrap();
            assert!(cfg
                .validate_grants(&json!({"funding_queue":grant["funding_preparation"]}))
                .is_err());
            assert!(!cfg.stage.matches(
                &[
                    "frozen_funding".into(),
                    "funding_input_locators".into(),
                    "staged_at_utc".into()
                ],
                &[]
            ));
            for phase in [
                Phase::AfterPrepare,
                Phase::AfterStateCommit,
                Phase::AfterFinish,
            ] {
                let mut bad = cfg.clone();
                bad.phase = phase;
                assert!(bad.validate(&journal, &checkpoint, &[41; 32]).is_err());
            }
        }
    }

    #[test]
    fn signing_pause_targets_one_batch_edge_and_consumes_the_instance() {
        use std::panic::{catch_unwind, AssertUnwindSafe};
        for (edge, code) in [(Stage::BeforeSign, 95), (Stage::AfterSign, 96)] {
            let root = tempfile::tempdir().unwrap();
            std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
            let cfg = config(
                root.path(),
                if edge == Stage::BeforeSign {
                    "before_sign"
                } else {
                    "after_sign"
                },
            );
            cfg.signing_edge(&"33".repeat(32), 1, edge).unwrap();
            cfg.signing_edge(&cfg.trade_id, 1, Stage::Freeze).unwrap();
            assert!(!cfg.marker_path.exists());
            assert!(cfg.signing_edge(&cfg.trade_id, 0, edge).is_err());
            assert!(cfg.signing_edge(&cfg.trade_id, 17, edge).is_err());
            let c = cfg.clone();
            let control = std::thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(5);
                loop {
                    if private_packet(&c.marker_path).ok().flatten() == Some(c.packet()) {
                        break;
                    }
                    assert!(Instant::now() < deadline);
                    std::thread::sleep(Duration::from_millis(5));
                }
                let mut file =
                    tempfile::NamedTempFile::new_in(c.continue_path.parent().unwrap()).unwrap();
                file.write_all(&serde_json::to_vec(&c.packet()).unwrap())
                    .unwrap();
                file.as_file().sync_all().unwrap();
                file.persist_noclobber(&c.continue_path).unwrap();
            });
            let panic = catch_unwind(AssertUnwindSafe(|| {
                cfg.signing_edge(&cfg.trade_id, 1, edge).unwrap()
            }))
            .unwrap_err();
            control.join().unwrap();
            assert_eq!(panic.downcast_ref::<i32>(), Some(&code));
            cfg.signing_edge(&cfg.trade_id, 1, edge).unwrap();
            assert_eq!(cfg.packet().as_object().unwrap().len(), 4);
            std::fs::write(&cfg.continue_path, b"{}").unwrap();
            assert!(cfg.signing_edge(&cfg.trade_id, 1, edge).is_err());
        }
    }

    #[test]
    fn funding_selector_matches_only_freeze_or_queue_changes() {
        let names = |xs: &[&str]| xs.iter().map(|s| (*s).to_string()).collect::<Vec<_>>();
        let core = [
            "frozen_funding",
            "funding_input_locators",
            "funding_released",
            "staged_at_utc",
        ];
        assert!(Stage::Freeze.matches(&names(&core), &[]));
        // The binding commit can install peer evidence not yet present in the journal.
        let all = [
            "first_funding_notice_event",
            "first_funding_notice_event_id",
            "first_funding_outpoint",
            "frozen_funding",
            "funding_input_locators",
            "funding_released",
            "peer_first_funding_confirmation",
            "peer_ready_event",
            "peer_ready_event_id",
            "staged_at_utc",
        ];
        assert!(Stage::Freeze.matches(&names(&all), &[]));
        assert!(Stage::Freeze.matches(
            &names(&["frozen_funding", "funding_input_locators", "staged_at_utc"]),
            &[]
        ));
        assert!(Stage::Queue.matches(&names(&["funding_released"]), &["BROADCAST_FUNDING"]));
        for stage in [Stage::Freeze, Stage::Queue] {
            assert!(!stage.matches(&names(&["watch_cursors"]), &[]));
            assert!(!stage.matches(&names(&core), &["BROADCAST_FUNDING"]));
            assert!(!stage.matches(&names(&["funding_released"]), &[]));
            assert!(!stage.matches(
                &names(&["funding_released", "watch_cursors"]),
                &["BROADCAST_FUNDING"]
            ));
        }
        for omitted in ["frozen_funding", "funding_input_locators", "staged_at_utc"] {
            let partial = all
                .iter()
                .copied()
                .filter(|v| *v != omitted)
                .collect::<Vec<_>>();
            assert!(!Stage::Freeze.matches(&names(&partial), &[]));
        }
        let mut duplicate = all.to_vec();
        duplicate.push("staged_at_utc");
        assert!(!Stage::Freeze.matches(&names(&duplicate), &[]));
        assert!(!Stage::Queue.matches(
            &names(&["funding_released"]),
            &["BROADCAST_FUNDING", "BROADCAST_REFUND"]
        ));
    }

    #[test]
    fn funding_grant_scope_requires_one_matching_operation_and_trade() {
        let root = tempfile::tempdir().unwrap();
        for (stage, grant) in [
            ("freeze", "funding_preparation"),
            ("queue", "funding_queue"),
        ] {
            let cfg = config(root.path(), stage);
            let mut good = json!({});
            good[grant] = json!({"trades":[{"trade_id":cfg.trade_id}]});
            cfg.validate_grants(&good).unwrap();
            for field in [
                "funding_dispatch_policy",
                "cpfp_preparation",
                "cancel_preparation",
                "refund_preparation",
                "second_redeem_preparation",
                "relay_inbox",
                "relay_outbox",
                "order_negotiation",
                "watch_review",
                "maker_inventory",
                "public_regtest_reveal_fault",
                "future_grant",
            ] {
                let mut bad = good.clone();
                bad[field] = json!([]);
                assert!(cfg.validate_grants(&bad).is_err(), "{field}");
            }
            let other = if stage == "freeze" {
                "funding_queue"
            } else {
                "funding_preparation"
            };
            let mut both = good.clone();
            both[other] = good[grant].clone();
            assert!(cfg.validate_grants(&both).is_err());
            for trades in [
                json!([]),
                json!([{"trade_id":"33".repeat(32)}]),
                json!([{"trade_id":cfg.trade_id},{"trade_id":cfg.trade_id}]),
            ] {
                let mut bad = good.clone();
                bad[grant]["trades"] = trades;
                assert!(cfg.validate_grants(&bad).is_err());
            }
            assert!(cfg.validate_grants(&json!({})).is_err());
        }
    }

    #[test]
    fn funding_controls_are_private_bounded_and_bound_before_writer() {
        let root = tempfile::tempdir().unwrap();
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let cfg = config(root.path(), "freeze");
        let journal = root.path().join("journal.sqlite");
        let checkpoint = root.path().join("checkpoint.sqlite");
        for key in [[41; 32], [42; 32]] {
            cfg.validate(&journal, &checkpoint, &key).unwrap();
        }
        assert!(cfg.validate(&journal, &checkpoint, &[43; 32]).is_err());
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
        std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let raw = serde_json::to_value(&cfg).unwrap();
        for (field, value) in [
            ("stage", json!("unknown")),
            ("phase", json!("unknown")),
            ("trade_id", json!("AB".repeat(32))),
            ("fault_id", json!("11")),
            ("approve", json!(true)),
        ] {
            let mut bad = raw.clone();
            bad[field] = value;
            let parsed = serde_json::from_value::<Config>(bad);
            assert!(
                parsed.is_err()
                    || parsed
                        .unwrap()
                        .validate(&journal, &checkpoint, &[41; 32])
                        .is_err()
            );
        }
        let mut symlinked = cfg.clone();
        symlinked.marker_path = root.path().join("link");
        std::os::unix::fs::symlink(&journal, &symlinked.marker_path).unwrap();
        assert!(symlinked
            .validate(&journal, &checkpoint, &[41; 32])
            .is_err());
        for phase in [Phase::BeforeDecision, Phase::AfterDecision] {
            let mut bad = cfg.clone();
            bad.phase = phase;
            assert!(bad.validate(&journal, &checkpoint, &[41; 32]).is_err());
        }
        for target in [&journal, &checkpoint, &cfg.continue_path] {
            let mut bad = cfg.clone();
            bad.marker_path = target.clone();
            assert!(bad.validate(&journal, &checkpoint, &[41; 32]).is_err());
        }
        std::fs::write(
            &cfg.continue_path,
            serde_json::to_vec(&cfg.packet()).unwrap(),
        )
        .unwrap();
        std::fs::set_permissions(&cfg.continue_path, std::fs::Permissions::from_mode(0o600))
            .unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
        std::fs::write(&cfg.marker_path, serde_json::to_vec(&cfg.packet()).unwrap()).unwrap();
        std::fs::set_permissions(&cfg.marker_path, std::fs::Permissions::from_mode(0o600)).unwrap();
        cfg.validate(&journal, &checkpoint, &[41; 32]).unwrap();
        let mut other = cfg.clone();
        other.stage = Stage::Queue;
        assert!(other.validate(&journal, &checkpoint, &[41; 32]).is_err());
        std::fs::set_permissions(&cfg.marker_path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
        std::fs::set_permissions(&cfg.marker_path, std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::write(&cfg.marker_path, vec![b' '; 1025]).unwrap();
        assert!(cfg.validate(&journal, &checkpoint, &[41; 32]).is_err());
    }

    #[test]
    fn funding_hook_targets_one_trade_and_fires_once_at_each_checkpoint_phase() {
        use purity_swap_runtime::SqliteCheckpointStore;
        use std::panic::{catch_unwind, AssertUnwindSafe};
        for (stage, phase) in ["freeze", "queue"].into_iter().flat_map(|stage| {
            [
                Phase::BeforePrepare,
                Phase::AfterPrepare,
                Phase::AfterStateCommit,
                Phase::AfterFinish,
            ]
            .into_iter()
            .map(move |phase| (stage, phase))
        }) {
            let root = tempfile::tempdir().unwrap();
            std::fs::set_permissions(root.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
            let mut cfg = config(root.path(), stage);
            cfg.phase = phase;
            let journal = root.path().join("journal.sqlite");
            let pin = root.path().join("checkpoint.sqlite");
            let db = rusqlite::Connection::open(&journal).unwrap();
            db.execute_batch("CREATE TABLE trades(id TEXT PRIMARY KEY, revision INTEGER)")
                .unwrap();
            db.execute(
                "INSERT INTO trades VALUES(?,7)",
                [purity_swap_runtime::journal_trade_row(&[41; 32], &cfg.trade_id).unwrap()],
            )
            .unwrap();
            drop(db);
            let mut checkpoint = SqliteCheckpointStore::open(&pin).unwrap();
            checkpoint.compare_and_swap(None, [1; 32]).unwrap();
            let mut store = wrap(Some(&cfg), checkpoint, &journal, &pin, &[41; 32]).unwrap();
            let fields: Vec<String> = if stage == "queue" {
                vec!["funding_released".into()]
            } else {
                [
                    "frozen_funding",
                    "funding_input_locators",
                    "funding_released",
                    "staged_at_utc",
                ]
                .into_iter()
                .map(String::from)
                .collect()
            };
            let actions: &[&str] = if stage == "queue" {
                &["BROADCAST_FUNDING"]
            } else {
                &[]
            };
            store
                .before_regtest_commit(&"33".repeat(32), 7, &fields, actions)
                .unwrap();
            store
                .before_regtest_commit(&cfg.trade_id, 7, &["watch_cursors".into()], &[])
                .unwrap();
            assert!(!cfg.marker_path.exists());
            assert!(!store.armed.load(Ordering::SeqCst));
            assert!(store
                .before_regtest_commit(&cfg.trade_id, 8, &fields, actions)
                .is_err());
            assert!(!cfg.marker_path.exists());
            let copy = cfg.clone();
            let control = std::thread::spawn(move || {
                let limit = Instant::now() + Duration::from_secs(5);
                while !copy.marker_path.exists() {
                    assert!(Instant::now() < limit);
                    std::thread::sleep(Duration::from_millis(10));
                }
                let temporary = copy.continue_path.with_extension("tmp");
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&temporary)
                    .unwrap();
                file.write_all(&serde_json::to_vec(&copy.packet()).unwrap())
                    .unwrap();
                file.sync_all().unwrap();
                std::fs::rename(temporary, &copy.continue_path).unwrap();
            });
            store
                .before_regtest_commit(&cfg.trade_id, 7, &fields, actions)
                .unwrap();
            control.join().unwrap();
            assert!(store.armed.load(Ordering::SeqCst));
            assert!(catch_unwind(AssertUnwindSafe(|| {
                store.begin_checkpoint([1; 32], [2; 32]).unwrap();
                store.finish_checkpoint([1; 32], [2; 32]).unwrap();
            }))
            .is_err());
            assert!(!store.armed.load(Ordering::SeqCst));
            drop(store);
            let mut reopened = wrap(
                Some(&cfg),
                SqliteCheckpointStore::open(&pin).unwrap(),
                &journal,
                &pin,
                &[41; 32],
            )
            .unwrap();
            reopened
                .before_regtest_commit(&cfg.trade_id, 7, &fields, actions)
                .unwrap();
            assert!(!reopened.armed.load(Ordering::SeqCst));
        }
    }
}
