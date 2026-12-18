//! Local exchange prepares assets; only the editor's archive transaction authors a project.
use std::collections::{BTreeMap, HashMap};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::sync::LazyLock;

use base64::{engine::general_purpose::STANDARD, Engine};
use quick_xml::{events::Event, Reader};
use serde_json::{json, value::RawValue, Value};
use sha2::{Digest, Sha256};
use tauri_plugin_dialog::DialogExt;

use crate::scratch_project::{asset_format, decode_asset_bytes, MAX_ASSET_BYTES};

fn local_svg_reference(reference: &str) -> bool {
    let reference = reference.trim();
    reference.is_empty() || reference.starts_with('#') || ["png", "jpeg", "gif", "bmp", "webp"].iter().any(|format| {
        reference.strip_prefix("data:image/").and_then(|rest| rest.strip_prefix(format)).is_some_and(|rest| rest.starts_with(";base64,"))
    })
}

fn local_svg_style(style: &str) -> bool {
    if !style.contains(['(', '@', '\\']) {
        return true;
    }
    static URL: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?i)url\(\s*([^)]*)\)").unwrap());
    static COMMENT: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"(?s)/\*.*?\*/").unwrap());
    let style = COMMENT.replace_all(style, "");
    let folded = style.to_ascii_lowercase();
    !style.contains('\\') && !["@import", "image-set(", "image("].iter().any(|token| folded.contains(token))
        && URL.captures_iter(&style).all(|url| local_svg_reference(url[1].trim().trim_matches(['\'', '"'])))
}

/// Imported SVG remains editable XML, but must also be safe when opened as a standalone export.
pub(crate) fn validate_svg(bytes: &[u8], archive_images: bool) -> Result<(), String> {
    let mut reader = Reader::from_reader(bytes);
    let mut depth = 0;
    let mut root = false;
    let mut stylesheet_depth = None;
    let mut stylesheet = String::new();
    let invalid = || "Expected a standalone SVG image.".to_owned();
    let unsafe_content = || "SVG artwork cannot contain active content or external references.".to_owned();
    loop {
        let event = reader.read_event().map_err(|error| error.to_string())?;
        match &event {
            Event::Start(tag) | Event::Empty(tag) => {
                if stylesheet_depth.is_some() {
                    return Err(invalid());
                }
                let local_name = tag.local_name();
                let name = local_name.as_ref().to_ascii_lowercase();
                if depth == 0 {
                    if root || name != b"svg" {
                        return Err(invalid());
                    }
                    root = true;
                }
                if matches!(name.as_slice(), b"script" | b"foreignobject" | b"animate" | b"animatetransform" | b"animatemotion" | b"set" | b"discard") {
                    return Err(unsafe_content());
                }
                for attribute in tag.attributes() {
                    let attribute = attribute.map_err(|error| error.to_string())?;
                    let key = attribute.key.local_name().as_ref().to_ascii_lowercase();
                    let value = attribute.unescape_value().map_err(|error| error.to_string())?;
                    let image_member = archive_images && name == b"image" && key == b"href"
                        && !value.contains(['%', '?', '#'])
                        && member_name(value.trim()).is_some_and(|member| member == value.trim())
                        && value.trim().rsplit('.').next().is_some_and(|ext|
                            ["png", "jpg", "jpeg", "gif", "bmp"].iter().any(|kind| ext.eq_ignore_ascii_case(kind)));
                    if key.starts_with(b"on") || attribute.key.as_ref() == b"xml:base"
                        || (matches!(key.as_slice(), b"href" | b"src") && !image_member && !local_svg_reference(&value))
                        || ((key.as_slice() == b"xmlns" || attribute.key.as_ref().starts_with(b"xmlns:")) && value == "http://www.w3.org/1999/xhtml")
                        || !local_svg_style(&value)
                    {
                        return Err(unsafe_content());
                    }
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                    if name == b"style" {
                        stylesheet_depth = Some(depth);
                    }
                }
            }
            Event::End(_) => {
                if stylesheet_depth == Some(depth) {
                    if !local_svg_style(&stylesheet) {
                        return Err(unsafe_content());
                    }
                    stylesheet_depth = None;
                    stylesheet.clear();
                }
                depth -= 1;
            }
            Event::Text(text) => {
                let text = text.unescape().map_err(|error| error.to_string())?;
                if stylesheet_depth.is_some() {
                    stylesheet.push_str(&text);
                } else if depth == 0 && !text.trim().is_empty() {
                    return Err(invalid());
                }
            }
            Event::CData(text) if stylesheet_depth.is_some() => {
                stylesheet.push_str(std::str::from_utf8(text).map_err(|error| error.to_string())?);
            }
            Event::CData(_) if depth == 0 => return Err(invalid()),
            Event::DocType(_) | Event::PI(_) => return Err(unsafe_content()),
            Event::Eof => return if root && depth == 0 { Ok(()) } else { Err(invalid()) },
            _ => {}
        }
    }
}

