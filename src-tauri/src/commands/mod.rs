//! The commands only the desktop app can run. Everything else lives in
//! `cortex_app` and reaches the webview through `crate::host`.

pub mod clipboard;
#[cfg(target_os = "linux")]
mod reminders;
pub mod serve;
pub mod updates;

#[tauri::command]
pub async fn background_reminders(
    ctx: tauri::State<'_, std::sync::Arc<cortex_app::ctx::AppCtx>>,
    vault: String,
    update: Option<serde_json::Value>,
) -> Result<Option<serde_json::Value>, String> {
    #[cfg(target_os = "linux")]
    {
        let ctx = ctx.inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            reminders::configure(&ctx, vault, update).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
        .map(Some)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (ctx, vault, update);
        Ok(None)
    }
}

#[cfg(target_os = "linux")]
pub use reminders::run;

/// Only a native Save dialog may supply the destination of personal exports.
#[tauri::command]
pub async fn save_personal_json(
    app: tauri::AppHandle,
    kind: String,
    text: String,
) -> Result<bool, String> {
    use std::io::Write;
    use tauri_plugin_dialog::DialogExt;
    let name = match kind.as_str() {
        "decisions" => "decisions.json",
        "pilot" => "cortex-30-day-check.json",
        _ => return Err("Unknown export.".into()),
    };
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name(name)
            .add_filter("JSON", &["json"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = file.into_path().map_err(|e| e.to_string())?;
        if path.extension().and_then(|v| v.to_str()) != Some("json") {
            return Err("Choose a .json file.".to_string());
        }
        let mut out = tempfile::NamedTempFile::new_in(path.parent().ok_or("Missing destination")?)
            .map_err(|e| e.to_string())?;
        out.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        out.as_file().sync_all().map_err(|e| e.to_string())?;
        out.persist(path).map_err(|e| e.error.to_string())?;
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}
