//! The one file the app writes to drive a running engine (ADR-0005).
//!
//! Green flag and stop must reach the engine without restarting its process, so
//! they travel through a small file in the data-store directory the engine
//! already receives. The file carries a sequence number beside the command:
//! the engine applies a command only when the sequence advances, so a poll that
//! reads the same file twice never runs the same command twice.

use std::fs;
use std::path::{Path, PathBuf};

/// The file's name inside the data-store directory. The firmware reads the
/// same name.
pub const CONTROL_FILE: &str = "control.json";

/// What the engine is told to do.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    GreenFlag,
    Stop,
}

impl Action {
    fn as_str(self) -> &'static str {
        match self {
            Action::GreenFlag => "greenflag",
            Action::Stop => "stop",
        }
    }
}

/// A writer bound to one data-store directory.
///
/// The sequence starts at one and only ever climbs, so an engine that keeps
/// running across commands sees a strictly increasing series; a stopped and
/// restarted engine starts from the file as it finds it.
pub struct ControlFile {
    path: PathBuf,
    seq: u64,
}

impl ControlFile {
    pub fn new(data_store: impl AsRef<Path>) -> Self {
        Self {
            path: data_store.as_ref().join(CONTROL_FILE),
            seq: 0,
        }
    }

    pub fn green_flag(&mut self) -> Result<u64, String> {
        self.write(Action::GreenFlag)
    }

    pub fn stop(&mut self) -> Result<u64, String> {
        self.write(Action::Stop)
    }

    /// Rewrite the file atomically: a temporary file in the same directory is
    /// renamed into place, so the engine never reads half a command.
    fn write(&mut self, action: Action) -> Result<u64, String> {
        let seq = self.seq + 1;
        let body = format!("{{\"seq\":{seq},\"action\":\"{}\"}}\n", action.as_str());
        let parent = self
            .path
            .parent()
            .ok_or_else(|| "control file has no directory".to_owned())?;
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let temp = parent.join(format!(".{CONTROL_FILE}.{}.tmp", std::process::id()));
        fs::write(&temp, body)
            .map_err(|error| format!("could not write the control file: {error}"))?;
        fs::rename(&temp, &self.path).map_err(|error| {
            let _ = fs::remove_file(&temp);
            format!("could not replace the control file: {error}")
        })?;
        self.seq = seq;
        Ok(seq)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("dartsnut-control-{label}-{}", uuid::Uuid::new_v4()));
        dir
    }

    #[test]
    fn the_sequence_advances_with_every_command() {
        let dir = temp_store("seq");
        let mut control = ControlFile::new(&dir);
        assert_eq!(control.green_flag().unwrap(), 1);
        assert_eq!(control.stop().unwrap(), 2);
        assert_eq!(control.green_flag().unwrap(), 3);
        let body = fs::read_to_string(dir.join(CONTROL_FILE)).unwrap();
        assert_eq!(body.trim(), "{\"seq\":3,\"action\":\"greenflag\"}");
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn the_file_is_replaced_whole_and_leaves_no_temporary_behind() {
        let dir = temp_store("atomic");
        let mut control = ControlFile::new(&dir);
        control.green_flag().unwrap();
        control.stop().unwrap();
        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(entries, vec![CONTROL_FILE.to_owned()]);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_store_directory_that_does_not_exist_yet_is_created() {
        let dir = temp_store("create").join("nested");
        let mut control = ControlFile::new(&dir);
        assert!(control.stop().is_ok());
        assert!(dir.join(CONTROL_FILE).is_file());
        let _ = fs::remove_dir_all(dir.parent().unwrap());
    }
}
