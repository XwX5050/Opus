//! A single, fixed local audience webview. The main window owns its lifetime.
//! No arbitrary window labels, URLs, files or monitor coordinates cross IPC.

use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const AUDIENCE: &str = "audience";

type Request = tauri::ipc::Invoke<tauri::Wry>;

pub fn guard(handler: impl Fn(Request) -> bool) -> impl Fn(Request) -> bool {
    move |invoke| {
        allowed(
            invoke.message.webview_ref().label(),
            invoke.message.command(),
        ) && handler(invoke)
    }
}

pub fn allowed(label: &str, command: &str) -> bool {
    #[cfg(feature = "native-e2e")]
    if label == AUDIENCE && command == "native_e2e_audience" {
        return true;
    }
    label == "main" || (label == AUDIENCE && command == "audience_ready")
}

#[tauri::command]
pub fn audience_ready(window: WebviewWindow) -> Result<(), String> {
    if window.label() != AUDIENCE {
        return Err("Invalid audience window".into());
    }
    window
        .emit_to("main", "audience-ready", ())
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn show_audience(window: WebviewWindow, visible: bool) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the main window owns the audience".into());
    }
    update_window(&window, visible).map_err(|error| error.to_string())
}

fn update_window(main: &WebviewWindow, visible: bool) -> tauri::Result<()> {
    if let Some(other) = main.get_webview_window(AUDIENCE) {
        if visible {
            other.show()?;
            main.emit_to("main", "audience-ready", ())?;
        } else {
            other.destroy()?;
        }
        return Ok(());
    }
    if !visible {
        return Ok(());
    }

    // A second monitor may have a different DPI or negative coordinates.
    // Move the hidden window in physical pixels before entering fullscreen.
    let external = main.current_monitor()?.and_then(|active| {
        main.available_monitors()
            .ok()?
            .into_iter()
            .find(|monitor| monitor.position() != active.position())
    });
    let other = WebviewWindowBuilder::new(
        main.app_handle(),
        AUDIENCE,
        WebviewUrl::App("index.html".into()),
    )
    .title("Opus · 观众窗口")
    .inner_size(960.0, 600.0)
    .visible(false)
    .focused(false)
    .disable_drag_drop_handler()
    .build()?;
    let show = || -> tauri::Result<()> {
        if let Some(monitor) = external {
            other.set_position(*monitor.position())?;
            other.set_size(*monitor.size())?;
            other.set_fullscreen(true)?;
        } else {
            other.center()?;
        }
        other.show()?;
        Ok(())
    };
    if let Err(error) = show() {
        let _ = other.destroy();
        return Err(error);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn audience_only_has_a_ready_signal() {
        assert!(allowed(AUDIENCE, "audience_ready"));
        for command in [
            "open_document",
            "save_document",
            "store_translation_key",
            "assistant_models",
            "assistant_skills",
            "run_assistant",
            "cancel_assistant",
            "load_assistant_history",
            "save_assistant_history",
            "release_assistant",
            "show_audience",
        ] {
            assert!(!allowed(AUDIENCE, command));
            assert!(allowed("main", command));
        }
        assert!(!allowed("unknown", "open_document"));
    }
}
