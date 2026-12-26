pub mod api_keys;
pub mod asset_scope;
mod assistant;
pub mod document_commands;
pub mod document_io;
// Neither WKWebView (macOS) nor WebView2 (Windows) exposes
// `queryLocalFonts`, so the settings dialog's font picker needs the native
// enumeration on both platforms.
#[cfg(any(target_os = "macos", windows))]
pub mod fonts;
#[cfg(target_os = "linux")]
pub mod linux_env;
#[cfg(target_os = "macos")]
mod local_update;
// Native menu bar is macOS-only: Linux runs with no native chrome at all
// (no CSD header bar, no menu bar), so no menu is built or installed there.
#[cfg(target_os = "macos")]
pub mod menu;
// Native E2E automation is compiled only into the dedicated test build; the
// commands it registers read their scenario and output paths from the
// orchestrator's environment, never from the webview (see native_e2e.rs).
#[cfg(feature = "native-e2e")]
pub mod native_e2e;
pub mod open_events;
pub mod perf_mark;
mod presentation;
pub mod recovery;
pub mod translate;
pub mod watch;
// Native window background sync: macOS paints NSWindow/WKWebView, Windows
// the plain window background (see window_background.rs).
#[cfg(any(target_os = "macos", windows))]
pub mod window_background;
pub mod workspace;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Normalize the Linux session environment before any GTK/WebKit
    // initialization: GTK reads GDK_BACKEND at gtk_init and WKWebView reads
    // WEBKIT_DISABLE_DMABUF_RENDERER when it creates its backend, both inside
    // the Tauri builder below, so this must run first.
    #[cfg(target_os = "linux")]
    linux_env::apply();

    use std::sync::{Arc, Mutex};
    use tauri::{Emitter, Listener, Manager};
    let open_queue = Arc::new(Mutex::new(open_events::OpenPathQueue::default()));
    let setup_queue = Arc::clone(&open_queue);
    let run_queue = Arc::clone(&open_queue);
    // Windows has no RunEvent::Opened: a second launch's argv reaches the
    // already-running instance through this plugin instead. Its paths are
    // normalized into the same OpenPathQueue / `open-paths` channel as
    // macOS `RunEvent::Opened` below, and the main window is raised so the
    // launch is not silently swallowed. Registered first so no second
    // instance slips past it.
    #[cfg(windows)]
    let builder = tauri::Builder::default().plugin(tauri_plugin_single_instance::init({
        let single_instance_queue = Arc::clone(&open_queue);
        move |app, argv, _cwd| {
            let paths = open_events::normalize_open_paths(argv.into_iter().skip(1));
            if let Some(payload) = single_instance_queue
                .lock()
                .expect("open path queue poisoned")
                .enqueue(paths)
            {
                let _ = app.emit("open-paths", payload);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }
    }));
    #[cfg(not(windows))]
    let builder = tauri::Builder::default();
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(document_commands::SharedAssetScopes::default())
        .manage(document_commands::SharedWorkspaceAnchor::default())
        .manage(workspace::WorkspaceSearch::default())
        .manage(assistant::Runs::default())
        .invoke_handler(presentation::guard(tauri::generate_handler![
            presentation::show_audience,
            presentation::audience_ready,
            document_commands::open_document,
            document_commands::save_document,
            document_commands::save_clipboard_image,
            document_commands::acquire_document_scope,
            document_commands::acquire_workspace_scope,
            document_commands::release_asset_scope,
            document_commands::open_workspace,
            document_commands::close_workspace,
            document_commands::list_directory,
            document_commands::list_reference_files,
            document_commands::read_reference,
            document_commands::search_workspace,
            document_commands::cancel_workspace_search,
            document_commands::create_directory,
            document_commands::create_markdown_file,
            document_commands::rename_entry,
            document_commands::rename_document,
            document_commands::trash_entry,
            document_commands::watch_document,
            document_commands::watch_workspace,
            document_commands::unwatch,
            document_commands::write_recovery_draft,
            document_commands::list_recovery_drafts,
            document_commands::read_recovery_draft,
            document_commands::discard_recovery_draft,
            assistant::assistant_models,
            assistant::assistant_skills,
            assistant::run_assistant,
            assistant::cancel_assistant,
            assistant::release_assistant,
            assistant::archive::load_assistant_history,
            assistant::archive::save_assistant_history,
            translate::translate_segments,
            translate::cancel_translation,
            translate::list_translation_models,
            api_keys::store_translation_key,
            api_keys::delete_translation_key,
            api_keys::has_translation_key,
            api_keys::translation_key_protection,
            perf_mark::perf_mark_editor_editable,
            #[cfg(target_os = "macos")]
            local_update::try_install_local_update,
            // Native E2E commands exist only in the dedicated test build; the
            // feature is never enabled for normal dev or release builds.
            #[cfg(feature = "native-e2e")]
            native_e2e::native_e2e_context,
            #[cfg(feature = "native-e2e")]
            native_e2e::native_e2e_marker,
            #[cfg(feature = "native-e2e")]
            native_e2e::native_e2e_report,
            #[cfg(feature = "native-e2e")]
            native_e2e::native_e2e_audience,
            #[cfg(any(target_os = "macos", windows))]
            fonts::list_installed_fonts,
            #[cfg(any(target_os = "macos", windows))]
            window_background::set_window_background
        ]))
        .setup(move |app| {
            // A feature-enabled binary built outside `tauri build --config`
            // carries the production identifier (cargo test/clippy link the
            // bin target with the base config). Refuse to start the test
            // webview in that case: the orchestrator would otherwise wait
            // for a marker that can never be written.
            #[cfg(feature = "native-e2e")]
            native_e2e::validate_startup(app.handle())?;
            // Seed the native chrome with the dark default canvas before the
            // webview renders: the window/webview underlying backgrounds
            // default to white and flash along the resized edge.
            // useTheme keeps it in sync with the resolved theme via
            // set_window_background.
            #[cfg(any(target_os = "macos", windows))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window_background::apply_background(
                    &window,
                    window_background::parse_hex_color(window_background::DEFAULT_CANVAS)
                        .expect("default canvas is a valid hex color"),
                );
            }
            // Linux and Windows run without native chrome: the window is
            // undecorated — on Linux tiling-WM users drive it with their WM
            // (the CSD header bar's title and window buttons are useless) and
            // no menu bar is built for it; on Windows the frontend draws its
            // own caption buttons (minimize/maximize/close). The setup hook
            // runs before the event loop maps the window, so dropping
            // decorations here applies ahead of the first frame with no
            // header-bar flash.
            #[cfg(any(target_os = "linux", target_os = "windows"))]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
            }
            #[cfg(target_os = "macos")]
            {
                app.set_menu(menu::build_menu(app.handle())?)?;
                app.on_menu_event(move |app_handle, event| {
                    let id: &str = event.id().as_ref();
                    // Predefined items (about, undo, copy, …) also arrive here
                    // but are handled natively; only the custom `menu.*` ids
                    // are forwarded so the frontend never has to filter them
                    // out.
                    if id.starts_with("menu.") {
                        let _ = app_handle.emit("menu-action", id);
                    }
                });
            }
            // args() panics on non-UTF-8 arguments (Windows argv is UTF-16
            // and can contain lone surrogates), so go through args_os() and
            // lossy-convert; garbled arguments simply fail normalization.
            let initial = open_events::normalize_open_paths(
                std::env::args_os()
                    .skip(1)
                    .map(|arg| arg.to_string_lossy().into_owned()),
            );
            setup_queue
                .lock()
                .expect("open path queue poisoned")
                .enqueue(initial);
            let ready_queue = Arc::clone(&setup_queue);
            let handle = app.handle().clone();
            app.listen("frontend-ready", move |_| {
                if let Some(payload) = ready_queue
                    .lock()
                    .expect("open path queue poisoned")
                    .ready()
                {
                    let _ = handle.emit("open-paths", payload);
                }
            });
            let disk_handle = app.handle().clone();
            app.manage(document_commands::SharedWatchService::new(
                watch::WatchService::new(watch::DEFAULT_DEBOUNCE_WINDOW, move |event| {
                    let _ = disk_handle.emit("document-disk-event", &event);
                }),
            ));
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");
    app.run(move |handle, event| {
        // An updater relaunch can bypass the main window close handler.
        if matches!(event, tauri::RunEvent::Exit) {
            handle.state::<assistant::Runs>().stop_all();
        }
        if let tauri::RunEvent::WindowEvent {
            ref label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } = event
        {
            if label == presentation::AUDIENCE {
                let _ = handle.emit_to("main", "audience-closed", ());
            } else if label == "main" {
                handle.state::<assistant::Runs>().stop_all();
                if let Some(other) = handle.get_webview_window(presentation::AUDIENCE) {
                    let _ = other.destroy();
                }
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { ref urls } = event {
            let paths = open_events::normalize_open_paths(urls.iter().map(tauri::Url::as_str));
            if let Some(payload) = run_queue
                .lock()
                .expect("open path queue poisoned")
                .enqueue(paths)
            {
                let _ = handle.emit("open-paths", payload);
            }
        }
        if let tauri::RunEvent::WindowEvent {
            ref label,
            event: tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }),
            ..
        } = event
        {
            if label != "main" {
                return;
            }
            // Tauri 2 with the default `dragDropEnabled: true` delivers drops
            // only through this native event (the webview never sees HTML5
            // drops, and DOM File objects would carry no real paths anyway).
            // Image files are emitted for in-place insertion into the active
            // editor; everything else keeps the open-as-document behavior.
            let (images, documents) = open_events::partition_dropped_paths(paths);
            if !images.is_empty() {
                let _ = handle.emit(
                    "image-files-dropped",
                    open_events::ImageDropPayload {
                        paths: images,
                        x: position.x,
                        y: position.y,
                    },
                );
            }
            if let Some(payload) = run_queue
                .lock()
                .expect("open path queue poisoned")
                .enqueue(documents)
            {
                let _ = handle.emit("open-paths", payload);
            }
        }
    });
}
