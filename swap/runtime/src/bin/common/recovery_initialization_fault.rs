use purity_swap_runtime::{CheckpointStore, Error, PendingCheckpoint};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::io::Write;

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    BeforeCheckpointOpen,
    AfterCheckpointFileCreate,
    AfterCheckpointOpen,
    AfterJournalFileCreate,
    BeforeInitialCas,
    AfterInitialCas,
    AfterGuardCreate,
}

impl Phase {
    fn code(self) -> i32 {
        match self {
            Self::BeforeCheckpointOpen => 101,
            Self::AfterCheckpointFileCreate => 102,
            Self::AfterCheckpointOpen => 103,
            Self::AfterJournalFileCreate => 104,
            Self::BeforeInitialCas => 105,
            Self::AfterInitialCas => 106,
            Self::AfterGuardCreate => 107,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub phase: Phase,
    trade_id: String,
    package_sha256: String,
}

impl Config {
    pub fn validate(&self, key: &[u8; 32], backup: &[u8; 32]) -> Result<(), &'static str> {
        super::recovery_import_fault::validate_binding(
            key,
            backup,
            &self.trade_id,
            &self.package_sha256,
        )
    }
    pub fn bind(&self, bytes: &[u8], trade: &str) -> Result<(), &'static str> {
        super::recovery_import_fault::bind_package(
            bytes,
            trade,
            &self.trade_id,
            &self.package_sha256,
        )
    }
    pub fn exit_at(&self, phase: Phase) {
        exit_at(Some(self.phase), phase);
    }
}

fn exit_at(configured: Option<Phase>, phase: Phase) {
    if configured != Some(phase) {
        return;
    }
    println!(
        "{}",
        json!({"fixture_initialization_exit":{"phase":phase,"ordinal":1}})
    );
    std::io::stdout().flush().expect("fault marker flush");
    #[cfg(test)]
    std::panic::panic_any(phase.code());
    #[cfg(not(test))]
    std::process::exit(phase.code());
}

pub struct Store<S: CheckpointStore> {
    inner: S,
    phase: Option<Phase>,
}

impl<S: CheckpointStore> Store<S> {
    pub fn new(inner: S, phase: Option<Phase>) -> Self {
        Self { inner, phase }
    }
}

impl<S: CheckpointStore> CheckpointStore for Store<S> {
    fn after_regtest_journal_file_create(&mut self) -> Result<(), Error> {
        self.inner.after_regtest_journal_file_create()?;
        exit_at(self.phase, Phase::AfterJournalFileCreate);
        Ok(())
    }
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
        if expected.is_none() {
            exit_at(self.phase, Phase::BeforeInitialCas);
        }
        self.inner.compare_and_swap(expected, next)?;
        if expected.is_none() {
            exit_at(self.phase, Phase::AfterInitialCas);
        }
        Ok(())
    }
    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, Error> {
        self.inner.pending_checkpoint()
    }
    fn begin_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.inner.begin_checkpoint(expected, next)
    }
    fn finish_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.inner.finish_checkpoint(expected, next)
    }
    fn abort_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.inner.abort_checkpoint(expected, next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bitcoin::hashes::{sha256, Hash};
    use purity_swap_runtime::SqliteCheckpointStore;

    #[test]
    fn initialization_scope_has_seven_exact_points_and_no_extra_authority() {
        let bytes = b"encrypted test fixture\n";
        let trade = "11".repeat(32);
        for phase in [
            "before_checkpoint_open",
            "after_checkpoint_file_create",
            "after_checkpoint_open",
            "after_journal_file_create",
            "before_initial_cas",
            "after_initial_cas",
            "after_guard_create",
        ] {
            let cfg: Config=serde_json::from_value(json!({"phase":phase,"trade_id":trade,"package_sha256":sha256::Hash::hash(bytes).to_string()})).unwrap();
            cfg.validate(&[42; 32], &[59; 32]).unwrap();
            cfg.bind(bytes, &trade).unwrap();
            assert!(cfg.validate(&[43; 32], &[59; 32]).is_err());
            assert!(cfg.validate(&[42; 32], &[58; 32]).is_err());
            assert!(cfg.bind(b"encrypted test fixture", &trade).is_err());
            assert!(cfg.bind(bytes, &"22".repeat(32)).is_err());
            let bad = json!({"phase":phase,"trade_id":trade,"package_sha256":"22".repeat(32),"approve":true});
            assert!(serde_json::from_value::<Config>(bad).is_err());
        }
        for phase in [
            "after_finish",
            "before_prepare",
            "before_decision",
            "before_sign",
        ] {
            assert!(serde_json::from_value::<Config>(
                json!({"phase":phase,"trade_id":trade,"package_sha256":"22".repeat(32)})
            )
            .is_err());
        }
    }

    #[test]
    fn initial_cas_exits_bracket_only_the_exact_first_digest() {
        for phase in [Phase::BeforeInitialCas, Phase::AfterInitialCas] {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("checkpoint.sqlite");
            let mut store = Store::new(SqliteCheckpointStore::open(&path).unwrap(), Some(phase));
            let exited = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                store.compare_and_swap(None, [8; 32])
            }));
            assert_eq!(
                *exited.unwrap_err().downcast::<i32>().unwrap(),
                phase.code()
            );
            assert_eq!(
                store.current().unwrap(),
                if phase == Phase::AfterInitialCas {
                    Some([8; 32])
                } else {
                    None
                }
            );
            assert!(store.pending_checkpoint().unwrap().is_none());
            if phase == Phase::AfterInitialCas {
                store.compare_and_swap(Some([8; 32]), [9; 32]).unwrap();
                assert_eq!(store.current().unwrap(), Some([9; 32]));
            }
        }
    }
}
