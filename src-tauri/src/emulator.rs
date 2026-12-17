//! Rust-owned local emulator runtime.
//!
//! Python remains widget implementation. Rust owns widget supervision,
//! shared-memory ABI, frame polling, renderer events, and process cleanup.

use base64::Engine;
use crate::scratch::RunTarget;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::collections::VecDeque;
#[cfg(unix)]
use std::ffi::CString;
use std::fs;
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::mpsc as std_mpsc;
use std::sync::{Arc, LazyLock, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncRead};
use tokio::process::{Child, Command};
use tokio::sync::mpsc;
use tokio::time::{timeout, MissedTickBehavior};

const PDI_WIDTH: usize = 128;
const PDI_HEIGHT: usize = 160;
const PDI_SIZE: usize = 1 + PDI_WIDTH * PDI_HEIGHT * 3;
/// pydartsnut ABI: button byte, then twelve little-endian x/y pairs.
pub const PDO_SIZE: usize = 50;
const PDO_NAME: &str = "pdoshm";
const POSIX_SHM_NAME_MAX: usize = 31;
const GIF_FPS: usize = 24;
const GIF_MAX_FRAMES: usize = GIF_FPS * 30;
/// pydartsnut maps hardware dart coords 1800..=39800 onto display pixels 0..=127.
const DART_DISPLAY_MAX: i32 = 127;
const DART_COORD_SCALE: i32 = 299;
const DART_COORD_OFFSET: i32 = 1800;

fn json_i32(value: Option<&Value>, default: i32) -> i32 {
    match value {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f as i64))
            .unwrap_or(i64::from(default)) as i32,
        Some(Value::String(s)) => s.parse().unwrap_or(default),
        _ => default,
    }
}

fn hardware_dart_coord(value: i32) -> i32 {
    if (0..=DART_DISPLAY_MAX).contains(&value) {
        value
            .saturating_mul(DART_COORD_SCALE)
            .saturating_add(DART_COORD_OFFSET)
    } else {
        value
    }
}

fn dart_slot_empty(dart: (i32, i32)) -> bool {
    dart.0 < 0 && dart.1 < 0
}

