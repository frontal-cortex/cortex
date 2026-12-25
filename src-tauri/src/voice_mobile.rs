//! Voice on phones and tablets: not yet. The speech engine and the native
//! microphone are desktop-only, so these answer the same commands by saying
//! so, and the interface hides voice when `voice_status` reports no engine.

use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, State};

type Res<T> = Result<T, String>;
const UNAVAILABLE: &str = "Voice is not available in this build of Cortex.";

#[derive(Default)]
pub struct Voice;

#[tauri::command]
pub async fn voice_listen_start(hands_free: Option<bool>) -> Res<()> {
    let _ = hands_free;
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub async fn voice_listen_stop() -> Res<Value> {
    Err(UNAVAILABLE.into())
}

#[tauri::command]
pub fn voice_listen_cancel() {}

#[tauri::command]
pub fn voice_speech_status() -> Value {
    json!({"engine": null, "hint": "", "trigger": null, "tiling": false})
}

#[tauri::command]
pub async fn voice_speak(voice: State<'_, Arc<Voice>>, text: String) -> Res<bool> {
    let _ = (voice, text);
    Ok(false)
}

#[tauri::command]
pub fn voice_speak_stop() {}

pub fn listen_for_triggers(_app: AppHandle) {}
