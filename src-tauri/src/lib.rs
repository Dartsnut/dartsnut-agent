use std::time::Duration;
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_window_state::StateFlags;
use tokio::sync::oneshot;

pub mod agent;
pub mod api_format;
pub mod commands;
pub mod control_file;
pub mod deploy;
pub mod desktop_commands;
pub mod emulator;
pub mod file_patch;
pub mod oauth;
pub mod pending_inputs;
pub mod projects;
pub mod provider;
pub mod proxy;
pub mod rig_runtime;
pub mod runtime;
pub mod scratch;
mod scratch_exchange;
pub mod scratch_project;
pub mod updates;
pub mod workspace;

/// Ensure Reqwest's `rustls-no-provider` build has a process-wide TLS
/// provider before constructing any HTTP client. Safe to call repeatedly.
pub fn ensure_rustls_crypto_provider() {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
}

#[cfg(target_os = "macos")]
const QUIT_MENU_ID: &str = "quit-with-scratch-flush";

#[derive(Default)]
pub(crate) struct QuitState {
    // Native cannot prove the renderer has discarded a previously read manifest.
    scratch_opened: bool,
    phase: QuitPhase,
}

#[derive(Default)]
enum QuitPhase {
    #[default]
    Idle,
    Flushing(Option<oneshot::Sender<bool>>),
    Finishing,
    Exiting(i32),
}

impl QuitState {
    fn begin(&mut self) -> Option<oneshot::Receiver<bool>> {
        if !matches!(self.phase, QuitPhase::Idle) {
            return None;
        }
        let (sender, receiver) = oneshot::channel();
        self.phase = QuitPhase::Flushing(Some(sender));
        Some(receiver)
    }

    pub(crate) fn expose_scratch_project(&mut self) -> bool {
        if !matches!(self.phase, QuitPhase::Idle) {
            return false;
        }
        self.scratch_opened = true;
        true
    }

    pub(crate) fn acknowledge(&mut self, saved: bool) {
        if let QuitPhase::Flushing(reply) = &mut self.phase {
            if let Some(reply) = reply.take() {
                let _ = reply.send(saved);
            }
        }
    }

    fn resolve(&mut self, saved: bool) -> bool {
        self.phase = if saved { QuitPhase::Finishing } else { QuitPhase::Idle };
        saved
    }

    fn after_timeout(&mut self, reply: &mut oneshot::Receiver<bool>) -> Option<bool> {
        use oneshot::error::TryRecvError;
        // The ack takes this same lock, so a refusal racing the timeout wins.
        match reply.try_recv() {
            Ok(saved) => Some(self.resolve(saved)),
            Err(TryRecvError::Empty) if self.scratch_opened => None,
            Err(TryRecvError::Empty) => Some(self.resolve(true)),
            Err(TryRecvError::Closed) => Some(self.resolve(false)),
        }
    }

    fn allows_exit(&self, code: Option<i32>) -> bool {
        matches!(self.phase, QuitPhase::Exiting(expected) if code == Some(expected))
    }
}

fn begin_quit(app: &tauri::AppHandle) -> Option<oneshot::Receiver<bool>> {
    let state = app.state::<commands::AppState>();
    let mut quit = state.quit.lock().unwrap();
    quit.begin()
}

async fn wait_for_quit_flush(app: &tauri::AppHandle, mut reply: oneshot::Receiver<bool>) -> bool {
    let state = app.state::<commands::AppState>();
    let emitted = app
        .emit("app:flush-before-quit", ())
        .map_err(|error| {
            tracing::warn!(%error, "Could not request a Scratch flush before quitting");
        })
        .is_ok();
    if emitted {
        if let Ok(saved) = tokio::time::timeout(Duration::from_secs(3), &mut reply).await {
            return state.quit.lock().unwrap().resolve(saved.unwrap_or(false));
        }
    }
    {
        let mut quit = state.quit.lock().unwrap();
        if let Some(saved) = quit.after_timeout(&mut reply) {
            return saved;
        }
        if !emitted {
            return quit.resolve(false);
        }
    }
    // A renderer that received a manifest could still be writing its archive.
    let saved = reply.await.unwrap_or(false);
    let mut quit = state.quit.lock().unwrap();
    quit.resolve(saved)
}

