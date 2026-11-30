//! Guarded access to the `.sb3` a Scratch workspace runs.
//!
//! The editor is a vendored React 16 application in a same-origin iframe. It
//! holds no filesystem capability of its own: every byte it sees arrives through
//! these commands, resolved through `WorkspaceRoot` so a path can never escape
//! the workspace. That boundary is the reason the iframe can be treated as
//! trusted-but-unprivileged.

use std::path::Path;

use base64::Engine;
use serde_json::{json, Value};
use tauri::Manager;

use crate::scratch::ScratchWorkspace;
use crate::workspace::WorkspaceRoot;

/// The single `.sb3` at `root`, resolved through the workspace guard.
///
/// Returns the workspace-relative file name alongside the absolute path, because
/// the renderer carries the relative name in the bridge's project identity and
/// must never learn or invent an absolute path of its own.
fn resolve_project(root: &Path) -> Result<(String, std::path::PathBuf), (String, String)> {
    let (relative, _app_id) = match crate::scratch::scan_workspace(root) {
        ScratchWorkspace::Project { path, app_id } => {
            let name = path
                .file_name()
                .map(|value| value.to_string_lossy().into_owned())
                .unwrap_or_else(|| "project.sb3".to_owned());
            (name, app_id)
        }
        ScratchWorkspace::Absent => {
            return Err((
                "project_missing".to_owned(),
                "the workspace holds no .sb3 project".to_owned(),
            ))
        }
        ScratchWorkspace::Refused { problems, .. } => {
            return Err((
                "project_missing".to_owned(),
                format!(
                    "the workspace no longer holds exactly one usable .sb3: {}",
                    problems.join(", ")
                ),
            ))
        }
    };
    // The guard is what makes this command safe: a `.sb3` that is a symlink
    // pointing outside the workspace is rejected rather than read.
    let guard = WorkspaceRoot::open(root)
        .map_err(|error| ("outside_workspace".to_owned(), error.to_string()))?;
    let absolute = guard
        .resolve(&relative)
        .map_err(|error| ("outside_workspace".to_owned(), error.to_string()))?;
    Ok((relative, absolute))
}

fn workspace_root(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    let state = app.state::<crate::commands::AppState>();
    state
        .workspace_root
        .lock()
        .ok()
        .and_then(|value| value.clone())
}

/// Read the workspace's `.sb3` for the editor.
///
/// Bytes cross the IPC boundary base64-encoded, matching how emulator frames
/// already travel. The renderer decodes them into the `Uint8Array` the bridge
/// transfers to the iframe.
#[tauri::command]
pub fn read_scratch_project(app: tauri::AppHandle) -> Value {
    let Some(root) = workspace_root(&app) else {
        return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
    };
    let (relative, absolute) = match resolve_project(&root) {
        Ok(found) => found,
        Err((reason, message)) => return json!({"ok": false, "reason": reason, "message": message}),
    };
    let bytes = match std::fs::read(&absolute) {
        Ok(bytes) => bytes,
        Err(error) => {
            return json!({"ok": false, "reason": "read_failed", "message": error.to_string()})
        }
    };
    let project_id = app
        .state::<crate::commands::AppState>()
        .active_project_id
        .lock()
        .ok()
        .and_then(|value| value.clone())
        .unwrap_or_default();
    json!({
        "ok": true,
        "identity": {"projectId": project_id, "fileName": relative},
        "bytesBase64": base64::engine::general_purpose::STANDARD.encode(bytes)
    })
}

/// Read the workspace's `.sb3` as its parsed manifest, for the block editor.
///
/// The editor draws from `targets`, so it takes the JSON rather than the
/// archive: the other members are assets it names and never loads, and the
/// renderer has no zip reader.
#[tauri::command]
pub fn read_scratch_json(app: tauri::AppHandle) -> Value {
    let Some(root) = workspace_root(&app) else {
        return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
    };
    let (relative, absolute) = match resolve_project(&root) {
        Ok(found) => found,
        Err((reason, message)) => return json!({"ok": false, "reason": reason, "message": message}),
    };
    match crate::scratch::project_json(&absolute) {
        Some(project) => json!({
            "ok": true,
            "identity": {"fileName": relative},
            "project": project
        }),
        None => json!({
            "ok": false,
            "reason": crate::scratch::UNPARSEABLE,
            "message": crate::scratch::refusal_message(crate::scratch::UNPARSEABLE)
        }),
    }
}

/// The archive member a Scratch project's manifest lives in.
const MANIFEST: &str = "project.json";

