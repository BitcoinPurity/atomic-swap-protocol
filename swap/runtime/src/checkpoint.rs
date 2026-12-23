use crate::Error;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use std::path::Path;

pub type PendingCheckpoint = ([u8; 32], [u8; 32]);

/// The implementation must live in a failure domain independent of the swap
/// journal. Rolling this store back together with the journal defeats the gate.
/// Each transition operation must be atomic and durable: a successful begin
/// remains visible after a crash, and finish/abort must verify the exact pair.
pub trait CheckpointStore {
    #[cfg(feature = "regtest-fault-injection")]
    fn after_regtest_journal_file_create(&mut self) -> Result<(), Error> {
        Ok(())
    }
    #[cfg(feature = "regtest-fault-injection")]
    fn before_regtest_commit(
        &mut self,
        _id: &str,
        _revision: u64,
        _fields: &[String],
        _actions: &[&str],
    ) -> Result<(), Error> {
        Ok(())
    }
    fn current(&self) -> Result<Option<[u8; 32]>, Error>;
    fn compare_and_swap(&mut self, expected: Option<[u8; 32]>, next: [u8; 32])
        -> Result<(), Error>;
    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, Error>;
    fn begin_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error>;
    fn finish_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error>;
    fn abort_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error>;
}

/// Reference store for a separately protected volume. Its path must not be
/// included in backups or restore operations for the swap journal.
pub struct SqliteCheckpointStore {
    connection: Connection,
}

impl SqliteCheckpointStore {
    pub fn open(path: &Path) -> Result<Self, Error> {
        Self::open_after_file_create(path, || Ok(()))
    }

    #[cfg(feature = "regtest-fault-injection")]
    pub fn open_with_regtest_after_file_create<F: FnOnce() -> Result<(), Error>>(
        path: &Path,
        after_create: F,
    ) -> Result<Self, Error> {
        Self::open_after_file_create(path, after_create)
    }

    fn open_after_file_create<F: FnOnce() -> Result<(), Error>>(
        path: &Path,
        after_create: F,
    ) -> Result<Self, Error> {
        let mut file = std::fs::OpenOptions::new();
        file.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            file.mode(0o600);
        }
        match file.open(path) {
            Ok(_) => after_create()?,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(Error::Storage),
        }
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|_| Error::Storage)?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| Error::Storage)?;
        connection
            .execute_batch(
                "PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; \
                 CREATE TABLE IF NOT EXISTS checkpoint(id INTEGER PRIMARY KEY CHECK(id=1), digest BLOB NOT NULL CHECK(length(digest)=32)); \
                 CREATE TABLE IF NOT EXISTS takeover_pending(id INTEGER PRIMARY KEY CHECK(id=1), previous BLOB NOT NULL CHECK(length(previous)=32), next BLOB NOT NULL CHECK(length(next)=32));",
            )
            .map_err(|_| Error::Storage)?;
        Ok(Self { connection })
    }
}

impl CheckpointStore for SqliteCheckpointStore {
    fn current(&self) -> Result<Option<[u8; 32]>, Error> {
        let raw: Option<Vec<u8>> = self
            .connection
            .query_row("SELECT digest FROM checkpoint WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        raw.map(|bytes| bytes.try_into().map_err(|_| Error::Storage))
            .transpose()
    }

    fn compare_and_swap(
        &mut self,
        expected: Option<[u8; 32]>,
        next: [u8; 32],
    ) -> Result<(), Error> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: Option<Vec<u8>> = tx
            .query_row("SELECT digest FROM checkpoint WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        let pending: Option<i64> = tx
            .query_row("SELECT id FROM takeover_pending WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        if pending.is_some()
            || current.as_deref() != expected.as_ref().map(|digest| digest.as_slice())
        {
            return Err(Error::Conflict);
        }
        if expected.is_some() {
            tx.execute(
                "UPDATE checkpoint SET digest=?1 WHERE id=1",
                params![next.as_slice()],
            )
            .map_err(|_| Error::Storage)?;
        } else {
            tx.execute(
                "INSERT INTO checkpoint(id,digest) VALUES(1,?1)",
                params![next.as_slice()],
            )
            .map_err(|_| Error::Storage)?;
        }
        tx.commit().map_err(|_| Error::Storage)
    }

    fn pending_checkpoint(&self) -> Result<Option<PendingCheckpoint>, Error> {
        let raw: Option<(Vec<u8>, Vec<u8>)> = self
            .connection
            .query_row(
                "SELECT previous,next FROM takeover_pending WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?;
        raw.map(|(previous, next)| {
            Ok((
                previous.try_into().map_err(|_| Error::Storage)?,
                next.try_into().map_err(|_| Error::Storage)?,
            ))
        })
        .transpose()
    }

    fn begin_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: Option<Vec<u8>> = tx
            .query_row("SELECT digest FROM checkpoint WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        let pending: Option<i64> = tx
            .query_row("SELECT id FROM takeover_pending WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| Error::Storage)?;
        if current.as_deref() != Some(expected.as_slice()) || pending.is_some() {
            return Err(Error::Conflict);
        }
        tx.execute(
            "INSERT INTO takeover_pending(id,previous,next) VALUES(1,?1,?2)",
            params![expected.as_slice(), next.as_slice()],
        )
        .map_err(|_| Error::Storage)?;
        tx.commit().map_err(|_| Error::Storage)
    }

    fn finish_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.complete_checkpoint(expected, next, true)
    }

    fn abort_checkpoint(&mut self, expected: [u8; 32], next: [u8; 32]) -> Result<(), Error> {
        self.complete_checkpoint(expected, next, false)
    }
}

impl SqliteCheckpointStore {
    fn complete_checkpoint(
        &mut self,
        expected: [u8; 32],
        next: [u8; 32],
        committed: bool,
    ) -> Result<(), Error> {
        let tx = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        let current: Vec<u8> = tx
            .query_row("SELECT digest FROM checkpoint WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(|_| Error::Storage)?;
        let pending: Option<(Vec<u8>, Vec<u8>)> = tx
            .query_row(
                "SELECT previous,next FROM takeover_pending WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|_| Error::Storage)?;
        if current.as_slice() != expected
            || pending.as_ref().is_none_or(|(previous, following)| {
                previous.as_slice() != expected || following.as_slice() != next
            })
        {
            return Err(Error::Conflict);
        }
        if committed {
            tx.execute(
                "UPDATE checkpoint SET digest=?1 WHERE id=1",
                params![next.as_slice()],
            )
            .map_err(|_| Error::Storage)?;
        }
        tx.execute("DELETE FROM takeover_pending WHERE id=1", [])
            .map_err(|_| Error::Storage)?;
        tx.commit().map_err(|_| Error::Storage)
    }
}
