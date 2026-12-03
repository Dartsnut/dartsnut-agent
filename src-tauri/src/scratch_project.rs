//! Guarded access to the `.sb3` a Scratch workspace runs.
//!
//! The editor holds no filesystem capability of its own: every byte it sees
//! arrives through these commands, resolved through `WorkspaceRoot` so a path
//! can never escape the workspace.

use std::path::Path;

use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::scratch::ScratchWorkspace;
use crate::workspace::WorkspaceRoot;

/// The single `.sb3` at `root`, resolved through the workspace guard.
///
/// Returns the workspace-relative file name alongside the absolute path, because
/// the renderer carries the relative name in the project identity and must never
/// learn or invent an absolute path of its own.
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

/// Read the workspace's `.sb3` manifest as JSON text to keep script order intact.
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
            "projectJson": project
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

const COSTUME_FORMATS: &[(&str, &str)] = &[
    ("svg", "svg"),
    ("png", "png"),
    ("jpg", "jpg"),
    ("jpeg", "jpg"),
    ("gif", "gif"),
    ("bmp", "bmp"),
];
const SOUND_FORMATS: &[(&str, &str)] = &[("wav", "wav")];

fn asset_format(file_name: &str, kind: &str, bytes: &[u8]) -> Result<&'static str, String> {
    let extension = file_name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let formats = if kind == "costume" { COSTUME_FORMATS } else if kind == "sound" { SOUND_FORMATS } else { return Err("asset kind must be costume or sound".to_owned()) };
    let Some((_, format)) = formats.iter().find(|(source, _)| *source == extension) else { return Err(format!("unsupported {kind} format")); };
    let valid = match *format {
        "svg" => bytes.windows(4).any(|window| window == b"<svg") || bytes.windows(5).any(|window| window == b"<SVG"),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "bmp" => bytes.starts_with(b"BM"),
        "wav" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE",
        _ => false,
    };
    if !valid { return Err(format!("file is not a valid {format} asset")); }
    Ok(*format)
}

fn asset_name(file_name: &str, index: usize) -> String {
    let raw = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    let stem = raw.rsplit_once('.').map_or(raw, |(stem, _)| stem);
    let name: String = stem
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    if name.trim().is_empty() {
        format!("asset {index}")
    } else {
        name
    }
}

fn wav_metadata(bytes: &[u8]) -> (u32, u32) {
    let mut offset = 12;
    let mut rate = 44100;
    let mut block_align = 0;
    let mut data_bytes = 0;
    while offset + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let end = offset.saturating_add(8).saturating_add(size).min(bytes.len());
        if &bytes[offset..offset + 4] == b"fmt " && size >= 16 && offset + 24 <= bytes.len() {
            rate = u32::from_le_bytes(bytes[offset + 12..offset + 16].try_into().unwrap());
            block_align = u16::from_le_bytes(bytes[offset + 20..offset + 22].try_into().unwrap());
        } else if &bytes[offset..offset + 4] == b"data" {
            data_bytes = size;
        }
        if end <= offset { break; }
        offset = end + (size & 1);
    }
    (rate, if block_align == 0 { 0 } else { (data_bytes / block_align as usize) as u32 })
}

fn update_asset_manifest(
    manifest: &mut Value,
    target_name: &str,
    kind: &str,
    file_name: &str,
    format: &str,
    digest: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let targets = manifest.get_mut("targets").and_then(Value::as_array_mut).ok_or_else(|| "the manifest has no targets".to_owned())?;
    let target = targets.iter_mut().find(|target| target.get("name").and_then(Value::as_str) == Some(target_name)).ok_or_else(|| "the selected sprite no longer exists".to_owned())?;
    let target = target.as_object_mut().ok_or_else(|| "the selected target is invalid".to_owned())?;
    let key = if kind == "costume" { "costumes" } else if kind == "sound" { "sounds" } else { return Err("asset kind must be costume or sound".to_owned()) };
    let assets = target.entry(key).or_insert_with(|| Value::Array(Vec::new())).as_array_mut().ok_or_else(|| format!("target {key} is invalid"))?;
    let name = asset_name(file_name, assets.len() + 1);
    let mut asset = serde_json::Map::new();
    asset.insert("name".to_owned(), Value::String(name));
    asset.insert("assetId".to_owned(), Value::String(digest.to_owned()));
    asset.insert("dataFormat".to_owned(), Value::String(format.to_owned()));
    asset.insert("md5ext".to_owned(), Value::String(format!("{digest}.{format}")));
    if kind == "costume" {
        asset.insert("bitmapResolution".to_owned(), Value::Number(1.into()));
        asset.insert("rotationCenterX".to_owned(), Value::Number(0.into()));
        asset.insert("rotationCenterY".to_owned(), Value::Number(0.into()));
    } else {
        let (rate, sample_count) = wav_metadata(bytes);
        asset.insert("format".to_owned(), Value::String(String::new()));
        asset.insert("rate".to_owned(), Value::Number(rate.into()));
        asset.insert("sampleCount".to_owned(), Value::Number(sample_count.into()));
    }
    assets.push(Value::Object(asset));
    Ok(())
}