/// A manifest the workspace could still open: parsed JSON with targets in it.
///
/// The editor serialises, so what arrives is text. Refusing here rather than at
/// the next open is the difference between a refused save and a workspace that
/// no longer classifies as a Scratch project.
fn manifest_bytes(raw: &str) -> Result<Vec<u8>, String> {
    let parsed: Value = serde_json::from_str(raw).map_err(|error| error.to_string())?;
    match parsed.get("targets").and_then(Value::as_array) {
        Some(targets) if !targets.is_empty() => Ok(raw.as_bytes().to_vec()),
        _ => Err("the manifest holds no targets".to_owned()),
    }
}

/// Replace one member of the `.sb3`, copying every other member through.
///
/// An edit changes the manifest and nothing else, so costumes and sounds must
/// reach the file with their bytes intact — the editor never loads them and
/// could not write them back. Staging then renaming keeps the previous archive
/// whole if the write is interrupted.
fn rewrite_manifest(path: &Path, manifest: &[u8]) -> Result<(), String> {
    let staging = path.with_extension("sb3.saving");
    let written = (|| -> Result<(), String> {
        let source = std::fs::File::open(path).map_err(|error| error.to_string())?;
        let mut archive = zip::ZipArchive::new(source).map_err(|error| error.to_string())?;
        let out = std::fs::File::create(&staging).map_err(|error| error.to_string())?;
        let mut writer = zip::ZipWriter::new(out);
        let mut replaced = false;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            let name = entry.name().to_owned();
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(entry.compression())
                .unix_permissions(entry.unix_mode().unwrap_or(0o644));
            if name == MANIFEST {
                replaced = true;
                writer
                    .start_file(name, options)
                    .map_err(|error| error.to_string())?;
                std::io::Write::write_all(&mut writer, manifest).map_err(|error| error.to_string())?;
                continue;
            }
            if entry.is_dir() {
                writer
                    .add_directory(name, options)
                    .map_err(|error| error.to_string())?;
                continue;
            }
            writer
                .start_file(name, options)
                .map_err(|error| error.to_string())?;
            std::io::copy(&mut entry, &mut writer).map_err(|error| error.to_string())?;
        }
        if !replaced {
            writer
                .start_file(MANIFEST, zip::write::SimpleFileOptions::default())
                .map_err(|error| error.to_string())?;
            std::io::Write::write_all(&mut writer, manifest).map_err(|error| error.to_string())?;
        }
        writer.finish().map_err(|error| error.to_string())?;
        Ok(())
    })();
    if written.is_ok() {
        if let Err(error) = std::fs::rename(&staging, path) {
            let _ = std::fs::remove_file(&staging);
            return Err(error.to_string());
        }
        return Ok(());
    }
    let _ = std::fs::remove_file(&staging);
    written
}

/// Write the editor's manifest back into the workspace's `.sb3`.
///
/// Only `project.json` changes: opening is a read, and an edit is one member
/// rewritten, never a rebuild of an archive whose assets this side has never
/// seen. The identity checks match `save_scratch_project` for the same reason —
/// a save that outlived its workspace must not land in the next one's file.
#[tauri::command]
pub fn save_scratch_json(app: tauri::AppHandle, payload: Value) -> Value {
    let Some(root) = workspace_root(&app) else {
        return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
    };
    let (relative, absolute) = match resolve_project(&root) {
        Ok(found) => found,
        Err((reason, message)) => return json!({"ok": false, "reason": reason, "message": message}),
    };
    let active_project = app
        .state::<crate::commands::AppState>()
        .active_project_id
        .lock()
        .ok()
        .and_then(|value| value.clone());
    if let (Some(active), Some(claimed)) = (
        active_project.as_deref(),
        payload
            .get("projectId")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty()),
    ) {
        if active != claimed {
            return json!({
                "ok": false,
                "reason": "stale_project",
                "message": "this save belongs to a project that is no longer open"
            });
        }
    }
    if let Some(claimed_file) = payload
        .get("fileName")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        if claimed_file != relative {
            return json!({
                "ok": false,
                "reason": "stale_project",
                "message": "this save belongs to a different project file"
            });
        }
    }
    let Some(raw) = payload.get("projectJson").and_then(Value::as_str) else {
        return json!({"ok": false, "reason": "manifest_invalid", "message": "projectJson is required"});
    };
    let manifest = match manifest_bytes(raw) {
        Ok(bytes) => bytes,
        Err(message) => return json!({"ok": false, "reason": "manifest_invalid", "message": message}),
    };
    match rewrite_manifest(&absolute, &manifest) {
        Ok(()) => json!({"ok": true, "fileName": relative}),
        Err(message) => json!({"ok": false, "reason": "write_failed", "message": message}),
    }
}