fn member_name(name: &str) -> Option<&str> {
    let name = name.strip_prefix("./").unwrap_or(name);
    (!name.is_empty() && !matches!(name, "." | "..") && !name.contains(['/', '\\', ':']) && !name.chars().any(char::is_control))
        .then_some(name)
}

fn read_bundle(bytes: &[u8]) -> Result<HashMap<String, Vec<u8>>, String> {
    const MAX_MEMBERS: usize = 1024;
    let invalid = || "Invalid or ambiguous .sprite3 archive.".to_owned();
    let too_large = || "The expanded sprite bundle exceeds 32 MiB or 1,024 members.".to_owned();
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|error| error.to_string())?;
    if archive.len() > MAX_MEMBERS || archive.decompressed_size().is_none_or(|size| size > MAX_ASSET_BYTES as u128) {
        return Err(too_large());
    }
    let mut members = HashMap::with_capacity(archive.len());
    let mut central = archive.central_directory_start() as usize;
    let mut remaining = MAX_ASSET_BYTES;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|error| error.to_string())?;
        // zip indexes duplicate exact names by their last record. Require every central record to be indexed.
        if entry.central_header_start() != central as u64 {
            return Err(invalid());
        }
        let header = bytes.get(central..central + 46).ok_or_else(invalid)?;
        central += 46 + [28, 30, 32].map(|i| u16::from_le_bytes([header[i], header[i + 1]]) as usize).into_iter().sum::<usize>();
        let name = member_name(entry.name()).filter(|_| entry.is_file())
            .ok_or_else(|| "Sprite bundles must contain only regular files at the archive root.".to_owned())?.to_owned();
        let size = usize::try_from(entry.size()).map_err(|_| too_large())?;
        if size > remaining {
            return Err(too_large());
        }
        let mut content = Vec::with_capacity(size);
        entry.take(size as u64 + 1).read_to_end(&mut content).map_err(|error| error.to_string())?;
        if content.len() != size || members.insert(name, content).is_some() {
            return Err(invalid());
        }
        remaining -= size;
    }
    if bytes.get(central..central + 4) == Some(b"PK\x01\x02") {
        return Err(invalid());
    }
    Ok(members)
}

fn remap_assets<'a>(
    assets: &mut [Value],
    kind: &str,
    members: &'a HashMap<String, Vec<u8>>,
    additions: &mut BTreeMap<String, Value>,
    mapped: &mut HashMap<(&'a str, &'static str), String>,
) -> Result<(), String> {
    for asset in assets {
        let entry = asset.as_object_mut().ok_or("Invalid sprite asset metadata.")?;
        if entry.get("name").and_then(Value::as_str).is_none() {
            return Err("Sprite assets must have names.".to_owned());
        }
        let file_name = match entry.get("md5ext").and_then(Value::as_str) {
            Some(member) => member.to_owned(),
            None => format!("{}.{}", entry.get("assetId").and_then(Value::as_str).ok_or("Asset ID is missing.")?,
                entry.get("dataFormat").and_then(Value::as_str).ok_or("Asset format is missing.")?),
        };
        let name = member_name(&file_name).ok_or("Invalid sprite asset member name.")?;
        let (stored_name, bytes) = members.get_key_value(name).ok_or_else(|| format!("Missing sprite asset: {name}"))?;
        let format = asset_format(name, kind, bytes)?;
        if let Some(declared) = entry.get("dataFormat") {
            let declared = declared.as_str().ok_or("Invalid sprite asset format.")?;
            if !(declared.eq_ignore_ascii_case(format) || (format == "jpg" && declared.eq_ignore_ascii_case("jpeg"))) {
                return Err(format!("Sprite asset format does not match {name}."));
            }
        }
        if kind == "costume" {
            for field in ["bitmapResolution", "rotationCenterX", "rotationCenterY"] {
                if let Some(value) = entry.get(field) {
                    if !value.is_null() && value.as_f64().is_none_or(|value| field == "bitmapResolution" && value <= 0.0) {
                        return Err(format!("Invalid {field} in sprite asset {name}."));
                    }
                }
            }
        }
        let hash = match mapped.entry((stored_name.as_str(), format)) {
            std::collections::hash_map::Entry::Occupied(entry) => entry.into_mut(),
            std::collections::hash_map::Entry::Vacant(entry) => {
                if format == "svg" {
                    validate_svg(bytes, false)?;
                }
                let hash = format!("{:x}", Sha256::digest(bytes));
                let member = format!("{hash}.{format}");
                additions.entry(member.clone()).or_insert_with(|| json!({"name": member, "bytesBase64": STANDARD.encode(bytes)}));
                entry.insert(hash)
            }
        };
        entry.insert("assetId".to_owned(), json!(hash));
        entry.insert("dataFormat".to_owned(), json!(format));
        entry.insert("md5ext".to_owned(), json!(format!("{hash}.{format}")));
    }
    Ok(())
}

