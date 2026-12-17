//! Guarded access to the `.sb3` a Scratch workspace runs.
//!
//! The editor holds no filesystem capability of its own: every byte it sees
//! arrives through these commands, resolved through `WorkspaceRoot` so a path
//! can never escape the workspace.

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Seek, Write};
use std::path::Path;

use base64::Engine;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::Manager;

use crate::commands::AppState;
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
    let absolute = resolve_project_path(root, &relative)?;
    Ok((relative, absolute))
}

fn resolve_project_path(root: &Path, relative: &str) -> Result<std::path::PathBuf, (String, String)> {
    WorkspaceRoot::open(root)
        .and_then(|guard| guard.resolve(relative))
        .map_err(|error| ("outside_workspace".to_owned(), error.to_string()))
}

/// Read the workspace's `.sb3` manifest as JSON text to keep script order intact.
pub fn read_scratch_json(state: &AppState) -> Value {
    let active = state.active_project_id.lock().unwrap();
    let root = state.workspace_root.lock().unwrap();
    let (Some(project_id), Some(root)) = (active.as_deref(), root.as_deref()) else {
        return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
    };
    let (relative, absolute) = match resolve_project(root) {
        Ok(found) => found,
        Err((reason, message)) => return json!({"ok": false, "reason": reason, "message": message}),
    };
    let run_target = match crate::scratch::read_run_target(root) {
        Ok(target) => target,
        Err(message) => return json!({"ok": false, "reason": "run_target_unreadable", "message": message}),
    };
    match crate::scratch::project_json(&absolute) {
        Some(project) => json!({
            "ok": true,
            "identity": {"projectId": project_id, "fileName": relative},
            "projectJson": project,
            "runTarget": run_target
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
fn manifest_bytes(raw: &str) -> Result<&[u8], String> {
    let parsed: Value = serde_json::from_str(raw).map_err(|error| error.to_string())?;
    match parsed.get("targets").and_then(Value::as_array) {
        Some(targets) if !targets.is_empty() => Ok(raw.as_bytes()),
        _ => Err("the manifest holds no targets".to_owned()),
    }
}

// Only files introduced by this writer may leave the archive on undo. Never
// infer ownership from a hash-shaped filename: third-party projects use them too.
const ASSET_MARKER_ID: u16 = 0xD471;
const ASSET_MARKER: &[u8] = b"Dartsnut asset v1";

fn editor_owned(mut extra: &[u8]) -> bool {
    while let Some(header) = extra.get(..4) {
        let kind = u16::from_le_bytes([header[0], header[1]]);
        let size = usize::from(u16::from_le_bytes([header[2], header[3]]));
        let Some(value) = extra.get(4..4 + size) else { break; };
        if kind == ASSET_MARKER_ID && value == ASSET_MARKER {
            return true;
        }
        extra = &extra[4 + size..];
    }
    false
}

fn member_references(value: &Value, refs: &mut BTreeSet<String>) {
    match value {
        Value::String(name) => { refs.insert(name.clone()); }
        Value::Array(values) => values.iter().for_each(|value| member_references(value, refs)),
        Value::Object(object) => {
            if let (Some(id), Some(format)) = (value["assetId"].as_str(), value["dataFormat"].as_str()) {
                refs.insert(format!("{id}.{format}"));
            }
            object.values().for_each(|value| member_references(value, refs));
        }
        _ => {}
    }
}

fn svg_member_references(bytes: &[u8], refs: &mut BTreeSet<String>) -> Result<(), ()> {
    let mut xml = quick_xml::Reader::from_reader(bytes);
    loop {
        match xml.read_event().map_err(|_| ())? {
            quick_xml::events::Event::Start(tag) | quick_xml::events::Event::Empty(tag) => {
                for attribute in tag.attributes() {
                    let attribute = attribute.map_err(|_| ())?;
                    if matches!(attribute.key.local_name().as_ref(), b"href" | b"src") {
                        refs.insert(attribute.unescape_value().map_err(|_| ())?.trim().to_owned());
                    }
                }
            }
            quick_xml::events::Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

fn retired_members<R: Read + Seek>(
    archive: &mut zip::ZipArchive<R>, manifest: &[u8], additions: &BTreeMap<&str, Vec<u8>>,
) -> BTreeSet<String> {
    let mut refs = BTreeSet::new();
    let mut original = BTreeSet::new();
    let mut owned = BTreeSet::new();
    let mut svgs = BTreeSet::new();
    let mut manifest_index = None;
    // Validation already parsed this manifest.
    member_references(&serde_json::from_slice(manifest).expect("validated manifest"), &mut refs);
    for index in 0..archive.len() {
        let Ok(file) = archive.by_index_raw(index) else { return BTreeSet::new(); };
        if file.name().trim_start_matches("./") == MANIFEST {
            manifest_index = Some(index);
        }
        let managed_name = file.name().split_once('.').is_some_and(|(digest, _)|
            digest.len() == 64 && digest.bytes().all(|byte| byte.is_ascii_hexdigit()));
        if managed_name && file.size() <= MAX_ASSET_BYTES as u64 && file.extra_data().is_some_and(editor_owned) {
            owned.insert(file.name().to_owned());
        } else {
            refs.insert(file.name().to_owned());
        }
        if file.name().to_ascii_lowercase().ends_with(".svg") {
            svgs.insert(file.name().to_owned());
        }
    }
    if owned.is_subset(&refs) {
        return BTreeSet::new();
    }
    let Some(index) = manifest_index else { return BTreeSet::new(); };
    let Ok(old) = archive.by_index(index) else { return BTreeSet::new(); };
    let Ok(previous) = serde_json::from_reader::<_, Value>(old.take(MAX_ASSET_BYTES as u64)) else {
        return BTreeSet::new();
    };
    member_references(&previous, &mut original);
    svgs.extend(additions.keys().filter(|name| name.ends_with(".svg")).map(|name| (*name).to_owned()));
    // Follow local artwork dependencies on either side of the edit, reusing
    // immutable SVG references. Never erase a marked member already unrelated
    // to the original manifest (e.g. a user-provided archive attachment).
    let mut dependencies = BTreeMap::<String, BTreeSet<String>>::new();
    for reachable in [&mut refs, &mut original] {
        let mut pending = reachable.intersection(&svgs).cloned().collect::<Vec<_>>();
        while let Some(name) = pending.pop() {
            if !dependencies.contains_key(&name) {
                let mut links = BTreeSet::new();
                let result = if let Some(bytes) = additions.get(name.as_str()) {
                    svg_member_references(bytes, &mut links)
                } else {
                    let Ok(file) = archive.by_name(&name) else { return BTreeSet::new(); };
                    if file.size() > MAX_ASSET_BYTES as u64 { return BTreeSet::new(); }
                    let mut bytes = Vec::new();
                    if file.take(MAX_ASSET_BYTES as u64 + 1).read_to_end(&mut bytes).is_err() {
                        return BTreeSet::new();
                    }
                    svg_member_references(&bytes, &mut links)
                };
                if result.is_err() { return BTreeSet::new(); }
                dependencies.insert(name.clone(), links);
            }
            for link in &dependencies[&name] {
                if reachable.insert(link.clone()) && svgs.contains(link) {
                    pending.push(link.clone());
                }
            }
        }
    }
    owned.retain(|name| original.contains(name) && !refs.contains(name));
    owned
}

/// Preserve unrelated members and hand retired editor-owned bytes back to the
/// local undo history only after the new archive has been installed.
fn rewrite_archive(
    path: &Path,
    manifest: &[u8],
    mut additions: BTreeMap<&str, Vec<u8>>,
) -> Result<Vec<Value>, String> {
    let source = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut archive = zip::ZipArchive::new(source).map_err(|error| error.to_string())?;
    let retired = retired_members(&mut archive, manifest, &additions);
    let staging = path.with_file_name(format!(".{}.sb3.saving", uuid::Uuid::new_v4()));
    let out = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&staging)
        .map_err(|error| error.to_string())?;
    let result = (|| -> Result<Vec<Value>, String> {
        let options = zip::write::SimpleFileOptions::default();
        let mut writer = zip::ZipWriter::new(out);
        if !archive.comment().is_empty() {
            writer.set_raw_comment(archive.comment().into());
        }
        writer.start_file(MANIFEST, options).map_err(|error| error.to_string())?;
        writer.write_all(manifest).map_err(|error| error.to_string())?;
        let mut private = Vec::new();
        let mut asset_options = zip::write::FullFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        asset_options.add_extra_data(ASSET_MARKER_ID, ASSET_MARKER.into(), false).map_err(|error| error.to_string())?;
        for index in 0..archive.len() {
            let mut entry = archive.by_index_raw(index).map_err(|error| error.to_string())?;
            if entry.name().trim_start_matches("./") == MANIFEST {
                continue;
            }
            if retired.contains(entry.name()) && !additions.contains_key(entry.name()) {
                let name = entry.name().to_owned();
                drop(entry);
                let mut bytes = Vec::new();
                archive.by_index(index).map_err(|error| error.to_string())?.take(MAX_ASSET_BYTES as u64 + 1)
                    .read_to_end(&mut bytes).map_err(|error| error.to_string())?;
                if bytes.len() > MAX_ASSET_BYTES || !name.starts_with(&format!("{:x}.", Sha256::digest(&bytes))) {
                    return Err(format!("Invalid managed asset: {name}"));
                }
                private.push(json!({"name": name, "bytesBase64": base64::engine::general_purpose::STANDARD.encode(bytes)}));
                continue;
            }
            if let Some(bytes) = additions.remove(entry.name()) {
                if entry.size() != bytes.len() as u64 {
                    return Err(format!("archive member collision for {}", entry.name()));
                }
                drop(entry);
                let mut decoded = archive.by_index(index).map_err(|error| error.to_string())?;
                let mut buffer = [0; 8192];
                for expected in bytes.chunks(buffer.len()) {
                    let actual = &mut buffer[..expected.len()];
                    decoded.read_exact(actual).map_err(|error| error.to_string())?;
                    if actual != expected {
                        return Err(format!("archive member collision for {}", decoded.name()));
                    }
                }
                drop(decoded);
                entry = archive.by_index_raw(index).map_err(|error| error.to_string())?;
            }
            // zip's raw_copy_file drops extra fields. Keep ownership through
            // script-only autosaves and across editor sessions.
            if entry.extra_data().is_some_and(editor_owned) && entry.size() <= MAX_ASSET_BYTES as u64 {
                let name = entry.name().to_owned();
                drop(entry);
                let decoded = archive.by_index(index).map_err(|error| error.to_string())?;
                writer.start_file(name, asset_options.clone()).map_err(|error| error.to_string())?;
                let count = std::io::copy(&mut decoded.take(MAX_ASSET_BYTES as u64 + 1), &mut writer).map_err(|error| error.to_string())?;
                if count > MAX_ASSET_BYTES as u64 {
                    return Err("Invalid managed asset size.".to_owned());
                }
            } else {
                writer.raw_copy_file(entry).map_err(|error| error.to_string())?;
            }
        }
        for (name, bytes) in additions {
            writer.start_file(name, asset_options.clone()).map_err(|error| error.to_string())?;
            writer.write_all(&bytes).map_err(|error| error.to_string())?;
        }
        writer
            .finish()
            .map_err(|error| error.to_string())?
            .sync_all()
            .map_err(|error| error.to_string())?;
        std::fs::rename(&staging, path).map_err(|error| error.to_string())?;
        Ok(private)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&staging);
    }
    result
}

const COSTUME_FORMATS: &[(&str, &str)] = &[
    ("svg", "svg"),
    ("png", "png"),
    ("jpg", "jpg"),
    ("jpeg", "jpg"),
    ("gif", "gif"),
    ("bmp", "bmp"),
];
const SOUND_FORMATS: &[(&str, &str)] = &[("wav", "wav"), ("mp3", "mp3")];
pub(crate) const MAX_ASSET_BYTES: usize = 32 * 1024 * 1024;

pub(crate) fn decode_asset_bytes(encoded: &str) -> Result<Vec<u8>, String> {
    if encoded.len() > MAX_ASSET_BYTES.div_ceil(3) * 4 {
        return Err("File exceeds the 32 MiB limit.".to_owned());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| error.to_string())?;
    if bytes.len() > MAX_ASSET_BYTES {
        return Err("File exceeds the 32 MiB limit.".to_owned());
    }
    Ok(bytes)
}

pub(crate) fn asset_format(file_name: &str, kind: &str, bytes: &[u8]) -> Result<&'static str, String> {
    let extension = file_name
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let formats = match kind {
        "costume" => COSTUME_FORMATS,
        "sound" => SOUND_FORMATS,
        _ => return Err("asset kind must be costume or sound".to_owned()),
    };
    let Some((_, format)) = formats.iter().find(|(source, _)| *source == extension) else {
        return Err(format!("unsupported {kind} format"));
    };
    let valid = match *format {
        "svg" => bytes.windows(4).any(|window| window == b"<svg") || bytes.windows(5).any(|window| window == b"<SVG"),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "jpg" => bytes.starts_with(&[0xff, 0xd8, 0xff]),
        "gif" => bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a"),
        "bmp" => bytes.starts_with(b"BM"),
        "wav" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE",
        "mp3" => bytes.len() >= 4 && (bytes.starts_with(b"ID3") || (bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)),
        _ => false,
    };
    if !valid { return Err(format!("file is not a valid {format} asset")); }
    Ok(*format)
}

fn read_workspace_artwork(
    root: &Path,
    project_id: &str,
    payload: &Value,
) -> Result<(&'static str, Vec<u8>), (String, String)> {
    let stale = || {
        (
            "stale_project".to_owned(),
            "This artwork belongs to a different project.".to_owned(),
        )
    };
    if payload["projectId"].as_str() != Some(project_id) {
        return Err(stale());
    }
    // A thumbnail read need not decompress project.json or load the whole archive.
    let candidates = crate::scratch::workspace_candidates(root);
    let [project] = candidates.as_slice() else {
        return Err(stale());
    };
    let relative = project.file_name().unwrap_or_default().to_string_lossy();
    if payload["fileName"].as_str() != Some(relative.as_ref()) {
        return Err(stale());
    }
    let path = resolve_project_path(root, &relative)?;
    let invalid = |message: String| ("asset_invalid".to_owned(), message);
    let name = payload["memberName"]
        .as_str()
        .unwrap_or("")
        .trim_start_matches("./");
    if name.contains(['/', '\\', '\0'])
        || !name.rsplit_once('.').is_some_and(|(stem, extension)| {
            !stem.is_empty()
                && COSTUME_FORMATS
                    .iter()
                    .any(|(format, _)| extension.eq_ignore_ascii_case(format))
        })
    {
        return Err(invalid("Invalid artwork member name.".to_owned()));
    }
    let input = std::fs::File::open(path).map_err(|error| invalid(error.to_string()))?;
    let mut archive = zip::ZipArchive::new(input).map_err(|error| invalid(error.to_string()))?;
    let entry = archive
        .index_for_name(name)
        .or_else(|| {
            archive
                .file_names()
                .find(|candidate| candidate.trim_start_matches("./") == name)
                .and_then(|candidate| archive.index_for_name(candidate))
        })
        .ok_or_else(|| ("asset_missing".to_owned(), format!("Artwork {name} is missing.")))?;
    let entry = archive.by_index(entry).map_err(|error| invalid(error.to_string()))?;
    const MAX_ARTWORK_BYTES: u64 = MAX_ASSET_BYTES as u64;
    if entry.size() > MAX_ARTWORK_BYTES {
        return Err(invalid("Artwork exceeds the 32 MiB preview limit.".to_owned()));
    }
    let mut bytes = Vec::with_capacity(entry.size() as usize);
    entry
        .take(MAX_ARTWORK_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| invalid(error.to_string()))?;
    if bytes.len() as u64 > MAX_ARTWORK_BYTES {
        return Err(invalid("Artwork exceeds the 32 MiB preview limit.".to_owned()));
    }
    let format = asset_format(name, "costume", &bytes).map_err(invalid)?;
    Ok((format, bytes))
}

/// Read one image from the currently selected project without mutating its archive.
#[tauri::command]
pub async fn read_scratch_artwork(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let active = state.active_project_id.lock().unwrap();
        let root = state.workspace_root.lock().unwrap();
        let (Some(project_id), Some(root)) = (active.as_deref(), root.as_deref()) else {
            return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
        };
        match read_workspace_artwork(root, project_id, &payload) {
            Ok((data_format, bytes)) => json!({
                "ok": true,
                "dataFormat": data_format,
                "bytesBase64": base64::engine::general_purpose::STANDARD.encode(bytes),
            }),
            Err((reason, message)) => json!({"ok": false, "reason": reason, "message": message}),
        }
    })
    .await
    .map_err(|error| error.to_string())
}

fn asset_name(file_name: &str) -> String {
    let raw = file_name.rsplit(['/', '\\']).next().unwrap_or(file_name);
    let stem = raw.rsplit_once('.').map_or(raw, |(stem, _)| stem);
    let name: String = stem
        .chars()
        .filter(|character| !character.is_control())
        .collect();
    if name.trim().is_empty() {
        "asset".to_owned()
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

/// Validate an import and derive its metadata without reading or writing a workspace.
#[tauri::command]
pub fn prepare_scratch_asset(payload: Value) -> Value {
    let file_name = payload["fileName"].as_str().unwrap_or("");
    let kind = payload["kind"].as_str().unwrap_or("");
    let encoded = payload["bytesBase64"].as_str().unwrap_or("");
    let prepared = decode_asset_bytes(encoded).and_then(|bytes| {
        let format = asset_format(file_name, kind, &bytes)?;
        if format == "svg" {
            crate::scratch_exchange::validate_svg(&bytes, true)?;
        }
        Ok((bytes, format))
    });
    let (bytes, format) = match prepared {
        Ok(prepared) => prepared,
        Err(message) => return json!({"ok": false, "reason": "asset_invalid", "message": message}),
    };
    let digest = format!("{:x}", Sha256::digest(&bytes));
    let mut asset = json!({
        "name": asset_name(file_name),
        "assetId": digest,
        "dataFormat": format,
        "md5ext": format!("{digest}.{format}"),
    });
    if format == "wav" {
        let (rate, sample_count) = wav_metadata(&bytes);
        asset["format"] = json!("");
        asset["rate"] = json!(rate);
        asset["sampleCount"] = json!(sample_count);
    }
    json!({"ok": true, "asset": asset})
}

fn decode_additions(additions: &Value) -> Result<BTreeMap<&str, Vec<u8>>, String> {
    let additions = additions.as_array().ok_or("additions must be an array")?;
    let mut members = BTreeMap::new();
    for addition in additions {
        let name = addition["name"].as_str().ok_or("asset member name is required")?;
        let (digest, format) = name.split_once('.').ok_or("asset member name is invalid")?;
        if format.is_empty()
            || format.len() > 8
            || !format.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        {
            return Err("asset member format is invalid".to_owned());
        }
        let encoded = addition["bytesBase64"].as_str().ok_or("asset member bytes are required")?;
        let bytes = decode_asset_bytes(encoded)?;
        if digest != format!("{:x}", Sha256::digest(&bytes)) {
            return Err(format!("asset bytes do not match {name}"));
        }
        if members.insert(name, bytes).is_some() {
            return Err(format!("duplicate asset member {name}"));
        }
    }
    Ok(members)
}

fn resolve_editor_project(
    root: &Path,
    project_id: &str,
    payload: &Value,
) -> Result<(String, std::path::PathBuf), (String, String)> {
    if payload["projectId"].as_str() != Some(project_id) {
        return Err((
            "stale_project".to_owned(),
            "These changes belong to a workspace that is no longer open.".to_owned(),
        ));
    }
    let (relative, absolute) = resolve_project(root)?;
    if payload["fileName"].as_str() != Some(relative.as_str()) {
        return Err((
            "stale_project".to_owned(),
            "These changes belong to a different project file.".to_owned(),
        ));
    }
    Ok((relative, absolute))
}

fn save_workspace_project(
    root: &Path,
    project_id: &str,
    payload: &Value,
) -> Result<Value, (String, String)> {
    let (relative, absolute) = resolve_editor_project(root, project_id, payload)?;
    let manifest = payload["projectJson"].as_str().ok_or_else(|| {
        ("manifest_invalid".to_owned(), "projectJson is required".to_owned())
    })?;
    let manifest = manifest_bytes(manifest)
        .map_err(|message| ("manifest_invalid".to_owned(), message))?;
    let additions = decode_additions(&payload["additions"])
        .map_err(|message| ("asset_invalid".to_owned(), message))?;
    let retired = rewrite_archive(&absolute, manifest, additions)
        .map_err(|message| ("write_failed".to_owned(), message))?;
    Ok(json!({"ok": true, "fileName": relative, "retired": retired}))
}

/// Commit one editor snapshot. The selection stays locked until the atomic rename.
#[tauri::command]
pub async fn save_scratch_json(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let active = state.active_project_id.lock().unwrap();
        let root = state.workspace_root.lock().unwrap();
        let (Some(project_id), Some(root)) = (active.as_deref(), root.as_deref()) else {
            return json!({"ok": false, "reason": "no_workspace", "message": "no workspace is selected"});
        };
        match save_workspace_project(root, project_id, &payload) {
            Ok(saved) => saved,
            Err((reason, message)) => json!({"ok": false, "reason": reason, "message": message}),
        }
    })
    .await
    .map_err(|error| error.to_string())
}

fn save_workspace_run_target(root: &Path, project_id: &str, payload: &Value) -> Result<(), String> {
    resolve_editor_project(root, project_id, payload).map_err(|(_, message)| message)?;
    let target = serde_json::from_value(payload["runTarget"].clone())
        .map_err(|_| "Unsupported Scratch run target".to_owned())?;
    crate::scratch::write_run_target(root, target)
}

#[tauri::command]
pub async fn set_scratch_run_target(app: tauri::AppHandle, payload: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let active = state.active_project_id.lock().unwrap();
        let root = state.workspace_root.lock().unwrap();
        let (Some(project_id), Some(root)) = (active.as_deref(), root.as_deref()) else {
            return Err("No workspace is selected".to_owned());
        };
        save_workspace_run_target(root, project_id, &payload)
    })
    .await
    .map_err(|error| error.to_string())?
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
    fn run_target_round_trips_without_rewriting_the_archive() {
        use crate::scratch::{read_run_target, RunTarget};

        let root = temp_workspace("targets");
        let other_workspace = temp_workspace("other");
        let fixture = include_bytes!("../../tests/fixtures/scratch-corpus/Flappy Bird!.sb3");
        let path = root.join("game.sb3");
        fs::write(&path, fixture).unwrap();
        write_sb3(&other_workspace.join("game.sb3"), USABLE_SB3);
        assert_eq!(read_run_target(&root).unwrap(), RunTarget::Game);
        let mut payload = json!({"projectId": "author", "fileName": "game.sb3"});
        for (size, target) in [
            ("128x128", RunTarget::Widget128x128),
            ("128x64", RunTarget::Widget128x64),
            ("64x32", RunTarget::Widget64x32),
            ("128x160", RunTarget::Game),
        ] {
            payload["runTarget"] = json!(size);
            save_workspace_run_target(&root, "author", &payload).unwrap();
            assert_eq!(read_run_target(&root).unwrap(), target);
            assert_eq!(read_run_target(&other_workspace).unwrap(), RunTarget::Game);
            assert_eq!(Sha256::digest(fs::read(&path).unwrap()), Sha256::digest(fixture));
        }
        payload["runTarget"] = json!("480x360");
        assert!(save_workspace_run_target(&root, "author", &payload).is_err());
        payload["runTarget"] = json!("128x64");
        assert!(save_workspace_run_target(&root, "another-project", &payload).is_err());
        payload["fileName"] = json!("elsewhere.sb3");
        assert!(save_workspace_run_target(&root, "author", &payload).is_err());
        assert_eq!(read_run_target(&root).unwrap(), RunTarget::Game);
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(other_workspace).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn run_target_metadata_cannot_read_or_write_through_symlinks() {
        use std::os::unix::fs::symlink;
        let root = temp_workspace("linked-metadata");
        let outside = temp_workspace("outside-metadata");
        write_sb3(&root.join("game.sb3"), USABLE_SB3);
        let selection = outside.join("scratch.json");
        let original = r#"{"runTarget":"64x32"}"#;
        fs::write(&selection, original).unwrap();
        let metadata_dir = root.join(".dartsnut");
        let payload = json!({"projectId": "author", "fileName": "game.sb3", "runTarget": "128x64"});
        symlink(&outside, &metadata_dir).unwrap();
        assert!(crate::scratch::read_run_target(&root).is_err());
        assert!(save_workspace_run_target(&root, "author", &payload).is_err());
        fs::remove_file(&metadata_dir).unwrap();
        fs::create_dir(&metadata_dir).unwrap();
        symlink(&selection, metadata_dir.join("scratch.json")).unwrap();
        assert!(crate::scratch::read_run_target(&root).is_err());
        assert!(save_workspace_run_target(&root, "author", &payload).is_err());
        assert_eq!(fs::read_to_string(selection).unwrap(), original);
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(outside).unwrap();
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
        rewrite_archive(&project, edited.as_bytes(), BTreeMap::new()).unwrap();
        assert_eq!(member(&project, "project.json").unwrap(), edited.as_bytes());
        assert_eq!(member(&project, "stage.svg").unwrap(), costume);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn saves_an_archive_with_a_dot_prefixed_manifest() {
        let root = temp_workspace("prefixed-manifest");
        let project = root.join("game.sb3");
        let mut writer = zip::ZipWriter::new(fs::File::create(&project).unwrap());
        writer.start_file("./project.json", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(USABLE_SB3.as_bytes()).unwrap();
        writer.finish().unwrap();
        let edited = r#"{"targets":[{"isStage":true,"name":"Edited stage"}]}"#;
        save_workspace_project(
            &root,
            "original",
            &json!({
                "projectId": "original", "fileName": "game.sb3",
                "projectJson": edited, "additions": []
            }),
        )
        .unwrap();
        assert_eq!(crate::scratch::project_json(&project).as_deref(), Some(edited));
        assert!(member(&project, "./project.json").is_none());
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
        rewrite_archive(&project, USABLE_SB3.as_bytes(), BTreeMap::new()).unwrap();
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
        assert!(rewrite_archive(&broken, USABLE_SB3.as_bytes(), BTreeMap::new()).is_err());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert_eq!(fs::read(&broken).unwrap(), b"not a zip");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn artwork_read_preserves_bytes_and_checks_both_parts_of_project_identity() {
        let root = temp_workspace("artwork-read");
        let project = root.join("game.sb3");
        let svg = b"<svg xmlns='http://www.w3.org/2000/svg' width='17' height='9'><rect width='3' height='9'/></svg>";
        let png = base64::engine::general_purpose::STANDARD
            .decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0c0AAAAASUVORK5CYII=")
            .unwrap();
        let authored = r#"{"targets":[{"isStage":true,"name":"Stage","costumes":[{"name":"Sky","md5ext":"stage.svg","rotationCenterX":4,"rotationCenterY":2}]},{"name":"Sprite","costumes":[{"name":"White","md5ext":"dot.png","bitmapResolution":2}]}]}"#;
        write_sb3_with_asset(&project, authored, svg);
        let mut writer = zip::ZipWriter::new_append(
            fs::OpenOptions::new().read(true).write(true).open(&project).unwrap(),
        ).unwrap();
        writer.start_file("./dot.png", zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(&png).unwrap();
        writer.finish().unwrap();
        let before = fs::read(&project).unwrap();
        let read = |id: &str, file: &str, member: &str| {
            read_workspace_artwork(
                &root,
                "current",
                &json!({"projectId": id, "fileName": file, "memberName": member}),
            )
        };
        let (format, bytes) = read("current", "game.sb3", "stage.svg").unwrap();
        assert_eq!(format, "svg");
        assert_eq!(bytes, svg);
        assert_eq!(read("old", "game.sb3", "stage.svg").unwrap_err().0, "stale_project");
        assert_eq!(read("current", "other.sb3", "stage.svg").unwrap_err().0, "stale_project");
        assert!(read("current", "game.sb3", "../stage.svg").is_err());
        assert!(read("current", "game.sb3", "project.json").is_err());
        assert_eq!(fs::read(&project).unwrap(), before);
        let renamed = authored.replace("\"Sky\"", "\"Sunrise\"").replace("\"White\"", "\"Dot\"");
        save_workspace_project(&root, "current", &json!({
            "projectId": "current", "fileName": "game.sb3", "projectJson": renamed, "additions": []
        })).unwrap();
        assert_eq!(crate::scratch::project_json(&project).as_deref(), Some(renamed.as_str()));
        assert_eq!(read("current", "game.sb3", "stage.svg").unwrap(), ("svg", svg.to_vec()));
        assert_eq!(read("current", "game.sb3", "dot.png").unwrap(), ("png", png));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn asset_edits_round_trip_with_script_order_and_undo() {
        let root = temp_workspace("import-asset");
        let project = root.join("game.sb3");
        let script_edit = r#"{"targets":[{"isStage":true,"name":"Stage","blocks":{"z-flag":{"opcode":"event_whenflagclicked"},"appended-a":{"opcode":"event_whenflagclicked"}},"costumes":[]}]}"#;
        write_sb3_with_asset(&project, USABLE_SB3, b"keep");
        let bytes = b"<svg/>";
        let encoded = "PHN2Zy8+";
        let original = fs::read(&project).unwrap();
        let prepared = prepare_scratch_asset(json!({"fileName":"hero.svg","kind":"costume","bytesBase64":encoded}));
        let member_name = "d4dc56669143034f31aa309635d4113d9ad76a02b1739da22c965ed2049be9e6.svg";
        assert_eq!(prepared["asset"]["md5ext"], member_name);
        assert_eq!(fs::read(&project).unwrap(), original);
        let imported = script_edit.replace(
            r#""costumes":[]"#,
            &format!(r#""costumes":[{}]"#, prepared["asset"]),
        );
        let save = |project_json: &str, additions: Value| {
            let result = save_workspace_project(
                &root,
                "original",
                &json!({
                    "projectId": "original", "fileName": "game.sb3",
                    "projectJson": project_json, "additions": additions
                }),
            )
            .unwrap();
            assert_eq!(crate::scratch::project_json(&project).unwrap(), project_json);
            assert_eq!(member(&project, "stage.svg").unwrap(), b"keep");
            result
        };

        save(script_edit, json!([]));
        save(&imported, json!([{"name": member_name, "bytesBase64": encoded}]));
        assert_eq!(member(&project, member_name).unwrap(), bytes);
        save(&imported.replace("appended-a", "moved-a"), json!([]));
        let undone = save(script_edit, json!([]));
        assert!(member(&project, member_name).is_none());
        assert_eq!(undone["retired"], json!([{"name": member_name, "bytesBase64": encoded}]));
        save(&imported, undone["retired"].clone());
        assert_eq!(member(&project, member_name).unwrap(), bytes);
        let _ = fs::remove_dir_all(root);
    }

    fn bundle_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            writer.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    #[test]
    fn sprite_bundle_round_trips_shared_and_conflicting_artwork_in_one_transaction() {
        let root = temp_workspace("sprite-bundle");
        let project = root.join("game.sb3");
        let untouched = b"<svg xmlns='http://www.w3.org/2000/svg' width='300' height='180'/>";
        let imported = b"<svg xmlns='http://www.w3.org/2000/svg' width='512' height='256'/>";
        let sprite = br#"{"isStage":false,"name":"Bird","blocks":{"z":{"opcode":"event_whenflagclicked"},"a":{"opcode":"event_whenflagclicked"}},"currentCostume":1,"costumes":[{"name":"Fly","md5ext":"stage.svg","rotationCenterX":17,"rotationCenterY":-3,"bitmapResolution":2},{"name":"Glide","md5ext":"also.svg"},{"name":"Rest","md5ext":"original.svg"}],"sounds":[{"name":"Click","assetId":"click","dataFormat":"wav","rate":8000,"sampleCount":1}]}"#;
        let wav = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\0\0";
        write_sb3_with_asset(&project, USABLE_SB3, untouched);
        let prepare = |entries: &[(&str, &[u8])]| {
            crate::scratch_exchange::prepare_sprite_bundle(&bundle_bytes(entries))
                .unwrap_or_else(|message| json!({"ok": false, "message": message}))
        };
        let original = fs::read(&project).unwrap();
        for reporter in ["[4,\"10\"]", "[12,\"score\"]", "[13,0,\"items\"]"] {
            let manifest = format!(r#"{{"isStage":false,"name":"Bad","costumes":[{{"name":"Stage","md5ext":"stage.svg"}}],"sounds":[],"blocks":{{"b":{reporter}}}}}"#);
            assert_eq!(prepare(&[("sprite.json", manifest.as_bytes()), ("stage.svg", untouched)])["ok"], false, "{reporter}");
        }
        let reporter = br#"{"isStage":false,"name":"Good","costumes":[{"name":"Stage","md5ext":"stage.svg"}],"sounds":[],"blocks":{"10":[12,"score","score",10,10],"2":{"opcode":"future_extension"}}}"#;
        assert_eq!(prepare(&[("sprite.json", reporter), ("stage.svg", untouched)])["ok"], true);
        for unsafe_name in ["../stage.svg", "./stage.svg", "hidden/extra.svg", "C:stage.svg"] {
            let refused = prepare(&[("sprite.json", sprite), ("stage.svg", imported), (unsafe_name, imported)]);
            assert_eq!(refused["ok"], false, "{unsafe_name} should be refused");
        }
        assert_eq!(prepare(&[("sprite.json", sprite), ("stage.svg", imported)])["ok"], false);
        let mut duplicate = bundle_bytes(&[("sprite.json", sprite), ("stage.svg", imported), ("other.svg", untouched)]);
        let mut offset = 0;
        while let Some(index) = duplicate[offset..].windows(9).position(|name| name == b"other.svg") {
            offset += index;
            duplicate[offset..offset + 9].copy_from_slice(b"stage.svg");
            offset += 9;
        }
        assert!(crate::scratch_exchange::prepare_sprite_bundle(&duplicate).is_err());
        assert_eq!(fs::read(&project).unwrap(), original);
        let prepared = prepare(&[
            ("sprite.json", sprite), ("stage.svg", imported), ("also.svg", imported),
            ("original.svg", untouched), ("click.wav", wav),
        ]);
        assert_eq!(prepared["ok"], true, "{prepared}");
        assert_eq!(fs::read(&project).unwrap(), original);
        let target_json = prepared["targetJson"].as_str().unwrap();
        let pending_script = r#"{"isStage":true,"name":"Stage","blocks":{"b":{"opcode":"event_whenflagclicked"}}}"#;
        let draft = format!(r#"{{"targets":[{pending_script},{target_json}]}}"#);
        save_workspace_project(&root, "current", &json!({
            "projectId": "current", "fileName": "game.sb3", "projectJson": draft, "additions": prepared["additions"]
        })).unwrap();
        let reopened = crate::scratch::project_json(&project).unwrap();
        assert!(reopened.contains(pending_script));
        assert!(reopened.find(r#""z":{"opcode""#).unwrap() < reopened.find(r#""a":{"opcode""#).unwrap());
        let target = &serde_json::from_str::<Value>(&reopened).unwrap()["targets"][1];
        assert_eq!(target["currentCostume"], 1);
        let flying = &target["costumes"][0];
        let shared = flying["md5ext"].as_str().unwrap();
        assert_eq!(flying["rotationCenterX"], 17);
        assert_eq!(flying["rotationCenterY"], -3);
        assert_eq!(flying["bitmapResolution"], 2);
        assert_eq!(target["costumes"][1]["md5ext"], shared);
        assert_eq!(member(&project, "stage.svg").unwrap(), untouched);
        assert_eq!(member(&project, shared).unwrap(), imported);
        assert_eq!(member(&project, target["costumes"][2]["md5ext"].as_str().unwrap()).unwrap(), untouched);
        assert_eq!(member(&project, target["sounds"][0]["md5ext"].as_str().unwrap()).unwrap(), wav);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn refuses_a_stale_write_even_if_the_next_workspace_has_the_same_file_name() {
        let root = temp_workspace("other-workspace");
        let project = root.join("game.sb3");
        write_sb3(&project, USABLE_SB3);
        let before = fs::read(&project).unwrap();
        let error = save_workspace_project(
            &root,
            "other",
            &json!({
                "projectId": "original", "fileName": "game.sb3",
                "projectJson": r#"{"targets":[{"name":"From another workspace"}]}"#,
                "additions": []
            }),
        )
        .unwrap_err();
        assert_eq!(error.0, "stale_project");
        assert_eq!(fs::read(&project).unwrap(), before);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn member_collision_leaves_the_previous_archive_readable() {
        let root = temp_workspace("member-collision");
        let project = root.join("game.sb3");
        write_sb3_with_asset(&project, USABLE_SB3, b"keep");
        let member_name = format!("{:x}.svg", Sha256::digest(b"<svg/>"));
        let mut writer = zip::ZipWriter::new_append(
            fs::OpenOptions::new().read(true).write(true).open(&project).unwrap(),
        ).unwrap();
        writer.start_file(&member_name, zip::write::SimpleFileOptions::default()).unwrap();
        writer.write_all(b"<oops>").unwrap();
        writer.finish().unwrap();
        let before = fs::read(&project).unwrap();
        let edited = r#"{"targets":[{"isStage":true,"name":"Edited stage"}]}"#;
        let error = save_workspace_project(
            &root,
            "current",
            &json!({
                "projectId": "current", "fileName": "game.sb3", "projectJson": edited,
                "additions": [{"name": member_name, "bytesBase64": "PHN2Zy8+"}]
            }),
        )
        .unwrap_err();
        assert_eq!(error.0, "write_failed");
        assert_eq!(fs::read(&project).unwrap(), before);
        assert_eq!(crate::scratch::project_json(&project).unwrap(), USABLE_SB3);
        assert_eq!(member(&project, &member_name).unwrap(), b"<oops>");
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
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
