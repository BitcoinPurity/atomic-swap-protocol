use super::native_inventory_fault::private_packet;
use purity_swap_runtime::{CheckpointStore, Journal};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    #[serde(rename = "after_temp_create")]
    TempCreated,
    #[serde(rename = "after_write")]
    Written,
    #[serde(rename = "after_file_sync")]
    FileSynced,
    #[serde(rename = "after_publish")]
    Published,
    #[serde(rename = "after_directory_sync")]
    DirectorySynced,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Config {
    phase: Phase,
    pub trade_id: String,
    checkpoint_digest: String,
    pub pause: Option<Pause>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Pause {
    fault_id: String,
    pub marker_path: PathBuf,
    pub continue_path: PathBuf,
}

impl Config {
    pub fn validate(
        &self,
        path: &Path,
        key: &[u8; 32],
        backup: &[u8; 32],
    ) -> Result<(), &'static str> {
        let canonical = |v: &str| {
            v.len() == 64
                && v.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        };
        if ![[41; 32], [42; 32]].contains(key)
            || ![[57; 32], [59; 32]].contains(backup)
            || !canonical(&self.trade_id)
            || !canonical(&self.checkpoint_digest)
            || Journal::inspect_trade_read_only(path, key, &self.trade_id)
                .map_err(|_| "public export trade unavailable")?
                .is_none()
        {
            return Err("invalid public export fault scope");
        }
        if let Some(pause) = &self.pause {
            let parent = path.parent().ok_or("export pause parent required")?;
            if self.phase != Phase::FileSynced
                || !canonical(&pause.fault_id)
                || pause.marker_path == pause.continue_path
                || [&pause.marker_path, &pause.continue_path]
                    .iter()
                    .any(|p| !p.is_absolute() || p.parent() != Some(parent) || p.as_path() == path)
                || private_packet(&pause.marker_path)?.is_some()
                || private_packet(&pause.continue_path)?.is_some()
            {
                return Err("fresh private export pause controls required");
            }
            let info = fs::metadata(parent).map_err(|_| "export pause directory unavailable")?;
            if !info.is_dir() || info.permissions().mode() & 0o077 != 0 {
                return Err("private export pause directory required");
            }
        }
        Ok(())
    }

    pub fn bind<S: CheckpointStore>(&self, store: &S) -> Result<(), &'static str> {
        if store
            .pending_checkpoint()
            .map_err(|_| "export checkpoint unavailable")?
            .is_some()
            || store
                .current()
                .map_err(|_| "export checkpoint unavailable")?
                .map(hex::encode)
                .as_deref()
                != Some(self.checkpoint_digest.as_str())
        {
            return Err("public export checkpoint binding rejected");
        }
        Ok(())
    }

    pub fn reach(&self, phase: Phase) -> Result<(), &'static str> {
        if self.phase == phase {
            if let Some(pause) = &self.pause {
                let packet = json!({"operation":"recovery_export/v1","phase":phase,
                    "trade_id":self.trade_id,"checkpoint_digest":self.checkpoint_digest,"fault_id":pause.fault_id});
                let parent = pause
                    .marker_path
                    .parent()
                    .ok_or("export pause parent required")?;
                let mut file = tempfile::Builder::new()
                    .prefix(".purity-export-control-")
                    .tempfile_in(parent)
                    .map_err(|_| "export pause marker creation failed")?;
                file.write_all(
                    &serde_json::to_vec(&packet).map_err(|_| "export pause packet failed")?,
                )
                .map_err(|_| "export pause marker write failed")?;
                file.as_file()
                    .sync_all()
                    .map_err(|_| "export pause marker sync failed")?;
                file.persist_noclobber(&pause.marker_path)
                    .map_err(|_| "export pause marker publication failed")?;
                fs::File::open(parent)
                    .and_then(|file| file.sync_all())
                    .map_err(|_| "export pause directory sync failed")?;
                println!("{}", json!({"fixture_export_pause":packet}));
                std::io::stdout()
                    .flush()
                    .map_err(|_| "export pause stdout failed")?;
                let deadline = Instant::now() + Duration::from_secs(20);
                loop {
                    match private_packet(&pause.continue_path)? {
                        Some(value) if value == packet => return Ok(()),
                        None if Instant::now() < deadline => {
                            std::thread::sleep(Duration::from_millis(10))
                        }
                        _ => return Err("export pause continuation rejected"),
                    }
                }
            }
            println!("{}", json!({"fixture_export_exit":{"phase":phase}}));
            let code = if std::io::stdout().flush().is_err() {
                1
            } else {
                match phase {
                    Phase::TempCreated => 91,
                    Phase::Written => 92,
                    Phase::FileSynced => 93,
                    Phase::Published => 94,
                    Phase::DirectorySynced => 95,
                }
            };
            std::process::exit(code);
        }
        Ok(())
    }
}