fn valid_sprite_blocks(value: &Value) -> bool {
    value.as_object().is_some_and(|blocks| blocks.values().all(|block| {
        if let Some(compact) = block.as_array() {
            return matches!(compact.first().and_then(Value::as_u64), Some(12 | 13))
                && compact.get(1).is_some_and(Value::is_string)
                && compact.get(2).is_some_and(Value::is_string);
        }
        block["opcode"].is_string()
            && ["fields", "inputs"].iter().all(|field| block.get(field).is_none_or(Value::is_object))
            && ["next", "parent"].iter().all(|field| block.get(field).is_none_or(|id| id.is_null() || id.is_string()))
    }))
}

pub(crate) fn prepare_sprite_bundle(bytes: &[u8]) -> Result<Value, String> {
    let mut members = read_bundle(bytes)?;
    let sprite = members.remove("sprite.json").ok_or("Sprite bundle has no sprite.json.")?;
    // Keep nested JSON raw: the order of block keys determines the order of hats.
    let mut target: BTreeMap<String, Box<RawValue>> = serde_json::from_slice(&sprite).map_err(|error| error.to_string())?;
    let fields = |key| target.get(key).map(|raw| serde_json::from_str::<Value>(raw.get())).transpose().map_err(|error| error.to_string());
    if fields("isStage")? != Some(Value::Bool(false))
        || fields("name")?.and_then(|name| name.as_str().map(|name| !name.trim().is_empty())) != Some(true)
        || !fields("blocks")?.as_ref().is_some_and(valid_sprite_blocks)
        || fields("extensionURLs")?.is_some_and(|value| !value.is_null() && value.as_object().is_none_or(|urls| !urls.is_empty()))
    {
        return Err("Expected a sprite target without external extensions.".to_owned());
    }
    for table in ["variables", "lists", "broadcasts", "comments"] {
        if fields(table)?.is_some_and(|value| !value.is_object()) {
            return Err(format!("Invalid sprite {table}."));
        }
    }
    let mut costumes = fields("costumes")?.ok_or("Sprite costumes are missing.")?;
    let mut sounds = fields("sounds")?.ok_or("Sprite sounds are missing.")?;
    let costumes = costumes.as_array_mut().ok_or("Invalid sprite costumes.")?;
    let sounds = sounds.as_array_mut().ok_or("Invalid sprite sounds.")?;
    if let Some(active) = fields("currentCostume")? {
        if active.as_u64().is_none_or(|index| index as u128 >= costumes.len().max(1) as u128) {
            return Err("Invalid active sprite costume.".to_owned());
        }
    }
    let mut additions = BTreeMap::new();
    let mut mapped = HashMap::new();
    remap_assets(costumes, "costume", &members, &mut additions, &mut mapped)?;
    remap_assets(sounds, "sound", &members, &mut additions, &mut mapped)?;
    target.insert("costumes".to_owned(), serde_json::value::to_raw_value(costumes).map_err(|error| error.to_string())?);
    target.insert("sounds".to_owned(), serde_json::value::to_raw_value(sounds).map_err(|error| error.to_string())?);
    let target_json = serde_json::to_string(&target).map_err(|error| error.to_string())?;
    Ok(json!({"ok": true, "targetJson": target_json, "additions": additions.into_values().collect::<Vec<_>>()}))
}

#[tauri::command]
pub async fn prepare_scratch_sprite(payload: Value) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        decode_asset_bytes(payload["bytesBase64"].as_str().unwrap_or(""))
            .and_then(|bytes| prepare_sprite_bundle(&bytes))
            .unwrap_or_else(|message| json!({"ok": false, "reason": "sprite_invalid", "message": message}))
    })
    .await
    .map_err(|error| error.to_string())
}

fn export_bytes(format: &str, encoded: &str) -> Result<Vec<u8>, String> {
    let bytes = decode_asset_bytes(encoded)?;
    match format {
        "svg" => validate_svg(&bytes, false)?,
        "png" => { asset_format("artwork.png", "costume", &bytes)?; }
        _ => return Err("Export requires an SVG or PNG image.".to_owned()),
    }
    Ok(bytes)
}