fn cancel_quit(app: &tauri::AppHandle) {
    let state = app.state::<commands::AppState>();
    state.quit.lock().unwrap().resolve(false);
}

async fn finish_quit(app: &tauri::AppHandle, code: i32) {
    shutdown_resources(app).await;
    app.state::<commands::AppState>().quit.lock().unwrap().phase = QuitPhase::Exiting(code);
    if code == tauri::RESTART_EXIT_CODE {
        app.request_restart();
    } else {
        app.exit(code);
    }
}

fn request_quit(app: &tauri::AppHandle, code: i32) {
    let Some(reply) = begin_quit(app) else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if wait_for_quit_flush(&app, reply).await {
            finish_quit(&app, code).await;
        }
    });
}

async fn shutdown_resources(app: &tauri::AppHandle) {
    let state = app.state::<commands::AppState>();
    if let Ok(mut slot) = state.sideload.lock() {
        if let Some(client) = slot.take() {
            client.close();
        }
    }
    let connection = state.deploy.lock().ok().and_then(|mut slot| slot.take());
    if let Some(connection) = connection {
        connection.clear_disconnect_callback();
        // A dropped/unreachable device must not keep the app alive forever
        // while the quit path waits for graceful SSH disconnect.
        match tokio::time::timeout(Duration::from_secs(3), connection.close()).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => eprintln!("[shutdown] SSH disconnect failed: {error}"),
            Err(_) => eprintln!("[shutdown] SSH disconnect timed out; continuing cleanup"),
        }
    }
    state.emulator.stop().await;
}

/// Default `RUST_LOG` when the environment does not set one.
///
/// Keep normal application lifecycle logs at INFO without emitting Rig's
/// request/response JSON payloads, which are logged at TRACE.
/// Override with `RUST_LOG` when detailed diagnostics are needed.
const DEFAULT_RUST_LOG: &str = "info,rig_agent=warn";

fn init_tracing() {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(DEFAULT_RUST_LOG)),
        )
        .init();
}

