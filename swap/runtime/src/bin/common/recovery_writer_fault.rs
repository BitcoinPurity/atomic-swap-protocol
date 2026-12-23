use super::native_inventory_fault::{private_packet, Phase, Store};
use purity_swap_runtime::{CheckpointStore, Error, Journal};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{atomic::AtomicBool, Arc},
    time::{Duration, Instant},
};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    phase: Phase,
    pub trade_id: String,
    checkpoint_digest: String,
    pub pause: Option<Pause>,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pause {
    fault_id: String,
    pub marker_path: PathBuf,
    pub continue_path: PathBuf,
}

fn canonical(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn validate_subject(
    path: &Path,
    key: &[u8; 32],
    trade: &str,
    digest: &str,
) -> Result<(), &'static str> {
    if ![[41; 32], [42; 32]].contains(key)
        || !canonical(trade)
        || !canonical(digest)
        || Journal::inspect_trade_read_only(path, key, trade)
            .map_err(|_| "public writer trade unavailable")?
            .is_none()
    {
        return Err("invalid public writer subject");
    }
    Ok(())
}

impl Config {
    pub fn validate(&self, path: &Path, key: &[u8; 32]) -> Result<(), &'static str> {
        validate_subject(path, key, &self.trade_id, &self.checkpoint_digest)?;
        if !matches!(
            self.phase,
            Phase::BeforePrepare
                | Phase::AfterPrepare
                | Phase::AfterStateCommit
                | Phase::AfterFinish
        ) {
            return Err("invalid public writer fault scope");
        }
        if let Some(pause) = &self.pause {
            let parent = path.parent().ok_or("writer pause parent required")?;
            if !canonical(&pause.fault_id)
                || pause.marker_path == pause.continue_path
                || [&pause.marker_path, &pause.continue_path]
                    .iter()
                    .any(|p| !p.is_absolute() || p.parent() != Some(parent) || p.as_path() == path)
                || private_packet(&pause.marker_path)?.is_some()
                || private_packet(&pause.continue_path)?.is_some()
            {
                return Err("fresh private writer pause controls required");
            }
            let info = fs::metadata(parent).map_err(|_| "writer pause directory unavailable")?;
            if !info.is_dir() || info.permissions().mode() & 0o077 != 0 {
                return Err("private writer pause directory required");
            }
        }
        Ok(())
    }
    fn packet(&self, pause: &Pause) -> Value {
        json!({"operation":"writer_takeover","phase":self.phase,"trade_id":self.trade_id,
        "checkpoint_digest":self.checkpoint_digest,"fault_id":pause.fault_id})
    }
    fn pause_at(&self, phase: Phase) -> Result<(), Error> {
        let Some(pause) = &self.pause else {
            return Ok(());
        };
        if phase != self.phase {
            return Err(Error::Conflict);
        }
        let packet = self.packet(pause);
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&pause.marker_path)
            .map_err(|_| Error::Storage)?;
        file.write_all(&serde_json::to_vec(&packet).map_err(|_| Error::Storage)?)
            .map_err(|_| Error::Storage)?;
        file.sync_all().map_err(|_| Error::Storage)?;
        fs::File::open(pause.marker_path.parent().ok_or(Error::Storage)?)
            .and_then(|parent| parent.sync_all())
            .map_err(|_| Error::Storage)?;
        println!("{}", json!({"fixture_writer_pause":packet}));
        std::io::stdout().flush().map_err(|_| Error::Storage)?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            match private_packet(&pause.continue_path) {
                Ok(Some(value)) if value == packet => return Ok(()),
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(10))
                }
                _ => return Err(Error::Storage),
            }
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Probe {
    pub trade_id: String,
    checkpoint_digest: String,
    pending_checkpoint: Option<[String; 2]>,
}
impl Probe {
    pub fn validate(&self, path: &Path, key: &[u8; 32]) -> Result<(), &'static str> {
        validate_subject(path, key, &self.trade_id, &self.checkpoint_digest)?;
        if self.pending_checkpoint.as_ref().is_some_and(|pair| {
            !pair.iter().all(|v| canonical(v))
                || pair[0] != self.checkpoint_digest
                || pair[0] == pair[1]
        }) {
            return Err("invalid public writer probe pending");
        }
        Ok(())
    }
    pub fn ready<S: CheckpointStore>(&self, store: &S) -> Result<(), &'static str> {
        let current = store
            .current()
            .map_err(|_| "writer probe checkpoint unavailable")?
            .ok_or("writer probe checkpoint absent")?;
        let pending = store
            .pending_checkpoint()
            .map_err(|_| "writer probe pending unavailable")?
            .map(|(old, new)| [hex::encode(old), hex::encode(new)]);
        if hex::encode(current) != self.checkpoint_digest || pending != self.pending_checkpoint {
            return Err("writer probe binding rejected");
        }
        println!("{}", json!({"fixture_writer_open_ready":self}));
        std::io::stdout()
            .flush()
            .map_err(|_| "writer probe marker failed")?;
        Ok(())
    }
}

pub fn wrap<S: CheckpointStore>(
    config: Option<&Config>,
    inner: S,
) -> Result<(Arc<AtomicBool>, Store<S>), &'static str> {
    if let Some(config) = config {
        let current = inner
            .current()
            .map_err(|_| "public writer fault checkpoint unavailable")?
            .ok_or("public writer fault checkpoint absent")?;
        if hex::encode(current) != config.checkpoint_digest
            || inner
                .pending_checkpoint()
                .map_err(|_| "public writer fault pending unavailable")?
                .is_some()
        {
            return Err("public writer fault checkpoint binding rejected");
        }
    }
    let armed = Arc::new(AtomicBool::new(config.is_some()));
    let mut store = Store::new(inner, config.map(|c| c.phase), armed.clone());
    if let Some(config) = config.filter(|c| c.pause.is_some()) {
        let config = config.clone();
        store = store.pause_before_exit(move |phase| config.pause_at(phase));
    }
    Ok((armed, store))
}