/// Write editor bytes back to the workspace's `.sb3`, atomically.
///
/// The write lands in a temporary file inside the same directory and is renamed
/// into place, so an interrupted save leaves the previous project intact rather
/// than a truncated archive. Autosave consumes this in #19; the command exists
/// here because the guarded write is the same boundary as the guarded read.
#[tauri::command]
pub fn save_scratch_project(app: tauri::AppHandle, payload: Value) -> Value {
    let Some(root) = workspace_root(&app) else {
        return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
    };
    // A save is flushed on switch, and the editor serialises asynchronously, so
    // bytes can arrive after the workspace has already changed. Writing them to
    // whatever is active now would put one project's content into another's
    // file. The identity the editor echoed decides: a save is only honoured when
    // it names the project that is active at write time.
    let active_project = app
        .state::<crate::commands::AppState>()
        .active_project_id
        .lock()
        .ok()
        .and_then(|value| value.clone());
    let claimed_project = payload
        .get("projectId")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty());
    if let (Some(active), Some(claimed)) = (active_project.as_deref(), claimed_project) {
        if active != claimed {
            return json!({
                "ok": false,
                "reason": "stale_project",
                "message": "this save belongs to a project that is no longer open"
            });
        }
    }
    let Some(encoded) = payload
        .get("bytesBase64")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return json!({"ok": false, "reason": "read_failed", "message": "bytesBase64 is required"});
    };
    let bytes = match base64::engine::general_purpose::STANDARD.decode(encoded) {
        Ok(bytes) => bytes,
        Err(error) => {
            return json!({"ok": false, "reason": "read_failed", "message": error.to_string()})
        }
    };
    let (relative, absolute) = match resolve_project(&root) {
        Ok(found) => found,
        Err((reason, message)) => return json!({"ok": false, "reason": reason, "message": message}),
    };
    // The file name is part of the identity too: a save for `old.sb3` must not
    // be written over a workspace that now holds `new.sb3`.
    if let Some(claimed_file) = payload
        .get("fileName")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    {
        if claimed_file != relative {
            return json!({
                "ok": false,
                "reason": "stale_project",
                "message": "this save belongs to a different project file"
            });
        }
    }
    let staging = absolute.with_extension("sb3.saving");
    if let Err(error) = std::fs::write(&staging, &bytes) {
        let _ = std::fs::remove_file(&staging);
        return json!({"ok": false, "reason": "write_failed", "message": error.to_string()});
    }
    if let Err(error) = std::fs::rename(&staging, &absolute) {
        let _ = std::fs::remove_file(&staging);
        return json!({"ok": false, "reason": "write_failed", "message": error.to_string()});
    }
    json!({"ok": true, "fileName": relative})
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::io::Write;

    const USABLE_SB3: &str = r#"{"targets":[{"isStage":true,"name":"Stage"}]}"#;

    fn write_sb3(path: &Path, manifest: &str) {
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("project.json", options).unwrap();
        writer.write_all(manifest.as_bytes()).unwrap();
        writer.finish().unwrap();
    }

    fn temp_workspace(label: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!(
            "dartsnut-scratch-read-{label}-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn resolves_the_single_sb3_and_reports_its_relative_name() {
        let root = temp_workspace("single");
        write_sb3(&root.join("game.sb3"), USABLE_SB3);
        let (relative, absolute) = resolve_project(&root).unwrap();
        assert_eq!(relative, "game.sb3");
        // Compare against the canonical root: /var is a symlink to /private/var
        // on macOS, so the guard returns a canonicalized path.
        let canonical = fs::canonicalize(&root).unwrap();
        assert!(absolute.starts_with(&canonical));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn refuses_a_workspace_with_no_project() {
        let root = temp_workspace("empty");
        let (reason, _) = resolve_project(&root).unwrap_err();
        assert_eq!(reason, "project_missing");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn refuses_a_workspace_the_classifier_would_refuse() {
        let root = temp_workspace("ambiguous");
        write_sb3(&root.join("a.sb3"), USABLE_SB3);
        write_sb3(&root.join("b.sb3"), USABLE_SB3);
        let (reason, message) = resolve_project(&root).unwrap_err();
        assert_eq!(reason, "project_missing");
        assert!(message.contains("scratch_multiple_projects") || message.contains("more than one"));
        let _ = fs::remove_dir_all(root);
    }

    /// A `.sb3` that is a symlink out of the workspace must never be read. The
    /// classifier's candidate scan uses `is_file()`, which follows the link and
    /// reports it, and `WorkspaceRoot::resolve` then canonicalizes and finds it
    /// outside the root. Either refusal is acceptable; reading it is not, so the
    /// assertion is on the outcome the caller depends on.
    #[test]
    fn a_symlinked_project_pointing_outside_the_workspace_is_never_read() {
        let root = temp_workspace("escape");
        let outside = temp_workspace("outside");
        let outside_project = outside.join("evil.sb3");
        write_sb3(&outside_project, USABLE_SB3);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside_project, root.join("game.sb3")).unwrap();
            let resolved = resolve_project(&root);
            assert!(
                resolved.is_err(),
                "a .sb3 escaping the workspace must be refused, not read"
            );
            if let Ok((_, absolute)) = resolved {
                let canonical = fs::canonicalize(&root).unwrap();
                assert!(
                    absolute.starts_with(&canonical),
                    "a resolved project must stay inside the workspace"
                );
            }
        }
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
    }

    fn write_sb3_with_asset(path: &Path, manifest: &str, asset: &[u8]) {
        let file = fs::File::create(path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        writer.start_file("project.json", options).unwrap();
        writer.write_all(manifest.as_bytes()).unwrap();
        writer.start_file("stage.svg", options).unwrap();
        writer.write_all(asset).unwrap();
        writer.finish().unwrap();
    }

    fn member(path: &Path, name: &str) -> Option<Vec<u8>> {
        use std::io::Read;
        let mut archive = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
        let mut entry = archive.by_name(name).ok()?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).unwrap();
        Some(bytes)
    }

    /// The point of the seam: an edit reaches `project.json` and no other member,
    /// so a costume the editor has never loaded survives the save byte for byte.
    #[test]
    fn a_saved_manifest_replaces_only_the_manifest() {
        let root = temp_workspace("save-members");
        let project = root.join("game.sb3");
        let costume = b"<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>";
        write_sb3_with_asset(&project, USABLE_SB3, costume);
        let edited = r#"{"targets":[{"isStage":true,"name":"Stage","blocks":{}}]}"#;
        rewrite_manifest(&project, edited.as_bytes()).unwrap();
        assert_eq!(
            member(&project, "project.json").unwrap(),
            edited.as_bytes()
        );
        assert_eq!(member(&project, "stage.svg").unwrap(), costume);
        let _ = fs::remove_dir_all(root);
    }

    /// An archive missing `project.json` gets one rather than losing the save.
    #[test]
    fn an_archive_without_a_manifest_gains_one() {
        let root = temp_workspace("save-absent");
        let project = root.join("game.sb3");
        let file = fs::File::create(&project).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file("stage.svg", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer.write_all(b"<svg/>").unwrap();
        writer.finish().unwrap();
        rewrite_manifest(&project, USABLE_SB3.as_bytes()).unwrap();
        assert_eq!(
            member(&project, "project.json").unwrap(),
            USABLE_SB3.as_bytes()
        );
        assert_eq!(member(&project, "stage.svg").unwrap(), b"<svg/>");
        let _ = fs::remove_dir_all(root);
    }

    /// Refusing a manifest the classifier would reject keeps a save from turning
    /// a working workspace into one that no longer opens as a Scratch project.
    #[test]
    fn a_manifest_the_workspace_could_not_open_is_refused() {
        assert!(manifest_bytes("not json").is_err());
        assert!(manifest_bytes("{}").is_err());
        assert!(manifest_bytes(r#"{"targets":[]}"#).is_err());
        assert!(manifest_bytes(r#"{"targets":"Stage"}"#).is_err());
        assert!(manifest_bytes(USABLE_SB3).is_ok());
    }

    /// A refused save leaves the previous archive untouched.
    #[test]
    fn a_refused_rewrite_leaves_no_staging_file() {
        let root = temp_workspace("save-staging");
        let broken = root.join("broken.sb3");
        fs::write(&broken, b"not a zip").unwrap();
        assert!(rewrite_manifest(&broken, USABLE_SB3.as_bytes()).is_err());
        assert!(!broken.with_extension("sb3.saving").exists());
        assert_eq!(fs::read(&broken).unwrap(), b"not a zip");
        let _ = fs::remove_dir_all(root);
    }
}