pub fn run() {
    init_tracing();

    // Load repository-root configuration before any command reads
    // community/Supabase settings.
    #[cfg(debug_assertions)]
    {
        let repo_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let _ = dotenvy::from_path(repo_root.join(".env"));
    }

    // reqwest is built with `rustls-no-provider`; install the ring provider
    // before any command, plugin, or background task can create a client.
    // Installing twice is harmless, so feature-specific construction paths
    // may keep their defensive initialization as well.
    ensure_rustls_crypto_provider();

    let mut updater = tauri_plugin_updater::Builder::new();
    if let Ok(pubkey) = std::env::var("TAURI_SIGNING_PUBLIC_KEY") {
        if !pubkey.trim().is_empty() {
            updater = updater.pubkey(pubkey);
        }
    }
    tauri::Builder::default()
        .plugin(updater.build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    StateFlags::SIZE
                        | StateFlags::POSITION
                        | StateFlags::MAXIMIZED
                        | StateFlags::VISIBLE
                        | StateFlags::FULLSCREEN,
                )
                .build(),
        )
        .plugin(tauri_plugin_process::init())
        .manage(commands::AppState::default())
        .on_menu_event(|app, event| {
            #[cfg(target_os = "macos")]
            if event.id().as_ref() == QUIT_MENU_ID {
                request_quit(app, 0);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        })
        .on_window_event(|window, event| {
            let WindowEvent::CloseRequested { api, .. } = event else {
                return;
            };
            api.prevent_close();
            request_quit(window.app_handle(), 0);
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
            commands::renderer_ready,
            commands::list_projects,
            commands::create_project,
            commands::remove_project,
            commands::create_chat,
            commands::archive_chat,
            commands::select_project,
            commands::select_chat,
            commands::get_provider_settings,
            commands::save_provider_settings,
            commands::get_python_runtime_status,
            commands::get_python_runtime_progress,
            commands::retry_python_runtime_setup,
            commands::deploy_get_eligibility,
            commands::get_widget_config,
            commands::community_get_session,
            commands::get_app_update_status,
            commands::get_app_update_auto_download,
            commands::set_app_update_auto_download,
            desktop_commands::report_renderer_error,
            desktop_commands::open_startup_logs,
            desktop_commands::open_workspace_folder,
            commands::scratch_flush_ack,
            commands::read_scratch_json_for_editor,
            scratch_project::save_scratch_json,
            scratch_project::set_scratch_run_target,
            scratch_project::prepare_scratch_asset,
            scratch_project::read_scratch_artwork,
            scratch_exchange::prepare_scratch_sprite,
            scratch_exchange::export_scratch_artwork,
            desktop_commands::copy_startup_diagnostics,
            desktop_commands::reset_renderer_state,
            desktop_commands::restart_app,
            desktop_commands::generate_chat_title,
            desktop_commands::get_window_chrome_insets,
            desktop_commands::install_app_update_now,
            desktop_commands::download_app_update,
            desktop_commands::check_app_update,
            desktop_commands::set_shell_ui_theme,
            desktop_commands::pick_workspace,
            desktop_commands::pick_images,
            desktop_commands::machine_mcp_submit_question_answer,
            desktop_commands::agent_question_submit_answer,
            desktop_commands::emulator_command,
            desktop_commands::emulator_pick_path,
            desktop_commands::emulator_get_last_path,
            desktop_commands::emulator_get_background,
            desktop_commands::emulator_open_capture_folder,
            desktop_commands::deploy_connect,
            desktop_commands::deploy_get_state,
            desktop_commands::deploy_disconnect,
            desktop_commands::deploy_run,
            desktop_commands::deploy_reload,
            desktop_commands::deploy_apply_widget_params,
            desktop_commands::deploy_stop,
            desktop_commands::deploy_open_local_network_settings,
            desktop_commands::community_login,
            desktop_commands::community_set_password,
            desktop_commands::community_cancel_google_login,
            desktop_commands::community_logout,
            desktop_commands::community_get_llm_quota,
            desktop_commands::community_list_deploy_devices,
            desktop_commands::community_list_my_games,
            desktop_commands::community_get_publish_options,
            desktop_commands::community_list_app_versions,
            desktop_commands::community_create_app,
            desktop_commands::community_upload_native_image,
            desktop_commands::community_submit_app_version,
            desktop_commands::community_update_workspace_version,
            desktop_commands::community_withdraw_app_version,
            agent::send_prompt,
            agent::cancel_agent,
            agent::get_workspace_session_summary,
            agent::reset_workspace_session
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{MenuItem, MenuItemKind};

                // AppKit's predefined Quit calls terminate: without an ExitRequested event.
                let menu = handle.menu().ok_or("macOS application menu missing")?;
                let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() else {
                    return Err("macOS app submenu missing".into());
                };
                let index = app_menu.items()?.len().checked_sub(1).ok_or("macOS app submenu empty")?;
                let Some(MenuItemKind::Predefined(quit)) = app_menu.remove_at(index)? else {
                    return Err("macOS Quit menu item missing".into());
                };
                app_menu.append(&MenuItem::with_id(
                    &handle,
                    QUIT_MENU_ID,
                    quit.text()?,
                    true,
                    Some("Cmd+Q"),
                )?)?;
            }
            commands::start_workspace_monitor(handle.clone());
            let runtime = handle.state::<commands::AppState>().runtime.clone();
            runtime.start(handle);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Dartsnut Agent")
        .run(|app, event| {
            let RunEvent::ExitRequested { api, code, .. } = event else {
                return;
            };
            if app
                .state::<commands::AppState>()
                .quit
                .lock()
                .unwrap()
                .allows_exit(code)
            {
                return;
            }
            api.prevent_exit();
            request_quit(app, code.unwrap_or(0));
        });
}

#[cfg(test)]
mod tests {
    use super::{QuitPhase, QuitState, DEFAULT_RUST_LOG};
    use std::io::{self, Write};
    use std::sync::{Arc, Mutex};
    use tracing_subscriber::fmt::MakeWriter;
    use tracing_subscriber::EnvFilter;

    #[test]
    fn refused_flush_blocks_duplicate_requests_and_can_be_retried() {
        let mut quit = QuitState::default();
        let mut reply = quit.begin().unwrap();
        assert!(quit.begin().is_none());
        assert!(!quit.allows_exit(Some(0)));
        quit.acknowledge(false);
        assert_eq!(quit.after_timeout(&mut reply), Some(false));

        let mut retry = quit.begin().unwrap();
        quit.acknowledge(true);
        assert_eq!(quit.after_timeout(&mut retry), Some(true));
        assert!(quit.begin().is_none());
        assert!(!quit.allows_exit(Some(0)));
        quit.phase = QuitPhase::Exiting(tauri::RESTART_EXIT_CODE);
        assert!(!quit.allows_exit(Some(0)));
        assert!(quit.allows_exit(Some(tauri::RESTART_EXIT_CODE)));
    }

    #[test]
    fn only_a_renderer_without_a_loaded_editor_may_time_out() {
        let mut startup = QuitState::default();
        let mut reply = startup.begin().unwrap();
        assert!(!startup.expose_scratch_project());
        assert_eq!(startup.after_timeout(&mut reply), Some(true));

        let mut editing = QuitState::default();
        assert!(editing.expose_scratch_project());
        let mut reply = editing.begin().unwrap();
        assert_eq!(editing.after_timeout(&mut reply), None);
        assert!(editing.begin().is_none());
        editing.acknowledge(true);
        assert_eq!(editing.after_timeout(&mut reply), Some(true));
    }

    #[derive(Clone)]
    struct Capture(Arc<Mutex<Vec<u8>>>);

    impl Write for Capture {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().expect("capture lock").extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl<'a> MakeWriter<'a> for Capture {
        type Writer = Self;
        fn make_writer(&'a self) -> Self::Writer {
            self.clone()
        }
    }

    #[test]
    fn default_log_filter_keeps_info_without_rig_payloads() {
        let buf = Arc::new(Mutex::new(Vec::new()));
        let subscriber = tracing_subscriber::fmt()
            .with_writer(Capture(buf.clone()))
            .with_env_filter(EnvFilter::new(DEFAULT_RUST_LOG))
            .with_ansi(false)
            .finish();

        tracing::subscriber::with_default(subscriber, || {
            tracing::trace!(
                target: "rig::streaming",
                "Gemini streaming completion request: {{\"model\":\"gemini\"}}"
            );
            tracing::trace!(
                target: "rig::completions",
                "Gemini completion response: {{\"candidates\":[]}}"
            );
            tracing::info!(target: "rig_agent::agent::prompt_request::streaming", "agent lifecycle");
            tracing::info!(target: "dartsnut_agent_lib", "application lifecycle");
            tracing::debug!(target: "reqwest", "should stay filtered");
        });

        let output = String::from_utf8(buf.lock().expect("capture lock").clone()).unwrap();
        assert!(
            !output.contains("Gemini streaming completion request"),
            "streamed request body must stay filtered: {output}"
        );
        assert!(
            !output.contains("Gemini completion response"),
            "completion response body must stay filtered: {output}"
        );
        assert!(
            !output.contains("should stay filtered"),
            "debug events must stay filtered: {output}"
        );
        assert!(
            !output.contains("agent lifecycle"),
            "rig agent info must stay filtered: {output}"
        );
        assert!(
            output.contains("application lifecycle"),
            "missing application info: {output}"
        );
    }
}