fn rewrite_with_asset(
    path: &Path,
    manifest: &[u8],
    asset_name: &str,
    asset: &[u8],
) -> Result<(), String> {
    let staging = path.with_extension("sb3.saving");
    let written = (|| -> Result<(), String> {
        let source = std::fs::File::open(path).map_err(|error| error.to_string())?;
        let mut archive = zip::ZipArchive::new(source).map_err(|error| error.to_string())?;
        let out = std::fs::File::create(&staging).map_err(|error| error.to_string())?;
        let mut writer = zip::ZipWriter::new(out);
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            let name = entry.name().to_owned();
            if name == MANIFEST || name == asset_name {
                continue;
            }
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(entry.compression())
                .unix_permissions(entry.unix_mode().unwrap_or(0o644));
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
        writer
            .start_file(MANIFEST, zip::write::SimpleFileOptions::default())
            .map_err(|error| error.to_string())?;
        std::io::Write::write_all(&mut writer, manifest).map_err(|error| error.to_string())?;
        writer
            .start_file(asset_name, zip::write::SimpleFileOptions::default())
            .map_err(|error| error.to_string())?;
        std::io::Write::write_all(&mut writer, asset).map_err(|error| error.to_string())?;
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

/// Import browser-provided bytes into the guarded Scratch archive.
#[tauri::command]
pub fn import_scratch_asset(app: tauri::AppHandle, payload: Value) -> Value {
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
            return json!({"ok": false, "reason": "stale_project", "message": "this import belongs to a project that is no longer open"});
        }
    }
    let Some(file_name) = payload
        .get("fileName")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return json!({"ok": false, "reason": "asset_invalid", "message": "fileName is required"});
    };
    let Some(target_name) = payload
        .get("targetName")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return json!({"ok": false, "reason": "asset_invalid", "message": "targetName is required"});
    };
    let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("");
    let encoded = payload
        .get("bytesBase64")
        .and_then(Value::as_str)
        .unwrap_or("");
    let bytes = match base64::engine::general_purpose::STANDARD.decode(encoded) {
        Ok(bytes) => bytes,
        Err(error) => {
            return json!({"ok": false, "reason": "asset_invalid", "message": error.to_string()})
        }
    };
    let format = match asset_format(file_name, kind, &bytes) {
        Ok(format) => format,
        Err(message) => return json!({"ok": false, "reason": "asset_invalid", "message": message}),
    };
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let raw = match crate::scratch::project_json(&absolute) {
        Some(raw) => raw,
        None => {
            return json!({"ok": false, "reason": "project_missing", "message": "the Scratch project could not be read"})
        }
    };
    let mut manifest: Value = match serde_json::from_str(&raw) {
        Ok(value) => value,
        Err(error) => {
            return json!({"ok": false, "reason": "manifest_invalid", "message": error.to_string()})
        }
    };
    if let Err(message) =
        update_asset_manifest(&mut manifest, target_name, kind, file_name, format, &digest, &bytes)
    {
        return json!({"ok": false, "reason": "asset_invalid", "message": message});
    }
    let manifest = match serde_json::to_vec(&manifest) {
        Ok(bytes) => bytes,
        Err(error) => {
            return json!({"ok": false, "reason": "manifest_invalid", "message": error.to_string()})
        }
    };
    let member = format!("{digest}.{format}");
    if let Err(message) = rewrite_with_asset(&absolute, &manifest, &member, &bytes) {
        return json!({"ok": false, "reason": "write_failed", "message": message});
    }
    json!({"ok": true, "projectJson": String::from_utf8_lossy(&manifest), "fileName": relative})
}

/// Write the editor's manifest back into the workspace's `.sb3`.
///
/// Only `project.json` changes: opening is a read, and an edit is one member
/// rewritten, never a rebuild of an archive whose assets this side has never
/// seen. A save is only honoured when the identity it echoes is still the
/// project that is open: one that outlived its workspace must not land in the
/// next one's file.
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
        Err(message) => {
            return json!({"ok": false, "reason": "manifest_invalid", "message": message})
        }
    };
    match rewrite_manifest(&absolute, &manifest) {
        Ok(()) => json!({"ok": true, "fileName": relative}),
        Err(message) => json!({"ok": false, "reason": "write_failed", "message": message}),
    }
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
        assert_eq!(member(&project, "project.json").unwrap(), edited.as_bytes());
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

    #[test]
    fn imported_asset_uses_sha_named_member_and_preserves_bytes() {
        let root = temp_workspace("import-asset");
        let project = root.join("game.sb3");
        let manifest = r#"{"targets":[{"isStage":true,"name":"Stage","costumes":[]},{"isStage":false,"name":"Sprite","costumes":[],"sounds":[]}] }"#;
        let asset = b"<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>";
        write_sb3_with_asset(&project, manifest, b"keep");
        let mut parsed: Value = serde_json::from_str(manifest).unwrap();
        let digest = format!("{:x}", Sha256::digest(asset));
        update_asset_manifest(&mut parsed, "Sprite", "costume", "hero.svg", "svg", &digest, asset)
            .unwrap();
        let bytes = serde_json::to_vec(&parsed).unwrap();
        let member_name = format!("{digest}.svg");
        rewrite_with_asset(&project, &bytes, &member_name, asset).unwrap();
        assert_eq!(member(&project, &member_name).unwrap(), asset);
        assert_eq!(member(&project, "stage.svg").unwrap(), b"keep");
        let saved: Value =
            serde_json::from_slice(&member(&project, "project.json").unwrap()).unwrap();
        assert_eq!(saved["targets"][1]["costumes"][0]["md5ext"], member_name);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn asset_formats_require_matching_signatures_and_kind() {
        assert_eq!(asset_format("x.svg", "costume", b"<svg/>"), Ok("svg"));
        assert_eq!(asset_format("x.wav", "sound", b"RIFF0000WAVE"), Ok("wav"));
        assert!(asset_format("x.svg", "sound", b"<svg/>").is_err());
        assert!(asset_format("x.txt", "costume", b"<svg/>").is_err());
        assert!(asset_format("x.wav", "sound", b"not wav").is_err());
    }
}