fn resolve_throw_dart_index(command: &Value, darts: &[(i32, i32); 12]) -> Result<usize, String> {
    if command
        .get("index")
        .and_then(Value::as_str)
        .is_some_and(|value| value.eq_ignore_ascii_case("next"))
    {
        return darts
            .iter()
            .copied()
            .position(dart_slot_empty)
            .ok_or_else(|| "all dart slots are occupied".to_owned());
    }
    let index = json_i32(command.get("index"), 0);
    if (0..12).contains(&index) {
        Ok(index as usize)
    } else {
        Err("Dart index out of range".to_owned())
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn unique_pdi_name() -> String {
    let uuid = uuid::Uuid::new_v4().simple().to_string();
    let name = format!("pdi_{}", &uuid[..20]);
    debug_assert!(name.len() < POSIX_SHM_NAME_MAX);
    name
}

#[derive(Debug)]
struct SharedMemory {
    name: String,
    ptr: *mut u8,
    len: usize,
    #[cfg(unix)]
    fd: libc::c_int,
    #[cfg(windows)]
    mapping: windows_sys::Win32::Foundation::HANDLE,
}
unsafe impl Send for SharedMemory {}
unsafe impl Sync for SharedMemory {}

impl SharedMemory {
    fn create(name: impl Into<String>, len: usize) -> Result<Self, String> {
        let name = name.into();
        if len == 0 {
            return Err("shared memory size must be positive".to_owned());
        }
        #[cfg(unix)]
        {
            let c_name =
                CString::new(format!("/{name}")).map_err(|_| "shared memory name contains NUL")?;
            // PDI is unique; PDO is fixed for pydartsnut compatibility.
            unsafe {
                libc::shm_unlink(c_name.as_ptr());
            }
            let fd = unsafe {
                libc::shm_open(
                    c_name.as_ptr(),
                    libc::O_CREAT | libc::O_RDWR,
                    (libc::S_IRUSR | libc::S_IWUSR) as libc::c_uint,
                )
            };
            if fd < 0 {
                return Err(io::Error::last_os_error().to_string());
            }
            if unsafe { libc::ftruncate(fd, len as libc::off_t) } != 0 {
                let error = io::Error::last_os_error().to_string();
                unsafe {
                    libc::close(fd);
                }
                return Err(error);
            }
            let ptr = unsafe {
                libc::mmap(
                    std::ptr::null_mut(),
                    len,
                    libc::PROT_READ | libc::PROT_WRITE,
                    libc::MAP_SHARED,
                    fd,
                    0,
                )
            };
            if ptr == libc::MAP_FAILED {
                let error = io::Error::last_os_error().to_string();
                unsafe {
                    libc::close(fd);
                }
                return Err(error);
            }
            return Ok(Self {
                name,
                ptr: ptr.cast(),
                len,
                fd,
            });
        }
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
            use windows_sys::Win32::System::Memory::{
                CreateFileMappingW, MapViewOfFile, FILE_MAP_ALL_ACCESS, PAGE_READWRITE,
            };
            let wide: Vec<u16> = std::ffi::OsStr::new(&name)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let mapping = unsafe {
                CreateFileMappingW(
                    INVALID_HANDLE_VALUE,
                    std::ptr::null(),
                    PAGE_READWRITE,
                    0,
                    len as u32,
                    wide.as_ptr(),
                )
            };
            if mapping.is_null() {
                return Err(io::Error::last_os_error().to_string());
            }
            let ptr = unsafe { MapViewOfFile(mapping, FILE_MAP_ALL_ACCESS, 0, 0, len) };
            if ptr.Value.is_null() {
                let error = io::Error::last_os_error().to_string();
                unsafe {
                    windows_sys::Win32::Foundation::CloseHandle(mapping);
                }
                return Err(error);
            }
            return Ok(Self {
                name,
                ptr: ptr.Value.cast(),
                len,
                mapping,
            });
        }
        #[allow(unreachable_code)]
        Err("shared memory is unsupported on this platform".to_owned())
    }

    fn read(&self, offset: usize, len: usize) -> Option<&[u8]> {
        offset.checked_add(len).filter(|end| *end <= self.len)?;
        Some(unsafe { std::slice::from_raw_parts(self.ptr.add(offset), len) })
    }

    fn byte(&self, offset: usize) -> Option<u8> {
        self.read(offset, 1).map(|value| value[0])
    }

    fn write_byte(&self, offset: usize, value: u8) -> Result<(), String> {
        if offset >= self.len {
            return Err("shared memory offset out of range".to_owned());
        }
        unsafe {
            self.ptr.add(offset).write_volatile(value);
        }
        Ok(())
    }

    fn write_bytes(&self, offset: usize, value: &[u8]) -> Result<(), String> {
        offset
            .checked_add(value.len())
            .filter(|end| *end <= self.len)
            .ok_or_else(|| "shared memory write out of range".to_owned())?;
        unsafe {
            std::ptr::copy_nonoverlapping(value.as_ptr(), self.ptr.add(offset), value.len());
        }
        Ok(())
    }
}

impl Drop for SharedMemory {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe {
            libc::munmap(self.ptr.cast(), self.len);
            libc::close(self.fd);
            if let Ok(name) = CString::new(format!("/{}", self.name)) {
                libc::shm_unlink(name.as_ptr());
            }
        }
        #[cfg(windows)]
        unsafe {
            windows_sys::Win32::System::Memory::UnmapViewOfFile(
                windows_sys::Win32::System::Memory::MEMORY_MAPPED_VIEW_ADDRESS {
                    Value: self.ptr.cast(),
                },
            );
            windows_sys::Win32::Foundation::CloseHandle(self.mapping);
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmulatorState {
    widget_path: Option<String>,
    widget_id: Option<String>,
    widget_type: Option<String>,
    running: bool,
    fps: u32,
    status: String,
    audio_muted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scratch_setup_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scratch_run_target: Option<RunTarget>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_capture_path: Option<String>,
    gif_recording: bool,
    gif_saving: bool,
    gif_elapsed_ms: u64,
}

impl Default for EmulatorState {
    fn default() -> Self {
        Self {
            widget_path: None,
            widget_id: None,
            widget_type: None,
            running: false,
            fps: 60,
            status: "Idle".to_owned(),
            audio_muted: false,
            last_error: None,
            scratch_setup_error: None,
            scratch_run_target: None,
            last_capture_path: None,
            gif_recording: false,
            gif_saving: false,
            gif_elapsed_ms: 0,
        }
    }
}

#[derive(Clone, Debug)]
struct WidgetLog {
    source: &'static str,
    text: String,
    timestamp_ms: i64,
}

fn emit_log(app: &AppHandle, log: WidgetLog) {
    if !log.text.trim().is_empty() {
        let _ = app.emit(
            "emulator:log",
            json!({
                "source": log.source, "text": log.text, "timestampMs": log.timestamp_ms
            }),
        );
    }
}

fn bridge_log(text: impl Into<String>, source: &'static str) -> WidgetLog {
    WidgetLog {
        source,
        text: format!("[bridge] {}", text.into()),
        timestamp_ms: now_ms(),
    }
}

fn normalize_distribution(value: &str) -> String {
    value
        .split(|ch: char| !(ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-')))
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|ch| !matches!(ch, '.' | '_' | '-'))
        .flat_map(char::to_lowercase)
        .collect()
}

/// What a workspace folder turns out to be, and which file it runs.
#[derive(Debug)]
struct Classification {
    kind: String,
    config: Value,
    app_id: String,
    /// The `.sb3` a Scratch workspace runs, kept from the scan that decided the
    /// kind so a launch never reads the archive a second time.
    payload: Option<PathBuf>,
    scratch_run_target: Option<RunTarget>,
}

fn classify_workspace(path: &Path) -> Result<Classification, String> {
    // Scratch runs first, for the same reason it does in the eligibility
    // classifier: a folder holding an `.sb3` is answering a different question
    // than "where is pyproject.toml", and failing hard here is the message this
    // project kind exists to stop.
    if let crate::scratch::ScratchWorkspace::Project {
        path: payload,
        app_id,
    } = crate::scratch::scan_workspace(path)
    {
        return Ok(Classification {
            kind: "scratch".to_owned(),
            config: Value::Object(Default::default()),
            app_id,
            payload: Some(payload),
            scratch_run_target: Some(crate::scratch::read_run_target(path)?),
        });
    }
    let body = fs::read_to_string(path.join("pyproject.toml"))
        .map_err(|_| "pyproject.toml was not found".to_owned())?;
    let parsed: toml::Value = toml::from_str(&body)
        .map_err(|error| format!("Could not parse pyproject.toml: {error}"))?;
    let project = parsed
        .get("project")
        .and_then(toml::Value::as_table)
        .ok_or_else(|| "pyproject.toml must contain a [project] table".to_owned())?;
    let app_id = project
        .get("name")
        .and_then(toml::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "pyproject.toml [project].name must not be empty".to_owned())?;
    if project
        .get("version")
        .and_then(toml::Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_none()
    {
        return Err("pyproject.toml [project].version must not be empty".to_owned());
    }
    let dependencies = project
        .get("dependencies")
        .and_then(toml::Value::as_array)
        .ok_or_else(|| {
            "pyproject.toml [project].dependencies must be an array of strings".to_owned()
        })?;
    if !dependencies
        .iter()
        .filter_map(toml::Value::as_str)
        .any(|item| normalize_distribution(item) == "pydartsnut")
    {
        return Err("pyproject.toml must declare pydartsnut in [project].dependencies".to_owned());
    }
    let conf_path = path.join("conf.json");
    if !conf_path.exists() {
        return Ok(Classification {
            kind: "game".to_owned(),
            config: Value::Object(Default::default()),
            app_id: app_id.to_owned(),
            payload: None,
            scratch_run_target: None,
        });
    }
    let conf: Value = serde_json::from_str(
        &fs::read_to_string(conf_path)
            .map_err(|error| format!("Broken widget conf.json: {error}"))?,
    )
    .map_err(|error| format!("Broken widget conf.json: {error}"))?;
    if conf.get("type").and_then(Value::as_str) == Some("game") {
        return Ok(Classification {
            kind: "game".to_owned(),
            config: Value::Object(Default::default()),
            app_id: app_id.to_owned(),
            payload: None,
            scratch_run_target: None,
        });
    }
    if !conf.is_object() || conf.get("size").is_none() || conf.get("fields").is_none() {
        return Err("Broken widget conf.json: size and fields are required".to_owned());
    }
    Ok(Classification {
        kind: "widget".to_owned(),
        config: conf,
        app_id: app_id.to_owned(),
        payload: None,
        scratch_run_target: None,
    })
}

/// The argv `uv` starts a workspace of `kind` with. Which file runs is a
/// decision, so a kind this launcher has no entry point for fails by name
/// instead of quietly running `main.py`.
fn launch_args(
    kind: &str,
    workspace: &Path,
    params: &str,
    shm: &str,
    data_store: Option<&Path>,
) -> Result<Vec<String>, String> {
    match kind {
        "python" => {
            let mut args = vec![
                "run".to_owned(),
                "--no-sync".to_owned(),
                "--directory".to_owned(),
                workspace.to_string_lossy().into_owned(),
                "main.py".to_owned(),
                "--params".to_owned(),
                params.to_owned(),
                "--shm".to_owned(),
                shm.to_owned(),
            ];
            if let Some(path) = data_store {
                args.extend([
                    "--data-store".to_owned(),
                    path.to_string_lossy().into_owned(),
                ]);
            }
            Ok(args)
        }
        other => Err(format!("no launch entry point for project kind {other}")),
    }
}

/// The environment variable a developer points at a local engine checkout's
/// virtualenv. Unset means the packaged resolution, which #29 owns.
pub const SCRATCH_ENGINE_DEV: &str = "DARTSNUT_SCRATCH_ENGINE_DEV";

async fn resolve_scratch_python(
    runtime: &crate::runtime::ManagedRuntimePaths,
    resources: &Path,
    app_data: &Path,
    dev_override: Option<&Path>,
) -> Result<PathBuf, String> {
    if let Some(venv) = dev_override {
        let python = crate::runtime::scratch_engine_python(venv);
        return if python.is_file() {
            Ok(python)
        } else {
            Err(format!(
                "{SCRATCH_ENGINE_DEV} has no interpreter at {}",
                python.display()
            ))
        };
    }
    crate::runtime::ensure_scratch_engine(runtime, resources, app_data).await
}

/// Scratch previews share desktop controls, but only games attach to the game ABI.
fn scratch_launch(
    payload: Option<&Path>,
    target: RunTarget,
    shm: &str,
    data_store: Option<&Path>,
    python: PathBuf,
    seed: Option<&str>,
) -> Result<(PathBuf, Vec<String>), String> {
    let payload = payload.ok_or_else(|| "a scratch workspace has no .sb3 to run".to_owned())?;
    let mut args = vec![
        "-m".to_owned(),
        "pydartsnut_scratch".to_owned(),
        "--sb3".to_owned(),
        payload.to_string_lossy().into_owned(),
        "--shm".to_owned(),
        shm.to_owned(),
    ];
    if target.is_widget() {
        let (width, height) = target.dimensions();
        args.extend(["--desktop-widget-size".to_owned(), width.to_string(), height.to_string()]);
    }
    if let Some(path) = data_store {
        args.extend([
            "--data-store".to_owned(),
            path.to_string_lossy().into_owned(),
        ]);
    }
    if let Some(seed) = seed.filter(|value| !value.trim().is_empty()) {
        args.extend(["--seed".to_owned(), seed.trim().to_owned()]);
    }
    Ok((python, args))
}

/// The environment override, read once at launch so a test can drive the
/// decision without touching the process environment.
fn engine_override() -> Option<PathBuf> {
    std::env::var_os(SCRATCH_ENGINE_DEV)
        .map(PathBuf::from)
        .filter(|path| !path.as_os_str().is_empty())
}

/// True when launching a workspace of `kind` needs the workspace's own `.venv`.
/// A Scratch workspace has no `pyproject.toml` to sync, so asking for one would
/// recreate the fault this project kind exists to end (ADR-0001).
fn needs_workspace_venv(kind: &str) -> bool {
    kind != "scratch"
}

/// True when launching a workspace of `kind` hands the running process its
/// green flag and stop through the control file (ADR-0005).
/// Flag and Stop drive a running Scratch engine through its control file
/// (ADR-0005). A Python game has no control file, so the command is not its
/// business and quietly does nothing; a Scratch project with no data store is
/// an error worth surfacing.
fn run_control(
    kind: &str,
    control: Option<&mut crate::control_file::ControlFile>,
    action: crate::control_file::Action,
) -> Result<(), String> {
    if !drives_control_file(kind) {
        return Ok(());
    }
    let control = control.ok_or_else(|| "no control file for this workspace".to_owned())?;
    match action {
        crate::control_file::Action::GreenFlag => control.green_flag(),
        crate::control_file::Action::Stop => control.stop(),
    }
    .map(|_| ())
}

#[derive(PartialEq, Eq)]
struct ScratchArchiveStamp {
    modified: SystemTime,
    len: u64,
    #[cfg(unix)]
    inode: u64,
}

impl ScratchArchiveStamp {
    fn read(path: &Path) -> Option<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        let metadata = fs::metadata(path).ok()?;
        Some(Self {
            modified: metadata.modified().ok()?,
            len: metadata.len(),
            #[cfg(unix)]
            inode: metadata.ino(),
        })
    }

    fn requires_reload(path: &Path, loaded: Option<&Self>) -> bool {
        loaded.is_none() || Self::read(path).as_ref() != loaded
    }
}

/// Every command the renderer may send. The protocol type in
/// `packages/emulator-protocol` is the source of truth; this list exists because
/// the payload arrives as arbitrary JSON, and a command missing here is refused
/// before it reaches the engine — silently, from the caller's point of view.
pub const EMULATOR_COMMANDS: [&str; 15] = [
    "set_path",
    "set_params",
    "stop_widget",
    "shutdown",
    "reload_widget",
    "green_flag",
    "stop",
    "set_audio_muted",
    "set_button",
    "throw_dart",
    "remove_dart_at",
    "clear_darts",
    "capture_screenshot",
    "start_gif_recording",
    "stop_gif_recording",
];

pub fn supports_command(kind: &str) -> bool {
    EMULATOR_COMMANDS.contains(&kind)
}

/// Darts whose moment has come: removed from the queue and returned in order.
fn take_due_darts(pending: &mut Vec<(Instant, usize)>, now: Instant) -> Vec<usize> {
    let (due, later): (Vec<_>, Vec<_>) = pending.drain(..).partition(|(when, _)| *when <= now);
    *pending = later;
    due.into_iter().map(|(_, index)| index).collect()
}

/// How long a Scratch "dart" stays written before its slot is cleared. Long
/// enough for the engine to poll it, short enough that a second throw of the
/// same index is a second click.
const TRANSIENT_DART: Duration = Duration::from_millis(120);

fn drives_control_file(kind: &str) -> bool {
    kind == "scratch"
}

fn dimensions(config: Option<&Value>) -> Result<(usize, usize), String> {
    let Some(size) = config
        .and_then(|value| value.get("size"))
        .and_then(Value::as_array)
    else {
        return Ok((PDI_WIDTH, PDI_HEIGHT));
    };
    if size.len() != 2 {
        return Err("Widget conf.json size must contain width and height".to_owned());
    }
    let width = size[0]
        .as_u64()
        .ok_or_else(|| "Widget width must be an integer".to_owned())? as usize;
    let height = size[1]
        .as_u64()
        .ok_or_else(|| "Widget height must be an integer".to_owned())? as usize;
    if width == 0 || height == 0 || width.saturating_mul(height).saturating_mul(3) + 1 > PDI_SIZE {
        return Err("Widget framebuffer exceeds 128x160 RGB shared-memory capacity".to_owned());
    }
    Ok((width, height))
}

fn repo_root(app: &AppHandle) -> PathBuf {
    let mut roots = Vec::new();
    if let Some(value) = std::env::var_os("DARTSNUT_REPO_ROOT") {
        roots.push(PathBuf::from(value));
    }
    if let Ok(value) = app.path().resource_dir() {
        roots.push(value);
    }
    if let Ok(mut current) = std::env::current_dir() {
        for _ in 0..6 {
            roots.push(current.clone());
            if !current.pop() {
                break;
            }
        }
    }
    roots
        .into_iter()
        .find(|root| root.join("PixelDarts.png").is_file() || root.join("assets").is_dir())
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn launch_env(runtime: &crate::runtime::ManagedRuntimePaths) -> Vec<(String, String)> {
    let mut env: std::collections::HashMap<String, String> =
        crate::runtime::managed_environment(runtime)
            .into_iter()
            .collect();
    for key in [
        "VIRTUAL_ENV",
        "PYTHONHOME",
        "PYTHONPATH",
        "PYTHONUSERBASE",
        "UV_NO_PROJECT",
        "UV_NO_SYNC",
        "UV_PROJECT_ENVIRONMENT",
    ] {
        env.remove(key);
    }
    env.insert("PYTHONNOUSERSITE".to_owned(), "1".to_owned());
    env.insert("UV_NO_PYTHON_DOWNLOADS".to_owned(), "never".to_owned());
    env.insert("UV_NO_MANAGED_PYTHON".to_owned(), "1".to_owned());
    env.insert(
        "UV_PYTHON".to_owned(),
        runtime.python.to_string_lossy().into_owned(),
    );
    env.insert("PYTHONUNBUFFERED".to_owned(), "1".to_owned());
    env.into_iter().collect()
}

async fn terminate_widget(child: &mut Child) {
    let pid = child.id();
    #[cfg(unix)]
    if let Some(pid) = pid {
        unsafe {
            libc::kill(-(pid as libc::pid_t), libc::SIGTERM);
        }
    }
    let exited = timeout(Duration::from_secs(2), child.wait()).await.is_ok();
    if !exited {
        #[cfg(unix)]
        if let Some(pid) = pid {
            unsafe {
                libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        if let Some(pid) = pid {
            let mut command = Command::new("taskkill");
            crate::runtime::configure_child_process(&mut command);
            let _ = command
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .status()
                .await;
        }
        let _ = child.kill().await;
        let _ = timeout(Duration::from_secs(2), child.wait()).await;
    }
}

struct EmulatorCore {
    workspace_root: PathBuf,
    runtime: crate::runtime::ManagedRuntimePaths,
    app_data: PathBuf,
    scratch_resources: PathBuf,
    state: EmulatorState,
    current_path: Option<PathBuf>,
    current_params: Value,
    config: Option<Value>,
    /// The `.sb3` this workspace runs, when its kind runs one.
    payload_path: Option<PathBuf>,
    loaded_scratch_archive: Option<ScratchArchiveStamp>,
    /// The control file the engine polls, for the kinds that run one.
    control: Option<crate::control_file::ControlFile>,
    data_store_path: Option<PathBuf>,
    /// Scratch darts that have been seen and must now be cleared: a click there
    /// is an impact, not a dart left on a board, so the same slot can be thrown
    /// again once the engine has had a frame to read it.
    transient_darts: Vec<(Instant, usize)>,
    child: Option<Child>,
    pdi: SharedMemory,
    pdo: SharedMemory,
    log_tx: mpsc::UnboundedSender<WidgetLog>,
    pending_logs: VecDeque<WidgetLog>,
    stream_tail: String,
    last_frame: Option<Vec<u8>>,
    frame_width: usize,
    frame_height: usize,
    capture_base_name: String,
    button_state: u8,
    darts: [(i32, i32); 12],
    gif_started: Option<Instant>,
    gif_zoom: u32,
    gif_frames: Vec<Vec<u8>>,
    gif_width: usize,
    gif_height: usize,
    #[allow(clippy::type_complexity)]
    gif_save_rx: Option<std_mpsc::Receiver<Result<(Vec<String>, PathBuf), String>>>,
    gif_save_thread: Option<JoinHandle<()>>,
    stall_started: Option<Instant>,
    last_stall_warning: Option<Instant>,
}

impl EmulatorCore {
    fn new(app: &AppHandle, log_tx: mpsc::UnboundedSender<WidgetLog>) -> Result<Self, String> {
        let pdi = SharedMemory::create(unique_pdi_name(), PDI_SIZE)?;
        pdi.write_byte(0, 1)?;
        let pdo = SharedMemory::create(PDO_NAME, PDO_SIZE)?;
        pdo.write_bytes(1, &[0xff; 48])?;
        pdo.write_byte(49, 100)?;
        let runtime = app
            .state::<crate::commands::AppState>()
            .runtime
            .require_ready()?;
        let scratch_resources = app
            .path()
            .resource_dir()
            .map_err(|error| error.to_string())?
            .join("scratch-engine");
        #[cfg(debug_assertions)]
        let scratch_resources = if scratch_resources.join("dependency-wheels.json").is_file() {
            scratch_resources
        } else {
            Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/scratch-engine")
        };
        let core = Self {
            workspace_root: repo_root(app),
            app_data: app.path().app_data_dir().map_err(|error| error.to_string())?,
            scratch_resources,
            runtime,
            state: EmulatorState::default(),
            current_path: None,
            current_params: Value::Object(Default::default()),
            config: None,
            payload_path: None,
            loaded_scratch_archive: None,
            control: None,
            data_store_path: None,
            transient_darts: Vec::new(),
            child: None,
            pdi,
            pdo,
            log_tx,
            pending_logs: VecDeque::new(),
            stream_tail: String::new(),
            last_frame: None,
            frame_width: PDI_WIDTH,
            frame_height: PDI_HEIGHT,
            capture_base_name: "capture".to_owned(),
            button_state: 0,
            darts: [(-1, -1); 12],
            gif_started: None,
            gif_zoom: 4,
            gif_frames: Vec::new(),
            gif_width: 0,
            gif_height: 0,
            gif_save_rx: None,
            gif_save_thread: None,
            stall_started: None,
            last_stall_warning: None,
        };
        core.write_button_state()?;
        core.write_darts()?;
        Ok(core)
    }

    fn snapshot(&mut self) -> EmulatorState {
        if let Some(child) = self.child.as_mut() {
            if let Ok(Some(status)) = child.try_wait() {
                self.state.running = false;
                self.state.status = "Widget exited".to_owned();
                if !status.success()
                    && self.state.last_error.is_none()
                    && !self.stream_tail.trim().is_empty()
                {
                    self.state.last_error = Some(
                        self.stream_tail
                            .chars()
                            .rev()
                            .take(2000)
                            .collect::<String>()
                            .chars()
                            .rev()
                            .collect(),
                    );
                }
                self.child = None;
            }
        }
        self.state.clone()
    }

    fn write_button_state(&self) -> Result<(), String> {
        self.pdo.write_byte(0, self.button_state)
    }

    fn expire_transient_darts(&mut self) {
        let due = take_due_darts(&mut self.transient_darts, Instant::now());
        if due.is_empty() {
            return;
        }
        for index in due {
            self.darts[index] = (-1, -1);
        }
        let _ = self.write_darts();
    }

    fn write_darts(&self) -> Result<(), String> {
        for (index, (x, y)) in self.darts.iter().copied().enumerate() {
            let base = index * 4 + 1;
            self.pdo.write_bytes(
                base,
                &(if x < 0 { u16::MAX } else { x as u16 }).to_le_bytes(),
            )?;
            self.pdo.write_bytes(
                base + 2,
                &(if y < 0 { u16::MAX } else { y as u16 }).to_le_bytes(),
            )?;
        }
        Ok(())
    }

    fn invalidate_frame(&mut self) -> Result<(), String> {
        self.last_frame = None;
        self.frame_width = PDI_WIDTH;
        self.frame_height = PDI_HEIGHT;
        self.pdi.write_byte(0, 1)
    }

    fn load_config(&mut self, path: &Path, params: Value) -> Result<(), String> {
        let path = if path.is_absolute() {
            path.to_path_buf()
        } else {
            self.workspace_root.join(path)
        };
        let path = fs::canonicalize(path).map_err(|_| "widget path not found".to_owned())?;
        if !path.is_dir() {
            return Err("widget path is not a directory".to_owned());
        }
        let classification = classify_workspace(&path)?;
        self.current_path = Some(path.clone());
        self.current_params = params;
        if self.payload_path != classification.payload {
            self.loaded_scratch_archive = None;
        }
        self.payload_path = classification.payload;
        self.data_store_path = Some(
            self.workspace_root
                .join("user")
                .join("guest")
                .join(&classification.app_id),
        );
        if let Some(path) = self.data_store_path.as_ref() {
            fs::create_dir_all(path).map_err(|e| e.to_string())?;
        }
        self.control = if classification.kind == "scratch" {
            self.data_store_path
                .as_ref()
                .map(crate::control_file::ControlFile::new)
        } else {
            None
        };
        self.state.scratch_setup_error = None;
        self.state.scratch_run_target = classification.scratch_run_target;
        self.state.widget_path = Some(path.to_string_lossy().into_owned());
        self.state.widget_id = Some(classification.app_id);
        self.state.widget_type = Some(classification.kind);
        self.capture_base_name = classification
            .config
            .get("name")
            .and_then(Value::as_str)
            .map(|value| {
                value
                    .chars()
                    .map(|ch| if ch.is_whitespace() { '_' } else { ch })
                    .collect()
            })
            .map(|value: String| {
                if value.is_empty() {
                    "capture".to_owned()
                } else {
                    value
                }
            })
            .unwrap_or_else(|| "capture".to_owned());
        self.config = Some(classification.config);
        self.state.status.clear();
        Ok(())
    }

    async fn prepare_venv(&mut self, path: &Path) -> Result<(), String> {
        if !path.join("main.py").is_file() {
            return Err(format!(
                "Workspace venv skipped: missing main.py in {}",
                path.display()
            ));
        }
        self.state.status = "venv:Preparing workspace environment…".to_owned();
        let mut command = Command::new(&self.runtime.uv);
        command
            .arg("sync")
            .arg("--directory")
            .arg(path)
            .current_dir(path)
            .env_clear()
            .envs(launch_env(&self.runtime));
        crate::runtime::configure_child_process(&mut command);
        let output = command.output().await.map_err(|e| e.to_string())?;
        for (source, body) in [("stdout", &output.stdout), ("stderr", &output.stderr)] {
            for line in String::from_utf8_lossy(body)
                .lines()
                .filter(|line| !line.trim().is_empty())
            {
                self.pending_logs.push_back(WidgetLog {
                    source,
                    text: line.to_owned(),
                    timestamp_ms: now_ms(),
                });
            }
        }
        if !output.status.success() {
            return Err("Failed to prepare workspace Python environment (uv sync)".to_owned());
        }
        Ok(())
    }

    async fn stop_widget(&mut self) {
        if self.state.gif_recording {
            let _ = self.stop_gif();
        }
        if let Some(mut child) = self.child.take() {
            self.queue_log("Stopping running widget process.", "stdout");
            terminate_widget(&mut child).await;
        }
        self.state.running = false;
        self.state.status = "Widget stopped".to_owned();
        let _ = self.invalidate_frame();
    }

    /// Take the widget slot for a launch: the previous child stops, then the
    /// argv comes back. Both failure classes — a kind with no entry point, and
    /// the venv that runs after this — are reported from behind the stop, so a
    /// launch that cannot start never leaves the old widget painting under the
    /// new workspace's identity. The stop is passed in rather than called so
    /// the order can be asserted without spawning a process.
    async fn stop_previous_child<T>(
        launch: Result<T, String>,
        stop: impl Future<Output = ()>,
    ) -> Result<T, String> {
        stop.await;
        launch
    }

    async fn start_widget(&mut self, workspace: Option<PathBuf>) -> Result<(), String> {
        let path = workspace
            .or_else(|| self.current_path.clone())
            .ok_or_else(|| "No widget path is configured".to_owned())?;
        self.load_config(&path, self.current_params.clone())?;
        // `load_config` has already classified the workspace and resolved its payload.
        let kind: &'static str = match self.state.widget_type.as_deref() {
            Some("scratch") => "scratch",
            _ => "python",
        };
        let params = serde_json::to_string(&self.current_params).map_err(|e| e.to_string())?;
        let seed = std::env::var("DARTSNUT_SCRATCH_SEED").ok();
        let launch: Result<(PathBuf, Vec<String>), String> = if let Some(target) = self.state.scratch_run_target {
            let python = match resolve_scratch_python(
                &self.runtime,
                &self.scratch_resources,
                &self.app_data,
                engine_override().as_deref(),
            )
            .await
            {
                Ok(python) => python,
                Err(error) => {
                    self.state.scratch_setup_error = Some(error.clone());
                    return Err(error);
                }
            };
            scratch_launch(
                self.payload_path.as_deref(),
                target,
                &self.pdi.name,
                self.data_store_path.as_deref(),
                python,
                seed.as_deref(),
            )
        } else {
            launch_args(
                kind,
                &path,
                &params,
                &self.pdi.name,
                self.data_store_path.as_deref(),
            )
            .map(|args| (self.runtime.uv.clone(), args))
        };
        let (program, args) = Self::stop_previous_child(launch, self.stop_widget()).await?;
        // A Scratch workspace has no environment of its own to sync: the engine
        // runs from its own virtualenv (ADR-0001).
        if needs_workspace_venv(kind) {
            self.prepare_venv(&path).await?;
        }
        let mut command = Command::new(&program);
        command
            .args(&args)
            .current_dir(&path)
            .env_clear()
            .envs(launch_env(&self.runtime))
            .env("SDL_VIDEODRIVER", "dummy");
        if let Some(data_store) = self.data_store_path.as_deref() {
            command.env("DARTSNUT_DATA_STORE", data_store);
        }
        if let Some(seed) = seed.as_deref().filter(|value| !value.trim().is_empty()) {
            command.env("DARTSNUT_SCRATCH_SEED", seed.trim());
        }
        if self.state.audio_muted {
            command.env("SDL_AUDIODRIVER", "dummy");
        } else {
            command.env_remove("SDL_AUDIODRIVER");
        }
        let verbose = std::env::var("DARTSNUT_EMULATOR_VERBOSE")
            .ok()
            .is_some_and(|value| {
                matches!(
                    value.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes"
                )
            });
        if verbose {
            command.env_remove("PYGAME_HIDE_SUPPORT_PROMPT");
        } else {
            command.env("PYGAME_HIDE_SUPPORT_PROMPT", "1");
        }
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        crate::runtime::configure_child_process(&mut command);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            unsafe {
                command.as_std_mut().pre_exec(|| {
                    if libc::setsid() == -1 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
        }
        self.queue_log(
            format!("launch command cwd={} argv={args:?}", path.display()),
            "stdout",
        );
        // Replace a previous run's stop/sequence before the new engine can poll.
        if let Some(control) = self.control.as_mut() {
            control.green_flag()?;
        }
        if self.state.scratch_run_target.is_some_and(RunTarget::is_widget) {
            self.button_state = 0;
            self.darts = [(-1, -1); 12];
            self.transient_darts.clear();
            self.write_button_state()?;
            self.write_darts()?;
        }
        let archive_stamp = self.payload_path.as_deref().and_then(ScratchArchiveStamp::read);
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        self.spawn_reader(stdout, "stdout");
        self.spawn_reader(stderr, "stderr");
        let pid = child.id();
        self.child = Some(child);
        self.loaded_scratch_archive = archive_stamp;
        self.state.running = true;
        self.state.status.clear();
        self.state.last_error = None;
        self.stream_tail.clear();
        self.queue_log(
            format!(
                "Child process started{}.",
                pid.map(|v| format!(" (pid={v})")).unwrap_or_default()
            ),
            "stdout",
        );
        Ok(())
    }

    fn spawn_reader<T>(&self, stream: Option<T>, source: &'static str)
    where
        T: AsyncRead + Unpin + Send + 'static,
    {
        let Some(stream) = stream else {
            return;
        };
        let tx = self.log_tx.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = tokio::io::BufReader::new(stream).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    let _ = tx.send(WidgetLog {
                        source,
                        text: line,
                        timestamp_ms: now_ms(),
                    });
                }
            }
        });
    }

    fn queue_log(&mut self, text: impl Into<String>, source: &'static str) {
        self.pending_logs.push_back(bridge_log(text, source));
    }

    async fn apply(&mut self, command: Value) {
        let action = command
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let result = match action {
            "set_path" => command
                .get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| "set_path requires string path".to_owned())
                .and_then(|path| self.load_config(Path::new(path), self.current_params.clone())),
            "set_params" => command
                .get("params")
                .filter(|v| v.is_object())
                .cloned()
                .ok_or_else(|| "set_params requires object params".to_owned())
                .map(|params| {
                    self.current_params = params;
                    self.state.status = "Params updated".to_owned();
                }),
            "shutdown" => {
                self.queue_log("shutdown requested", "stdout");
                self.stop_widget().await;
                self.state.status = "Shutting down".to_owned();
                Ok(())
            }
            "stop_widget" => {
                self.queue_log("stop_widget requested", "stdout");
                self.stop_widget().await;
                let muted = self.state.audio_muted;
                self.current_path = None;
                self.config = None;
                self.payload_path = None;
                self.control = None;
                self.data_store_path = None;
                self.current_params = Value::Object(Default::default());
                self.state = EmulatorState {
                    audio_muted: muted,
                    ..EmulatorState::default()
                };
                Ok(())
            }
            "reload_widget" => {
                self.state.last_error = None;
                // A reload is a relaunch, always (ADR-0005). A Scratch engine
                // reads its archive once, at launch, so answering this with a
                // green flag replayed the file it already had — after a
                // workspace switch the reload button did nothing, and a save
                // never reached the run. The flag is its own command.
                self.queue_log(
                    format!(
                        "reload_widget requested for {}",
                        self.current_path
                            .as_ref()
                            .map(|p| p.display().to_string())
                            .unwrap_or_else(|| "(no path set)".to_owned())
                    ),
                    "stdout",
                );
                let workspace = command.get("path").and_then(Value::as_str).map(PathBuf::from);
                self.start_widget(workspace).await
            }
            "set_audio_muted" | "set_button" | "throw_dart" | "remove_dart_at" | "clear_darts"
                if self.state.scratch_run_target.is_some_and(RunTarget::is_widget) => Ok(()),
            "set_audio_muted" => {
                let muted = command
                    .get("muted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let running = self.child.is_some()
                    && self
                        .child
                        .as_mut()
                        .and_then(|child| child.try_wait().ok())
                        .flatten()
                        .is_none();
                self.state.audio_muted = muted;
                self.state.status = if muted {
                    "Audio muted"
                } else {
                    "Audio unmuted"
                }
                .to_owned();
                self.queue_log(
                    format!("emulator audio {}", if muted { "muted" } else { "unmuted" }),
                    "stdout",
                );
                if running {
                    self.start_widget(None).await
                } else {
                    Ok(())
                }
            }
            "set_button" => {
                let button = command
                    .get("button")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_uppercase();
                let mask = match button.as_str() {
                    "A" => 1,
                    "B" => 2,
                    "UP" => 4,
                    "RIGHT" => 8,
                    "LEFT" => 16,
                    "DOWN" => 32,
                    _ => {
                        self.fail(action, "Unknown button");
                        return;
                    }
                };
                let pressed = command
                    .get("pressed")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                if pressed {
                    self.button_state |= mask;
                } else {
                    self.button_state &= !mask;
                }
                self.write_button_state().map(|_| {
                    self.state.status =
                        format!("Button {button} {}", if pressed { "down" } else { "up" })
                })
            }
            "throw_dart" => {
                let index = match resolve_throw_dart_index(&command, &self.darts) {
                    Ok(index) => index,
                    Err(error) => {
                        self.fail(action, &error);
                        return;
                    }
                };
                self.darts[index] = (
                    hardware_dart_coord(json_i32(command.get("x"), -1)),
                    hardware_dart_coord(json_i32(command.get("y"), -1)),
                );
                if drives_control_file(self.state.widget_type.as_deref().unwrap_or("")) {
                    self.transient_darts
                        .push((Instant::now() + TRANSIENT_DART, index));
                }
                self.write_darts()
                    .map(|_| self.state.status = format!("Dart {} placed", index + 1))
            }
            "remove_dart_at" => {
                let point = (
                    hardware_dart_coord(json_i32(command.get("x"), -1)),
                    hardware_dart_coord(json_i32(command.get("y"), -1)),
                );
                if let Some(dart) = self.darts.iter_mut().find(|dart| **dart == point) {
                    *dart = (-1, -1);
                }
                self.write_darts()
                    .map(|_| self.state.status = "Dart removed".to_owned())
            }
            "clear_darts" => {
                self.darts = [(-1, -1); 12];
                self.write_darts()
                    .map(|_| self.state.status = "All darts cleared".to_owned())
            }
            "green_flag"
                if self.payload_path.as_deref().is_some_and(|path| {
                    ScratchArchiveStamp::requires_reload(path, self.loaded_scratch_archive.as_ref())
                }) =>
            {
                self.start_widget(None).await
            }
            "green_flag" => run_control(
                self.state.widget_type.as_deref().unwrap_or(""),
                self.control.as_mut(),
                crate::control_file::Action::GreenFlag,
            )
            .map(|()| self.state.status = "Green flag".to_owned()),
            "stop" => run_control(
                self.state.widget_type.as_deref().unwrap_or(""),
                self.control.as_mut(),
                crate::control_file::Action::Stop,
            )
            .map(|()| self.state.status = "Stopped".to_owned()),
            "capture_screenshot" => {
                self.capture_screenshot(
                    command.get("zoom").and_then(Value::as_u64).unwrap_or(1) as u32
                )
            }
            "start_gif_recording" => self.start_gif_recording(
                command.get("zoom").and_then(Value::as_u64).unwrap_or(4) as u32,
            ),
            "stop_gif_recording" => self.stop_gif(),
            _ => Err(format!("Unsupported command: {action}")),
        };
        if let Err(error) = result {
            self.fail(action, &error);
        }
    }

    fn fail(&mut self, action: &str, error: &str) {
        self.queue_log(format!("{action} failed: {error}"), "stderr");
        self.state.last_error = Some(error.to_owned());
        self.state.status = if self.state.scratch_setup_error.as_deref() == Some(error) {
            "Scratch setup failed"
        } else {
            "Command failed"
        }
        .to_owned();
    }

    fn zoom(value: u32) -> Result<u32, String> {
        if matches!(value, 1 | 2 | 4) {
            Ok(value)
        } else {
            Err("Capture zoom must be 1, 2, or 4".to_owned())
        }
    }

    fn capture_dir(&self) -> Result<PathBuf, String> {
        let home = std::env::var_os("HOME")
            .or_else(|| std::env::var_os("USERPROFILE"))
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let downloads = home.join("Downloads").join("Dartsnut");
        if fs::create_dir_all(&downloads).is_ok() {
            return Ok(downloads);
        }
        let fallback = self.workspace_root.join("capture");
        fs::create_dir_all(&fallback).map_err(|e| e.to_string())?;
        Ok(fallback)
    }

    fn capture_screenshot(&mut self, value: u32) -> Result<(), String> {
        let zoom = Self::zoom(value)?;
        let frame = self
            .last_frame
            .as_ref()
            .ok_or_else(|| "No frame available yet for screenshot capture".to_owned())?;
        let timestamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string();
        let mut dir = self.capture_dir()?;
        let mockup = build_capture_canvas(frame, self.frame_width, self.frame_height, &self.workspace_root);
        let write = |dir: &Path| save_screenshot_images(
            dir, &self.capture_base_name, &timestamp, (self.frame_width, self.frame_height), zoom, frame, &mockup,
        );
        let names = match write(&dir) {
            Ok(names) => names,
            Err(first_error) => {
                let fallback = self.workspace_root.join("capture");
                if dir == fallback {
                    return Err(first_error);
                }
                fs::create_dir_all(&fallback).map_err(|_| first_error.clone())?;
                dir = fallback;
                write(&dir).map_err(|_| first_error)?
            }
        };
        self.state.last_capture_path = Some(dir.to_string_lossy().into_owned());
        self.state.status = format!("Screenshot captured: {}", names.join(", "));
        Ok(())
    }

    fn start_gif_recording(&mut self, value: u32) -> Result<(), String> {
        let zoom = Self::zoom(value)?;
        if self.state.gif_recording {
            return Err("A GIF recording is already active".to_owned());
        }
        if self.state.gif_saving {
            return Err("Wait for the current GIF to finish saving".to_owned());
        }
        let frame = self
            .last_frame
            .as_ref()
            .ok_or_else(|| "No frame available yet for GIF recording".to_owned())?;
        self.gif_started = Some(Instant::now());
        self.gif_zoom = zoom;
        self.gif_width = self.frame_width;
        self.gif_height = self.frame_height;
        self.gif_frames = vec![frame.clone()];
        self.state.gif_recording = true;
        self.state.gif_elapsed_ms = 0;
        self.state.status = "Recording GIF".to_owned();
        Ok(())
    }

    fn update_gif(&mut self) {
        let Some(started) = self.gif_started else {
            return;
        };
        let elapsed = started.elapsed();
        let target =
            ((elapsed.as_secs_f64() * GIF_FPS as f64).ceil() as usize).clamp(1, GIF_MAX_FRAMES);
        if (self.frame_width, self.frame_height) == (self.gif_width, self.gif_height) {
            if let Some(frame) = &self.last_frame {
                while self.gif_frames.len() < target {
                    self.gif_frames.push(frame.clone());
                }
            }
        }
        self.state.gif_elapsed_ms = elapsed.as_millis().min(30_000) as u64;
        if elapsed >= Duration::from_secs(30) {
            let _ = self.begin_gif_save();
        }
    }

    fn stop_gif(&mut self) -> Result<(), String> {
        if !self.state.gif_recording {
            return Err("No GIF recording is active".to_owned());
        }
        if self
            .gif_started
            .is_some_and(|started| started.elapsed() < Duration::from_secs(30))
        {
            self.update_gif();
        }
        self.begin_gif_save()
    }

    fn begin_gif_save(&mut self) -> Result<(), String> {
        if !self.state.gif_recording {
            return Ok(());
        }
        let frames = std::mem::take(&mut self.gif_frames);
        let dir = self.capture_dir()?;
        let timestamp = chrono::Local::now().format("%Y-%m-%d_%H-%M-%S").to_string();
        let source_width = self.gif_width;
        let source_height = self.gif_height;
        let zoom = self.gif_zoom;
        let base_name = self.capture_base_name.clone();
        let (tx, rx) = std_mpsc::channel();
        let thread = std::thread::spawn(move || {
            let result = save_recorded_gifs(
                &dir,
                &frames,
                source_width,
                source_height,
                zoom,
                &base_name,
                &timestamp,
            );
            let _ = tx.send(result.map(|names| (names, dir)));
        });
        self.gif_started = None;
        self.state.gif_recording = false;
        self.state.gif_saving = true;
        self.state.status = "Saving GIF".to_owned();
        self.gif_save_rx = Some(rx);
        self.gif_save_thread = Some(thread);
        Ok(())
    }

    fn poll_gif_save(&mut self) {
        let Some(rx) = self.gif_save_rx.as_ref() else {
            return;
        };
        let Ok(result) = rx.try_recv() else {
            return;
        };
        if let Some(thread) = self.gif_save_thread.take() {
            let _ = thread.join();
        }
        self.gif_save_rx = None;
        self.state.gif_saving = false;
        match result {
            Ok((names, dir)) => {
                self.state.last_error = None;
                self.state.last_capture_path = Some(dir.to_string_lossy().into_owned());
                self.state.status = format!("GIF recorded: {}", names.join(", "));
            }
            Err(error) => {
                self.state.last_error = Some(error.clone());
                self.state.status = "GIF save failed".to_owned();
                self.queue_log(format!("GIF save failed: {error}"), "stderr");
            }
        }
    }

    fn read_frame(&mut self) -> Option<Value> {
        if self.pdi.byte(0)? != 0 {
            return None;
        }
        let _ = self.pdi.write_byte(0, 2);
        let result = (|| {
            let (width, height) = match self.state.scratch_run_target {
                Some(target) => target.dimensions(),
                None => dimensions(self.config.as_ref())?,
            };
            let length = width
                .checked_mul(height)
                .and_then(|v| v.checked_mul(3))
                .ok_or_else(|| "invalid frame dimensions".to_owned())?;
            let frame = self
                .pdi
                .read(1, length)
                .ok_or_else(|| "frame outside shared memory".to_owned())?
                .to_vec();
            Ok::<_, String>((width, height, frame))
        })();
        let _ = self.pdi.write_byte(0, 1);
        let (width, height, frame) = result.ok()?;
        self.last_frame = Some(frame.clone());
        self.frame_width = width;
        self.frame_height = height;
        Some(
            json!({ "width": width, "height": height, "rgbBase64": base64::engine::general_purpose::STANDARD.encode(frame), "timestampMs": now_ms() }),
        )
    }

    async fn tick(&mut self, app: &AppHandle) {
        let _ = self.snapshot();
        if let Some(frame) = self.read_frame() {
            let _ = app.emit("emulator:frame", frame);
            self.stall_started = None;
            self.last_stall_warning = None;
        } else if self.state.running
            && self
                .child
                .as_mut()
                .and_then(|child| child.try_wait().ok())
                .flatten()
                .is_none()
            && self.pdi.byte(0) == Some(1)
        {
            let started = *self.stall_started.get_or_insert_with(Instant::now);
            if started.elapsed() >= Duration::from_secs(5)
                && self
                    .last_stall_warning
                    .is_none_or(|last| last.elapsed() >= Duration::from_secs(5))
            {
                self.last_stall_warning = Some(Instant::now());
                emit_log(app, WidgetLog { source: "stdout", text: "[bridge] Widget subprocess is alive but the emulator receives no RGB frames (shared-memory gate stays 1). Call pydartsnut Dartsnut.update_frame_buffer each frame from your main loop, or confirm the project uses pydartsnut for display.".to_owned(), timestamp_ms: now_ms() });
            }
        } else {
            self.stall_started = None;
        }
        self.expire_transient_darts();
        self.update_gif();
        self.poll_gif_save();
        while let Some(log) = self.pending_logs.pop_front() {
            emit_log(app, log);
        }
    }

    fn take_log(&mut self, log: WidgetLog) {
        self.stream_tail = format!("{}\n{}: {}", self.stream_tail, log.source, log.text)
            .chars()
            .rev()
            .take(4000)
            .collect::<String>()
            .chars()
            .rev()
            .collect();
        self.pending_logs.push_back(log);
    }

    async fn shutdown(&mut self) {
        self.stop_widget().await;
        if let Some(thread) = self.gif_save_thread.take() {
            let _ = thread.join();
        }
        self.poll_gif_save();
    }
}

fn resize_rgb(
    source: &[u8],
    stride: usize,
    [x, y, width, height]: [usize; 4],
    zoom: u32,
) -> (Cow<'_, [u8]>, usize, usize) {
    let zoom = zoom as usize;
    if zoom == 1 && x == 0 && width == stride {
        let start = y * stride * 3;
        return (
            Cow::Borrowed(&source[start..start + width * height * 3]),
            width,
            height,
        );
    }
    let output_width = width.saturating_mul(zoom);
    let output_height = height.saturating_mul(zoom);
    let mut output = vec![0; output_width.saturating_mul(output_height).saturating_mul(3)];
    for row in 0..output_height {
        let start = ((y + row / zoom) * stride + x) * 3;
        for col in 0..output_width {
            let source_index = start + (col / zoom) * 3;
            let output_index = (row * output_width + col) * 3;
            output[output_index..output_index + 3]
                .copy_from_slice(&source[source_index..source_index + 3]);
        }
    }
    (Cow::Owned(output), output_width, output_height)
}

fn save_screenshot_images(
    dir: &Path,
    name: &str,
    timestamp: &str,
    size: (usize, usize),
    zoom: u32,
    frame: &[u8],
    hardware: &[u8],
) -> Result<Vec<String>, String> {
    let (width, height) = size;
    let mut names = vec![format!("{name}_{timestamp}.png"), format!("{name}_surface_{timestamp}.png")];
    let write = (|| {
        save_rgb_png(&dir.join(&names[0]), hardware, CAPTURE_WIDTH, CAPTURE_HEIGHT)?;
        save_rgb_png(&dir.join(&names[1]), frame, width, height)?;
        if zoom > 1 {
            names.push(format!("{name}_presentation_{zoom}x_{timestamp}.png"));
            let (scaled, width, height) = resize_rgb(frame, width, [0, 0, width, height], zoom);
            save_rgb_png(&dir.join(&names[2]), &scaled, width, height)?;
        }
        Ok(())
    })();
    if write.is_err() {
        for name in &names {
            let _ = fs::remove_file(dir.join(name));
        }
    }
    write.map(|()| names)
}

const CAPTURE_WIDTH: usize = 588;
const CAPTURE_HEIGHT: usize = 800;

#[derive(Deserialize)]
struct PixelRect {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
}

#[derive(Deserialize)]
struct PanelCalibration {
    main: PixelRect,
    bottom: PixelRect,
}

static PANEL_CALIBRATION: LazyLock<PanelCalibration> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../packages/emulator-protocol/src/panelCalibration.json"))
        .expect("valid built-in panel calibration")
});

struct CapturePanel {
    source: [usize; 4],
    hardware: [usize; 4],
}

fn capture_panels(width: usize, height: usize) -> impl Iterator<Item = CapturePanel> {
    let game = (width, height) == (128, 160);
    let calibration = &PANEL_CALIBRATION;
    let PixelRect { x, y, width: hardware_width, height: hardware_height } = calibration.main;
    let main = CapturePanel {
        source: [0, 0, width, if game { 128 } else { height }],
        hardware: [
            x, y, hardware_width,
            if (width, height) == (128, 64) { hardware_height / 2 } else { hardware_height },
        ],
    };
    let bottom = |source_y| {
        let PixelRect { x, y, width, height } = calibration.bottom;
        CapturePanel { source: [0, source_y, 64, 32], hardware: [x, y, width, height] }
    };
    let (first, second) = match (width, height) {
        (128, 160) => (main, Some(bottom(128))),
        (64, 32) => (bottom(0), None),
        _ => (main, None),
    };
    std::iter::once(first).chain(second)
}

fn blit_capture_panel(canvas: &mut [u8], frame: &[u8], stride: usize, panel: CapturePanel) {
    let [sx, sy, sw, sh] = panel.source;
    let [dx, dy, dw, dh] = panel.hardware;
    for y in 0..dh {
        // Match the preview's nearest-neighbour pixel centres, rounding exact ties down.
        let row = sy + ((2 * y + 1) * sh - 1) / (2 * dh);
        for x in 0..dw {
            let col = sx + ((2 * x + 1) * sw - 1) / (2 * dw);
            let from = (row * stride + col) * 3;
            let to = ((dy + y) * CAPTURE_WIDTH + dx + x) * 3;
            canvas[to..to + 3].copy_from_slice(&frame[from..from + 3]);
        }
    }
    let darken = |pixel: &mut [u8]| {
        for channel in pixel {
            *channel = (u16::from(*channel) * 204 / 255) as u8;
        }
    };
    // The main mockup keeps its calibrated grid even for legacy surfaces.
    let (columns, rows) = if dw == 512 {
        (dw / 4, dh / 4)
    } else {
        (sw, sh)
    };
    for col in 0..columns {
        let x = dx + (col * dw + columns / 2) / columns;
        for row in dy..dy + dh {
            let p = (row * CAPTURE_WIDTH + x) * 3;
            darken(&mut canvas[p..p + 3]);
        }
    }
    for row in 0..rows {
        let y = dy + (row * dh + rows / 2) / rows;
        let p = (y * CAPTURE_WIDTH + dx) * 3;
        for pixel in canvas[p..p + dw * 3].chunks_exact_mut(3) {
            darken(pixel);
        }
    }
}

fn blend_rgba_over_rgb(base: &mut [u8], overlay: &[u8]) {
    for (dst, src) in base.chunks_exact_mut(3).zip(overlay.chunks_exact(4)) {
        let alpha = src[3] as u16;
        let inv = 255 - alpha;
        for i in 0..3 {
            dst[i] = ((src[i] as u16 * alpha + dst[i] as u16 * inv) / 255) as u8;
        }
    }
}

fn build_capture_canvas(frame: &[u8], width: usize, height: usize, workspace: &Path) -> Vec<u8> {
    let mut canvas = vec![0u8; CAPTURE_WIDTH * CAPTURE_HEIGHT * 3];
    for panel in capture_panels(width, height) {
        blit_capture_panel(&mut canvas, frame, width, panel);
    }
    if let Ok(bytes) = fs::read(workspace.join("PixelDarts.png")) {
        if let Ok(decoder) = png::Decoder::new(std::io::Cursor::new(bytes)).read_info() {
            let mut reader = decoder;
            let Some(size) = reader.output_buffer_size() else {
                return canvas;
            };
            let mut buf = vec![0; size];
            if let Ok(info) = reader.next_frame(&mut buf) {
                let overlay = &buf[..info.buffer_size()];
                if info.width as usize == CAPTURE_WIDTH
                    && info.height as usize == CAPTURE_HEIGHT
                    && info.color_type == png::ColorType::Rgba
                {
                    blend_rgba_over_rgb(&mut canvas, overlay);
                }
            }
        }
    }
    canvas
}

fn save_rgb_png(path: &Path, rgb: &[u8], width: usize, height: usize) -> Result<(), String> {
    let file = fs::File::create(path).map_err(|error| error.to_string())?;
    let mut encoder = png::Encoder::new(file, width as u32, height as u32);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
    writer
        .write_image_data(rgb)
        .map_err(|error| error.to_string())
}

fn gif_lzw(indices: &[u8]) -> Vec<u8> {
    let mut result = Vec::with_capacity(indices.len() * 2);
    let mut buffer = 0u32;
    let mut count = 0u8;
    let emit = |code: u16, result: &mut Vec<u8>, buffer: &mut u32, count: &mut u8| {
        *buffer |= u32::from(code) << *count;
        *count += 9;
        while *count >= 8 {
            result.push((*buffer & 0xff) as u8);
            *buffer >>= 8;
            *count -= 8;
        }
    };
    emit(256, &mut result, &mut buffer, &mut count);
    for index in indices {
        emit(256, &mut result, &mut buffer, &mut count);
        emit(u16::from(*index), &mut result, &mut buffer, &mut count);
    }
    emit(257, &mut result, &mut buffer, &mut count);
    if count > 0 {
        result.push(buffer as u8);
    }
    result
}

fn gif_frame_durations(frame_count: usize) -> Vec<u16> {
    let mut durations = Vec::with_capacity(frame_count);
    let mut previous_cs = 0usize;
    for index in 0..frame_count {
        let next_cs = ((index + 1) * 100 + GIF_FPS / 2) / GIF_FPS;
        durations.push((next_cs.saturating_sub(previous_cs)).clamp(1, u16::MAX as usize) as u16);
        previous_cs = next_cs;
    }
    durations
}

fn save_recorded_gifs(
    dir: &Path,
    frames: &[Vec<u8>],
    source_width: usize,
    source_height: usize,
    zoom: u32,
    base_name: &str,
    timestamp: &str,
) -> Result<Vec<String>, String> {
    if frames
        .iter()
        .any(|frame| frame.len() < source_width * source_height * 3)
    {
        return Err("Invalid GIF frame".to_owned());
    }
    let suffixes = if (source_width, source_height) == (128, 160) {
        ["_main", "_bottom"]
    } else {
        ["", ""]
    };
    capture_panels(source_width, source_height)
        .zip(suffixes)
        .map(|(panel, suffix)| {
            let name = format!("{base_name}{suffix}_{timestamp}.gif");
            save_gif(&dir.join(&name), frames, source_width, panel.source, zoom)?;
            Ok(name)
        })
        .collect()
}

fn save_gif(
    path: &Path,
    frames: &[Vec<u8>],
    source_width: usize,
    crop: [usize; 4],
    zoom: u32,
) -> Result<(), String> {
    let Some(first) = frames.first() else {
        return Err("Cannot save an empty GIF recording".to_owned());
    };
    let width = crop[2] * zoom as usize;
    let height = crop[3] * zoom as usize;
    if width > u16::MAX as usize || height > u16::MAX as usize {
        return Err("GIF dimensions exceed format limit".to_owned());
    }
    let (first, _, _) = resize_rgb(first, source_width, crop, 1);
    let mut palette = Vec::<[u8; 3]>::with_capacity(256);
    for pixel in first.chunks_exact(3) {
        let color = [pixel[0], pixel[1], pixel[2]];
        if !palette.contains(&color) && palette.len() < 256 {
            palette.push(color);
        }
    }
    while palette.len() < 256 {
        palette.push([0, 0, 0]);
    }
    let mut output = Vec::new();
    output.extend_from_slice(b"GIF89a");
    output.extend_from_slice(&(width as u16).to_le_bytes());
    output.extend_from_slice(&(height as u16).to_le_bytes());
    output.extend_from_slice(&[0xf7, 0, 0]);
    for color in &palette {
        output.extend_from_slice(color);
    }
    output.extend_from_slice(&[0x21, 0xff, 0x0b]);
    output.extend_from_slice(b"NETSCAPE2.0");
    output.extend_from_slice(&[0x03, 0x01, 0x00, 0x00, 0x00]);
    let durations = gif_frame_durations(frames.len());
    for (frame_index, source) in frames.iter().enumerate() {
        let (scaled, _, _) = resize_rgb(source, source_width, crop, zoom);
        let indices: Vec<u8> = scaled
            .chunks_exact(3)
            .map(|pixel| {
                palette
                    .iter()
                    .enumerate()
                    .min_by_key(|(_, color)| {
                        let dr = i32::from(pixel[0]) - i32::from(color[0]);
                        let dg = i32::from(pixel[1]) - i32::from(color[1]);
                        let db = i32::from(pixel[2]) - i32::from(color[2]);
                        dr * dr + dg * dg + db * db
                    })
                    .map(|(index, _)| index as u8)
                    .unwrap_or(0)
            })
            .collect();
        output.extend_from_slice(&[0x21, 0xf9, 0x04, 0x00]);
        output.extend_from_slice(&durations[frame_index].to_le_bytes());
        output.extend_from_slice(&[0x00, 0x00]);
        output.push(0x2c);
        output.extend_from_slice(&[0; 4]); // Image left and top offsets.
        output.extend_from_slice(&(width as u16).to_le_bytes());
        output.extend_from_slice(&(height as u16).to_le_bytes());
        output.push(0);
        let encoded = gif_lzw(&indices);
        output.push(8);
        for chunk in encoded.chunks(255) {
            output.push(chunk.len() as u8);
            output.extend_from_slice(chunk);
        }
        output.push(0);
    }
    output.push(0x3b);
    fs::write(path, output).map_err(|error| error.to_string())
}

async fn run_loop(
    app: AppHandle,
    mut commands: mpsc::Receiver<Value>,
    mut core: EmulatorCore,
    mut logs: mpsc::UnboundedReceiver<WidgetLog>,
) {
    let _ = app.emit("emulator:state", core.snapshot());
    let mut interval = tokio::time::interval(Duration::from_millis(10));
    interval.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut heartbeat = tokio::time::interval(Duration::from_millis(500));
    heartbeat.set_missed_tick_behavior(MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            command = commands.recv() => match command {
                Some(command) => {
                    let shutdown = command.get("type").and_then(Value::as_str) == Some("shutdown");
                    core.apply(command).await;
                    let _ = app.emit("emulator:state", core.snapshot());
                    while let Some(log) = core.pending_logs.pop_front() { emit_log(&app, log); }
                    if shutdown { break; }
                }
                None => break,
            },
            Some(log) = logs.recv() => core.take_log(log),
            _ = interval.tick() => core.tick(&app).await,
            _ = heartbeat.tick() => { let _ = app.emit("emulator:state", core.snapshot()); },
        }
    }
    core.shutdown().await;
    let _ = app.emit("emulator:state", json!({"widgetPath":null,"running":false,"fps":0,"status":"Bridge stopped","audioMuted":false}));
}

struct RuntimeInner {
    command: Mutex<Option<mpsc::Sender<Value>>>,
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    last_path: Mutex<Option<String>>,
}

pub struct EmulatorRuntime {
    inner: Arc<RuntimeInner>,
}

impl Default for EmulatorRuntime {
    fn default() -> Self {
        Self {
            inner: Arc::new(RuntimeInner {
                command: Mutex::new(None),
                task: Mutex::new(None),
                last_path: Mutex::new(None),
            }),
        }
    }
}

impl EmulatorRuntime {
    pub(crate) fn persist_last_path(app: &AppHandle, value: Option<&str>) {
        let Some(path) = app
            .path()
            .app_data_dir()
            .ok()
            .map(|p| p.join("emulator-state.json"))
        else {
            return;
        };
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let tmp = path.with_extension("json.tmp");
        if let Ok(bytes) = serde_json::to_vec_pretty(&json!({"lastWidgetDir":value})) {
            let _ = fs::write(&tmp, bytes).and_then(|_| fs::rename(tmp, path));
        }
    }

    pub fn load_last_path(&self, app: &AppHandle) {
        let value = app
            .path()
            .app_data_dir()
            .ok()
            .map(|p| p.join("emulator-state.json"))
            .and_then(|path| fs::read_to_string(path).ok())
            .and_then(|body| serde_json::from_str::<Value>(&body).ok())
            .and_then(|body| {
                body.get("lastWidgetDir")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        if let Ok(mut slot) = self.inner.last_path.lock() {
            *slot = value;
        }
    }

    pub fn set_last_path(&self, app: &AppHandle, value: String) {
        if let Ok(mut slot) = self.inner.last_path.lock() {
            *slot = Some(value.clone());
        }
        Self::persist_last_path(app, Some(&value));
    }

    fn validate_path(
        app: &AppHandle,
        allowed: Option<&Path>,
        raw: &str,
    ) -> Result<PathBuf, String> {
        let base = app
            .path()
            .resource_dir()
            .or_else(|_| std::env::current_dir().map_err(Into::into))
            .map_err(|error: tauri::Error| error.to_string())?;
        let base = fs::canonicalize(base).unwrap_or_else(|_| PathBuf::from("."));
        let allowed =
            allowed.map(|path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()));
        let candidate = if Path::new(raw).is_absolute() {
            PathBuf::from(raw)
        } else if let Some(root) = allowed.as_ref() {
            root.join(raw)
        } else {
            base.join(raw)
        };
        let resolved =
            fs::canonicalize(candidate).map_err(|_| "widget path not found".to_owned())?;
        if !resolved.starts_with(&base)
            && !allowed
                .as_ref()
                .is_some_and(|root| resolved.starts_with(root))
        {
            return Err("widget path escapes allowed workspace".to_owned());
        }
        Ok(resolved)
    }

    async fn ensure_task(&self, app: &AppHandle) -> Result<mpsc::Sender<Value>, String> {
        if let Ok(slot) = self.inner.command.lock() {
            if let Some(sender) = slot.as_ref().filter(|sender| !sender.is_closed()) {
                return Ok(sender.clone());
            }
        }
        let (sender, receiver) = mpsc::channel(32);
        let (log_sender, log_receiver) = mpsc::unbounded_channel();
        let core = EmulatorCore::new(app, log_sender)?;
        let task = tauri::async_runtime::spawn(run_loop(app.clone(), receiver, core, log_receiver));
        *self
            .inner
            .command
            .lock()
            .map_err(|_| "emulator state unavailable")? = Some(sender.clone());
        *self
            .inner
            .task
            .lock()
            .map_err(|_| "emulator state unavailable")? = Some(task);
        Ok(sender)
    }

    pub async fn send(
        &self,
        app: &AppHandle,
        allowed: Option<&Path>,
        mut command: Value,
    ) -> Result<(), String> {
        let kind = command.get("type").and_then(Value::as_str);
        if kind == Some("set_path")
            || (kind == Some("reload_widget") && command.get("path").is_some())
        {
            let raw = command.get("path").and_then(Value::as_str).unwrap_or("");
            let resolved = Self::validate_path(app, allowed, raw)?;
            command["path"] = Value::String(resolved.to_string_lossy().into_owned());
            if let Ok(mut slot) = self.inner.last_path.lock() {
                *slot = command
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                Self::persist_last_path(app, slot.as_deref());
            }
        }
        let sender = self.ensure_task(app).await?;
        sender
            .send(command)
            .await
            .map_err(|_| "emulator task unavailable".to_owned())
    }

    pub async fn stop(&self) {
        let sender = self
            .inner
            .command
            .lock()
            .ok()
            .and_then(|mut slot| slot.take());
        if let Some(sender) = sender {
            let _ = sender.send(json!({"type":"shutdown"})).await;
        }
        if let Some(task) = self.inner.task.lock().ok().and_then(|mut slot| slot.take()) {
            let _ = timeout(Duration::from_secs(3), task).await;
        }
    }

    pub fn last_path(&self) -> Option<String> {
        self.inner
            .last_path
            .lock()
            .ok()
            .and_then(|value| value.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    const BLACK: [u8; 3] = [0, 0, 0];
    const RED: [u8; 3] = [255, 0, 0];
    const GREEN: [u8; 3] = [0, 255, 0];
    const BLUE: [u8; 3] = [0, 0, 255];
    const MAGENTA: [u8; 3] = [255, 0, 255];

    fn marked_frame(width: usize, height: usize) -> Vec<u8> {
        (0..height)
            .flat_map(|y| (0..width).flat_map(move |x| match (x, y) {
                (64.., 128..) => MAGENTA,
                (1, 4) => RED,
                (127, 63 | 127) => RED,
                (1, 129) => GREEN,
                (60, 158) => BLUE,
                (_, 6) => GREEN,
                _ => BLACK,
            }))
            .collect()
    }

    fn pixel(rgb: &[u8], stride: usize, x: usize, y: usize) -> [u8; 3] {
        let start = (y * stride + x) * 3;
        rgb[start..start + 3].try_into().unwrap()
    }

    #[test]
    fn capture_hardware_places_native_panels() {
        let dir = std::env::temp_dir().join(format!("dartsnut-overlay-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        for (width, height) in [(128, 64), (128, 128), (64, 32), (128, 160)] {
            let frame = marked_frame(width, height);
            let capture = build_capture_canvas(&frame, width, height, &dir);
            let at = |x, y| pixel(&capture, 588, x, y);
            assert_eq!(at(44, 56), if width == 128 { RED } else { BLACK });
            assert_eq!(at(44, 48), BLACK, "do not double the marker's y coordinate");
            assert_eq!(at(44, 64), if width == 128 { GREEN } else { BLACK });
            assert_eq!(at(548, 292), if width == 128 { RED } else { BLACK });
            assert_eq!(at(548, 548), if height >= 128 { RED } else { BLACK });
            assert_eq!(at(130, 625), if width == 64 { RED } else { BLACK });
            assert_eq!(at(130, 609), if height == 160 { GREEN } else { BLACK });
            assert_eq!(at(448, 767), if height == 160 { BLUE } else { BLACK });
            assert_eq!(at(448, 771), if height == 160 { BLUE } else { BLACK });
            assert!(!capture.chunks_exact(3).any(|p| p[0] != 0 && p[2] != 0));
        }
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn capture_raw_surface_keeps_hidden_footer() {
        let dir = std::env::temp_dir().join(format!("dartsnut-png-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        for (width, height) in [(128, 64), (128, 128), (64, 32), (128, 160)] {
            let frame = marked_frame(width, height);
            let hardware = build_capture_canvas(&frame, width, height, &dir);
            save_screenshot_images(&dir, "game", "now", (width, height), 2, &frame, &hardware).unwrap();
            let png = |name| png::Decoder::new(io::BufReader::new(fs::File::open(dir.join(name)).unwrap())).read_info().unwrap();
            let mut raw = png("game_surface_now.png");
            assert_eq!((raw.info().width, raw.info().height), (width as u32, height as u32));
            let mut pixels = vec![0; frame.len()];
            raw.next_frame(&mut pixels).unwrap();
            assert_eq!(pixels, frame, "the native file retains every source pixel");
            let presentation = png("game_presentation_2x_now.png");
            assert_eq!((presentation.info().width, presentation.info().height), (2 * width as u32, 2 * height as u32));
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn capture_gif_writes_native_panel_rectangles() {
        let dir = std::env::temp_dir().join(format!("dartsnut-gif-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        for (width, height, expected) in [
            (128, 64, &[(256, 128)][..]),
            (128, 128, &[(256, 256)][..]),
            (64, 32, &[(128, 64)][..]),
            (128, 160, &[(256, 256), (128, 64)][..]),
        ] {
            let frame = marked_frame(width, height);
            let names =
                save_recorded_gifs(&dir, &[frame], width, height, 2, "frame", "test").unwrap();
            assert_eq!(names.len(), expected.len());
            for (name, &(w, h)) in names.iter().zip(expected) {
                let bytes = fs::read(dir.join(name)).unwrap();
                let dims = |offset| u16::from_le_bytes([bytes[offset], bytes[offset + 1]]);
                assert_eq!((dims(6), dims(8)), (w, h));
                let descriptor = bytes
                    .windows(5)
                    .position(|v| v == [0, 0, 0x2c, 0, 0])
                    .unwrap()
                    + 2;
                assert_eq!((dims(descriptor + 1), dims(descriptor + 3)), (0, 0));
                assert_eq!((dims(descriptor + 5), dims(descriptor + 7)), (w, h));
            }
        }
        let _ = fs::remove_dir_all(dir);
    }

    /// The renderer's `EmulatorCommand` union is the source of truth; this test
    /// exists because a command that the engine handles but this list refuses is
    /// dropped before it arrives, and the button just looks dead.
    #[test]
    fn every_command_the_panel_sends_is_allowed_through() {
        for kind in [
            "set_path",
            "set_params",
            "stop_widget",
            "shutdown",
            "reload_widget",
            "green_flag",
            "stop",
            "set_audio_muted",
            "set_button",
            "throw_dart",
            "remove_dart_at",
            "clear_darts",
            "capture_screenshot",
            "start_gif_recording",
            "stop_gif_recording",
        ] {
            assert!(
                supports_command(kind),
                "{kind} is refused before the engine"
            );
        }
        assert!(!supports_command("not-a-command"));
    }

    #[test]
    fn a_transient_dart_is_due_once_its_moment_passes() {
        let now = Instant::now();
        let mut pending = vec![
            (now - Duration::from_millis(1), 3),
            (now + TRANSIENT_DART, 7),
        ];
        assert_eq!(take_due_darts(&mut pending, now), vec![3]);
        assert_eq!(pending.len(), 1, "the later dart stays queued");
        assert_eq!(
            take_due_darts(
                &mut pending,
                now + TRANSIENT_DART + Duration::from_millis(1)
            ),
            vec![7]
        );
        assert!(pending.is_empty());
    }

    #[test]
    fn flag_and_stop_reach_the_control_file_only_for_scratch() {
        let store =
            std::env::temp_dir().join(format!("dartsnut-run-control-{}", unique_pdi_name()));
        let mut control = crate::control_file::ControlFile::new(&store);
        for action in [
            crate::control_file::Action::GreenFlag,
            crate::control_file::Action::Stop,
        ] {
            assert!(run_control("game", Some(&mut control), action).is_ok());
        }
        assert!(
            !store.join(crate::control_file::CONTROL_FILE).exists(),
            "a Python game has no control file to write"
        );
        assert_eq!(
            run_control(
                "scratch",
                Some(&mut control),
                crate::control_file::Action::Stop
            ),
            Ok(())
        );
        let body = std::fs::read_to_string(store.join(crate::control_file::CONTROL_FILE)).unwrap();
        assert_eq!(body.trim(), "{\"seq\":1,\"action\":\"stop\"}");
        assert!(run_control("scratch", None, crate::control_file::Action::Stop).is_err());
        let _ = std::fs::remove_dir_all(store);
    }

    #[test]
    fn pdi_name_fits_darwin_limit() {
        assert!(unique_pdi_name().len() < POSIX_SHM_NAME_MAX);
    }

    #[test]
    fn pdo_abi_is_fifty_bytes() {
        assert_eq!(PDO_SIZE, 50);
    }

    #[test]
    fn classify_workspace_recognises_a_scratch_project_before_pyproject() {
        let root = std::env::temp_dir().join(format!(
            "dartsnut-emulator-scratch-{}",
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&root).unwrap();
        let file = fs::File::create(root.join("game.sb3")).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file("project.json", zip::write::SimpleFileOptions::default())
            .unwrap();
        writer
            .write_all(br#"{"targets":[{"isStage":true,"name":"Stage"}]}"#)
            .unwrap();
        writer.finish().unwrap();

        let classified = classify_workspace(&root).unwrap();
        assert_eq!(classified.kind, "scratch");
        assert_eq!(classified.app_id, "game");
        assert!(classified.config.is_object());
        assert_eq!(
            classified.payload.as_deref(),
            Some(root.join("game.sb3").as_path())
        );

        // A folder with no project file at all still reports the pyproject fault.
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        assert_eq!(
            classify_workspace(&empty).unwrap_err(),
            "pyproject.toml was not found"
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn scratch_green_flag_reloads_after_archive_replacement() {
        let root = std::env::temp_dir().join(format!("dartsnut-scratch-flag-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let archive = root.join("game.sb3");
        fs::write(&archive, b"first archive").unwrap();
        let loaded = ScratchArchiveStamp::read(&archive);
        assert!(!ScratchArchiveStamp::requires_reload(&archive, loaded.as_ref()));

        let edited = root.join("save.tmp");
        fs::write(&edited, b"edited archive").unwrap();
        fs::rename(&edited, &archive).unwrap();
        assert!(ScratchArchiveStamp::requires_reload(&archive, loaded.as_ref()));
        let reloaded = ScratchArchiveStamp::read(&archive);
        assert!(!ScratchArchiveStamp::requires_reload(&archive, reloaded.as_ref()));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn distribution_name_normalizes_extras() {
        assert_eq!(normalize_distribution("pydartsnut>=1.2"), "pydartsnut");
        assert_eq!(normalize_distribution("pydartsnut-ce"), "pydartsnutce");
    }

    #[test]
    fn display_pixels_convert_to_hardware_dart_coords() {
        assert_eq!(hardware_dart_coord(0), 1800);
        assert_eq!(hardware_dart_coord(1), 2099);
        assert_eq!(hardware_dart_coord(127), 1800 + 127 * 299);
        assert_eq!(hardware_dart_coord(1800), 1800);
        assert_eq!(hardware_dart_coord(-1), -1);
    }

    #[test]
    fn throw_dart_next_uses_first_empty_slot() {
        let mut darts = [(-1, -1); 12];
        darts[0] = (1800, 1800);
        darts[1] = (2099, 2099);
        assert_eq!(
            resolve_throw_dart_index(&json!({"index": "next"}), &darts).unwrap(),
            2
        );
        darts = [(1, 1); 12];
        assert_eq!(
            resolve_throw_dart_index(&json!({"index": "next"}), &darts).unwrap_err(),
            "all dart slots are occupied"
        );
    }

    #[test]
    fn python_launch_argv_is_unchanged() {
        let python_argv = |params: &str, data_store: Option<&Path>| {
            launch_args(
                "python",
                Path::new("/ws/game"),
                params,
                "pdi_0123456789abcdef0123",
                data_store,
            )
        };
        let prefix = [
            "run",
            "--no-sync",
            "--directory",
            "/ws/game",
            "main.py",
            "--params",
            r#"{"speed":1}"#,
            "--shm",
            "pdi_0123456789abcdef0123",
        ];
        let args = python_argv(r#"{"speed":1}"#, Some(Path::new("/ws/user/guest/game"))).unwrap();
        assert_eq!(args[..9], prefix);
        assert_eq!(args[9..], ["--data-store", "/ws/user/guest/game"]);
        // Without a data store the flag pair is simply absent; nothing else moves.
        assert_eq!(python_argv(r#"{"speed":1}"#, None).unwrap(), prefix);
    }

    #[tokio::test]
    async fn a_launch_that_cannot_start_stops_the_previous_child_first() {
        // Both failure classes are reported from behind the same stop, so a
        // refused launch never leaves the old widget painting under the new
        // workspace's identity. No process is spawned: the stop is a future.
        for args in [
            Err("no launch entry point for project kind scratch".to_owned()),
            Ok(vec!["run".to_owned(), "main.py".to_owned()]),
        ] {
            let stopped = std::cell::Cell::new(false);
            let result = EmulatorCore::stop_previous_child(args, async { stopped.set(true) }).await;
            assert!(stopped.get(), "stop must run before {result:?} is reported");
        }
    }

    #[test]
    fn only_a_python_workspace_prepares_a_workspace_venv() {
        assert!(needs_workspace_venv("python"));
        assert!(!needs_workspace_venv("scratch"));
    }

    #[test]
    fn only_a_scratch_workspace_is_driven_by_the_control_file() {
        assert!(drives_control_file("scratch"));
        assert!(!drives_control_file("python"));
    }

    #[test]
    fn a_kind_without_an_entry_point_is_refused_by_name() {
        assert_eq!(
            launch_args(
                "rust",
                Path::new("/ws/game"),
                "{}",
                "pdi_0123456789abcdef0123",
                None,
            )
            .unwrap_err(),
            "no launch entry point for project kind rust"
        );
    }

    #[test]
    fn scratch_game_preview_launch_keeps_the_desktop_control_protocol() {
        let python = PathBuf::from("/engine/python");
        let (program, args) = scratch_launch(
            Some(Path::new("/ws/tracer/game.sb3")),
            RunTarget::Game,
            "pdi_0123456789abcdef0123",
            Some(Path::new("/ws/user/guest/game")),
            python.clone(),
            Some("7"),
        )
        .unwrap();
        assert_eq!(program, python);
        assert_eq!(
            args,
            [
                "-m",
                "pydartsnut_scratch",
                "--sb3",
                "/ws/tracer/game.sb3",
                "--shm",
                "pdi_0123456789abcdef0123",
                "--data-store",
                "/ws/user/guest/game",
                "--seed",
                "7",
            ]
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    #[ignore = "needs DARTSNUT_TEST_SCRATCH_PYTHON pointing to an installed candidate wheel"]
    async fn scratch_run_target_changes_place_real_preview_frames() {
        let python = PathBuf::from(std::env::var_os("DARTSNUT_TEST_SCRATCH_PYTHON").unwrap());
        let root = std::env::temp_dir().join(format!("dartsnut-native-targets-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let payload = root.join("panels.sb3");
        let archive = {
            let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            let options = zip::write::SimpleFileOptions::default();
            writer.start_file("project.json", options).unwrap();
            writer.write_all(br#"{"targets":[{"name":"Stage","isStage":true,"costumes":[{"name":"Panels","md5ext":"panels.svg","rotationCenterX":64,"rotationCenterY":80}]}]}"#).unwrap();
            writer.start_file("panels.svg", options).unwrap();
            writer.write_all(br##"<svg xmlns="http://www.w3.org/2000/svg" width="128" height="160"><rect width="128" height="160" fill="#ff0000"/><rect x="32" y="64" width="1" height="1" fill="#00ff00"/><rect x="1" y="129" width="1" height="1" fill="#0000ff"/></svg>"##).unwrap();
            writer.finish().unwrap().into_inner()
        };
        fs::write(&payload, &archive).unwrap();

        // The SDK's fixed input segment name must not touch a live emulator.
        let input = SharedMemory::create(unique_pdi_name(), PDO_SIZE).unwrap();
        input.write_bytes(1, &[255; 48]).unwrap();
        fs::write(root.join("sitecustomize.py"), r#"import os
from multiprocessing import shared_memory
class SharedMemory(shared_memory.SharedMemory):
    def __init__(self, name=None, *args, **kwargs):
        super().__init__(os.environ["TEST_INPUT_SHM"] if name == "pdoshm" else name, *args, **kwargs)
shared_memory.SharedMemory = SharedMemory
"#).unwrap();

        for (i, (target, width, height)) in [
            (RunTarget::Game, 128, 160),
            (RunTarget::Widget128x128, 128, 128),
            (RunTarget::Widget128x64, 128, 64),
            (RunTarget::Widget64x32, 64, 32),
            (RunTarget::Game, 128, 160),
        ].into_iter().enumerate() {
            if i != 0 {
                crate::scratch::write_run_target(&root, target).unwrap();
            }
            let classification = classify_workspace(&root).unwrap();
            let selected = classification.scratch_run_target.unwrap();
            assert_eq!(selected.dimensions(), (width, height));
            let display = SharedMemory::create(unique_pdi_name(), PDI_SIZE).unwrap();
            display.write_byte(0, 1).unwrap();
            let (program, args) = scratch_launch(classification.payload.as_deref(), selected,
                &display.name, Some(&root), python.clone(), None).unwrap();
            crate::control_file::ControlFile::new(&root).green_flag().unwrap();
            let mut process = Command::new(program).args(args).current_dir(&root)
                .env("PYTHONPATH", &root).env("TEST_INPUT_SHM", &input.name)
                .env("DARTSNUT_CONTROLLER_MODE", "off").env("SDL_AUDIODRIVER", "dummy")
                .kill_on_drop(true).spawn().unwrap();
            timeout(Duration::from_secs(3), async {
                while display.byte(0) != Some(0) {
                    assert!(process.try_wait().unwrap().is_none(), "Scratch quit before publishing");
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
            }).await.expect("Scratch never published a frame");
            display.write_byte(0, 2).unwrap();
            let rgb = display.read(1, width * height * 3).unwrap();
            let rendered = build_capture_canvas(rgb, width, height, &root);
            let at = |x, y| pixel(&rendered, 588, x, y);
            assert_eq!(at(40, 40), match target {
                RunTarget::Widget64x32 => BLACK,
                _ => RED,
            });
            assert_eq!(at(40, 548), if height >= 128 { RED } else { BLACK });
            assert_eq!(at(130, 609), match target {
                RunTarget::Game => BLUE,
                RunTarget::Widget64x32 => RED,
                _ => BLACK,
            });
            if target == RunTarget::Widget64x32 {
                assert_eq!(pixel(rgb, width, 0, 0), GREEN);
            }
            process.kill().await.unwrap();
            assert_eq!(fs::read(&payload).unwrap(), archive);
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_developer_engine_override_takes_precedence_over_packaged_resources() {
        let root = std::env::temp_dir().join(format!("dartsnut-engine-dev-{}", uuid::Uuid::new_v4()));
        let python = crate::runtime::scratch_engine_python(&root);
        let managed = crate::runtime::ManagedRuntimePaths {
            python: root.join("managed-python"),
            uv: root.join("uv"),
            environment_dir: root.join("managed-env"),
        };
        let resources = root.join("missing-resources");
        let error = resolve_scratch_python(&managed, &resources, &root, Some(&root))
            .await
            .unwrap_err();
        assert!(error.contains(SCRATCH_ENGINE_DEV) && error.contains("no interpreter"), "{error}");

        fs::create_dir_all(python.parent().unwrap()).unwrap();
        fs::write(&python, []).unwrap();
        let resolved = resolve_scratch_python(&managed, &resources, &root, Some(&root))
            .await
            .unwrap();
        assert_eq!(resolved, python);
        fs::remove_dir_all(root).unwrap();
    }
}
