// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(feature = "native-e2e")]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--opus-assistant-fixture"))
    {
        markdown_edit_lib::native_e2e::assistant_fixture();
        return;
    }
    markdown_edit_lib::run();
}