fn write_export(path: &Path, format: &str, bytes: &[u8]) -> Result<(), String> {
    if !path.extension().and_then(|value| value.to_str()).is_some_and(|value| value.eq_ignore_ascii_case(format)) {
        return Err(format!("Choose a .{format} filename for the export."));
    }
    let staging = path.with_file_name(format!(".{}.artwork-export", uuid::Uuid::new_v4()));
    let mut output = std::fs::OpenOptions::new().write(true).create_new(true).open(&staging).map_err(|error| error.to_string())?;
    let written = output.write_all(bytes).and_then(|()| output.sync_all());
    drop(output);
    let result = written.and_then(|()| std::fs::rename(&staging, path));
    if result.is_err() {
        let _ = std::fs::remove_file(staging);
    }
    result.map_err(|error| error.to_string())
}

/// The renderer cannot choose a filesystem path; only a user-confirmed save dialog can.
#[tauri::command]
pub async fn export_scratch_artwork(app: tauri::AppHandle, payload: Value) -> Result<Value, String> {
    let format = match payload["dataFormat"].as_str() {
        Some("svg") => "svg",
        Some("png") => "png",
        _ => return Err("Export requires an SVG or PNG image.".to_owned()),
    };
    let suggested: String = payload["name"].as_str().unwrap_or("").chars()
        .filter(|character| !character.is_control() && !"/\\:<>\"|?*".contains(*character)).take(100).collect();
    let suggested = suggested.trim_matches(['.', ' ']);
    let name = if suggested.is_empty() { "Artwork" } else { suggested };
    let bytes = tauri::async_runtime::spawn_blocking(move || export_bytes(format, payload["bytesBase64"].as_str().unwrap_or("")))
        .await.map_err(|error| error.to_string())??;
    let (send, receive) = tokio::sync::oneshot::channel();
    app.dialog().file().set_file_name(format!("{name}.{format}"))
        .add_filter(format.to_ascii_uppercase(), &[format]).save_file(move |path| { let _ = send.send(path); });
    let Some(path) = receive.await.map_err(|error| error.to_string())? else {
        return Ok(json!({"saved": false}));
    };
    let path = path.into_path().map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || write_export(&path, format, &bytes))
        .await.map_err(|error| error.to_string())??;
    Ok(json!({"saved": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reopens_both_exports_without_replacing_the_project() {
        let root = std::env::temp_dir().join(format!("scratch-export-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let project = root.join("game.sb3");
        std::fs::write(&project, b"existing project").unwrap();
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="300" height="170"><rect width="300" height="170" fill="#4080ff"/></svg>"##;
        let mut png = Vec::new();
        let pixel = [64, 128, 255, 255];
        {
            let mut encoder = png::Encoder::new(&mut png, 1, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.write_header().unwrap().write_image_data(&pixel).unwrap();
        }
        let svg_path = root.join("artwork.svg");
        let png_path = root.join("artwork.png");
        let svg_bytes = export_bytes("svg", &STANDARD.encode(svg)).unwrap();
        let png_bytes = export_bytes("png", &STANDARD.encode(png)).unwrap();
        write_export(&svg_path, "svg", &svg_bytes).unwrap();
        write_export(&png_path, "png", &png_bytes).unwrap();
        assert_eq!(std::fs::read(&svg_path).unwrap(), svg);
        let mut png_read = png::Decoder::new(std::io::BufReader::new(std::fs::File::open(&png_path).unwrap())).read_info().unwrap();
        let mut rendered = [0; 4];
        let frame = png_read.next_frame(&mut rendered).unwrap();
        assert_eq!((frame.width, frame.height, rendered), (1, 1, pixel));
        assert!(write_export(&project, "svg", &svg_bytes).is_err());
        assert_eq!(std::fs::read(&project).unwrap(), b"existing project");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_svg_that_can_fetch_or_execute_when_opened_outside_an_image_element() {
        for unsafe_svg in [
            "<svg onload='alert(1)'/>",
            "<svg><script>alert(1)</script></svg>",
            "<svg><style>rect{fill:u/**/rl(https://example.test/a.svg)}</style></svg>",
            "<svg><style><![CDATA[@import 'https://example.test/a.css';]]></style></svg>",
            "<svg><image href='&#104;ttps://example.test/a.png'/></svg>",
            "<!DOCTYPE svg [<!ENTITY ext SYSTEM 'file:///local'>]><svg>&ext;</svg>",
            "<?xml-stylesheet href='https://example.test/a.css'?><svg/>",
        ] {
            assert!(export_bytes("svg", &STANDARD.encode(unsafe_svg)).is_err(), "{unsafe_svg}");
            let imported = crate::scratch_project::prepare_scratch_asset(json!({
                "kind": "costume", "fileName": "art.svg", "bytesBase64": STANDARD.encode(unsafe_svg)
            }));
            assert_eq!(imported["ok"], false, "{unsafe_svg}");
        }
    }
}
