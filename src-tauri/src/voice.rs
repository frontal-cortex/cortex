//! Voice on the desktop: the microphone, the system's speaking voice, and a
//! way to start listening from outside the window.
//!
//! Recording is native rather than the webview's `getUserMedia`, which
//! WebKitGTK only grants inconsistently. Samples stay in memory, go to the
//! local engine in `cortex_app::voice`, and are dropped; nothing is written to
//! disk. The microphone is open only between `voice_listen_start` and the
//! matching stop or cancel, and never longer than the engine's limit.

use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cortex_app::ctx::AppCtx;
use cortex_app::voice::{MAX_SECONDS, SAMPLE_RATE};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, State};

type Res<T> = Result<T, String>;
/// The longest a recording that stops by itself may run.
const HANDS_FREE_SECONDS: f32 = 60.0;

struct Recording {
    /// Dropping the sender ends the capture thread, which closes the device.
    stop: Sender<()>,
    samples: Arc<Mutex<Vec<f32>>>,
    rate: u32,
    failed: Arc<Mutex<Option<String>>>,
}

#[derive(Default)]
pub struct Voice {
    recording: Mutex<Option<Recording>>,
    speaking: Mutex<Option<Child>>,
    /// Bumped by every stop, so a finished sentence does not start the next.
    spoken: std::sync::atomic::AtomicU64,
}

/// Mono samples at the device's rate → 16 kHz. Averaging each output sample's
/// span is a good enough low-pass for speech and cannot ring.
pub fn resample(input: &[f32], rate: u32) -> Vec<f32> {
    if rate == SAMPLE_RATE || input.is_empty() || rate == 0 {
        return input.to_vec();
    }
    let step = rate as f64 / SAMPLE_RATE as f64;
    let len = (input.len() as f64 / step).floor() as usize;
    (0..len)
        .map(|i| {
            let from = i as f64 * step;
            if step <= 1.0 {
                let at = from.floor() as usize;
                let next = (at + 1).min(input.len() - 1);
                let t = (from - at as f64) as f32;
                input[at] * (1.0 - t) + input[next] * t
            } else {
                let a = from.floor() as usize;
                let b = (((i + 1) as f64 * step).floor() as usize).clamp(a + 1, input.len());
                input[a..b].iter().sum::<f32>() / (b - a) as f32
            }
        })
        .collect()
}

/// Decides when a hands-free speaker has finished: a voice was heard, then
/// quiet held for a moment. The floor follows the room, so a fan does not
/// count as talking and a quiet talker still does.
pub struct Endpoint {
    floor: f32,
    spoke: f32,
    quiet: f32,
    /// The quietest block of the current second, and how much of it has passed.
    low: f32,
    high: f32,
    span: f32,
    pub done: bool,
}

impl Default for Endpoint {
    fn default() -> Self {
        Endpoint { floor: 0.003, spoke: 0.0, quiet: 0.0, low: f32::MAX, high: 0.0, span: 0.0, done: false }
    }
}

impl Endpoint {
    const PAUSE: f32 = 1.6;
    /// How much voice makes it speech rather than a click or a cough.
    const VOICE: f32 = 0.3;
    /// How long an open microphone waits for a first word before giving up,
    /// so a question nobody answers does not leave it listening.
    const WAIT: f32 = 8.0;
    /// Feed one block's loudness (RMS) and length in seconds.
    pub fn feed(&mut self, level: f32, seconds: f32) -> bool {
        // Speech dips to the room's level between words; a fan, music or a
        // microphone with gain never does. The quietest moment of each second
        // is therefore the room, however loud it is, and the floor follows it.
        self.low = self.low.min(level);
        self.high = self.high.max(level);
        self.span += seconds;
        if self.span >= 1.0 {
            // A whole second that never dipped and never rose was the room,
            // not a voice.
            if self.low > (self.floor * 3.5).max(0.012) && self.high < self.low * 3.0 {
                self.spoke = 0.0;
            }
            if self.low > self.floor {
                self.floor = (self.floor + self.low.min(0.08)) / 2.0;
            }
            self.low = f32::MAX;
            self.high = 0.0;
            self.span = 0.0;
        }
        let loud = level > (self.floor * 3.5).max(0.012);
        if loud {
            self.spoke += seconds;
            self.quiet = 0.0;
        } else {
            // Only quiet blocks teach the floor, and it rises slowly.
            self.floor = self.floor * 0.95 + level.min(0.05) * 0.05;
            self.quiet += seconds;
            // Words have gaps in them ("first one"), so speech adds up across
            // short dips; only a click followed by real quiet is forgotten.
            if self.spoke < Self::VOICE && self.quiet >= 0.35 {
                self.spoke = 0.0;
            }
        }
        if self.spoke >= Self::VOICE && self.quiet >= Self::PAUSE || self.spoke < Self::VOICE && self.quiet >= Self::WAIT {
            self.done = true;
        }
        self.done
    }
}

/// Whether a stream error means the microphone will send nothing more.
/// Everything else is recovered from by the audio layer and must not end a
/// recording: a sentence cut short would be acted on as if it were whole.
fn lost_for_good(kind: cpal::ErrorKind) -> bool {
    use cpal::ErrorKind::*;
    matches!(kind, DeviceNotAvailable | HostUnavailable | StreamInvalidated | PermissionDenied)
}

fn open(app: AppHandle, hands_free: bool) -> Res<Recording> {
    let (stop, stopped) = mpsc::channel::<()>();
    let (ready, opened) = mpsc::channel::<Res<u32>>();
    let samples = Arc::new(Mutex::new(Vec::<f32>::new()));
    let failed = Arc::new(Mutex::new(None::<String>));
    let (buffer, failure) = (samples.clone(), failed.clone());
    // cpal's stream is not Send: it lives and dies on this thread.
    std::thread::spawn(move || {
        let build = || -> Res<(cpal::Stream, u32)> {
            let device = cpal::default_host()
                .default_input_device()
                .ok_or("No microphone found. Connect one and try again.")?;
            let config = device
                .default_input_config()
                .map_err(|_| "The microphone could not be opened. Check that another app is not holding it.")?;
            let rate = config.sample_rate();
            let channels = config.channels().max(1) as usize;
            let limit = MAX_SECONDS * rate as usize;
            let lost = app.clone();
            let app = app.clone();
            let buffer = buffer.clone();
            let mut endpoint = Endpoint::default();
            let mut last = Instant::now();
            let mut peak = 0.0f32;
            let mut told = false;
            let mut push = move |mono: &mut dyn Iterator<Item = f32>| {
                let mut out = buffer.lock().unwrap();
                let before = out.len();
                out.extend(mono.take(limit.saturating_sub(before)));
                let block = &out[before..];
                let seconds = out.len() as f32 / rate as f32;
                let full = out.len() >= limit;
                if !block.is_empty() {
                    let level = (block.iter().map(|s| s * s).sum::<f32>() / block.len() as f32).sqrt();
                    peak = peak.max(level);
                    endpoint.feed(level, block.len() as f32 / rate as f32);
                }
                drop(out);
                if last.elapsed() >= Duration::from_millis(80) {
                    let _ = app.emit("voice://level", json!({"level": peak, "seconds": seconds}));
                    peak = 0.0;
                    last = Instant::now();
                }
                // Hands-free never runs long: a conversation in the room is not a note.
                if !told && (full || hands_free && (endpoint.done || seconds >= HANDS_FREE_SECONDS)) {
                    told = true;
                    let _ = app.emit("voice://finished", json!({"full": full}));
                }
            };
            let failure = failure.clone();
            let on_error = move |e: cpal::Error| {
                // An overrun, a changed route or a refused priority costs a few
                // milliseconds and the stream carries on: none of them ends a
                // sentence. Only a microphone that is really gone does.
                if !lost_for_good(e.kind()) {
                    return;
                }
                *failure.lock().unwrap() = Some("The microphone stopped while you were speaking, so nothing was done with what it caught. Say it again.".into());
                // Say so now: nobody should talk to a microphone that has gone.
                let _ = lost.emit("voice://finished", json!({"full": false, "failed": true}));
            };
            macro_rules! stream {
                ($t:ty, $scale:expr) => {
                    device.build_input_stream(
                        config.clone().into(),
                        move |data: &[$t], _: &cpal::InputCallbackInfo| {
                            push(&mut data.chunks(channels).map(|frame| {
                                frame.iter().map(|s| $scale(*s)).sum::<f32>() / frame.len() as f32
                            }))
                        },
                        on_error,
                        None,
                    )
                };
            }
            let stream = match config.sample_format() {
                cpal::SampleFormat::F32 => stream!(f32, |s: f32| s),
                cpal::SampleFormat::I16 => stream!(i16, |s: i16| s as f32 / 32768.0),
                cpal::SampleFormat::U16 => stream!(u16, |s: u16| (s as f32 - 32768.0) / 32768.0),
                cpal::SampleFormat::I32 => stream!(i32, |s: i32| s as f32 / 2147483648.0),
                cpal::SampleFormat::I8 => stream!(i8, |s: i8| s as f32 / 128.0),
                _ => return Err("This microphone uses a format Cortex cannot read.".into()),
            }
            .map_err(|_| "The microphone could not be opened. Check that another app is not holding it.")?;
            stream.play().map_err(|_| "The microphone could not be started.")?;
            Ok((stream, rate))
        };
        match build() {
            Ok((stream, rate)) => {
                let _ = ready.send(Ok(rate));
                // Until stop, cancel, or the owner going away. The engine's
                // limit bounds the buffer; this bounds the open device.
                let ended = stopped.recv_timeout(Duration::from_secs(MAX_SECONDS as u64 + 30));
                drop(stream);
                // Closed by the clock, not by anyone: the window must not go on
                // showing a microphone that is no longer open.
                if matches!(ended, Err(mpsc::RecvTimeoutError::Timeout)) {
                    let _ = app.emit("voice://finished", json!({"full": true}));
                }
            }
            Err(e) => {
                let _ = ready.send(Err(e));
            }
        }
    });
    let rate = opened
        .recv_timeout(Duration::from_secs(8))
        .map_err(|_| "The microphone did not answer.".to_string())??;
    Ok(Recording { stop, samples, rate, failed })
}

/// Start listening. A second start while one is running is refused rather
/// than silently restarting, so a stray shortcut cannot discard a sentence.
#[tauri::command]
pub async fn voice_listen_start(
    app: AppHandle,
    ctx: State<'_, Arc<AppCtx>>,
    voice: State<'_, Arc<Voice>>,
    hands_free: Option<bool>,
) -> Res<()> {
    let status = cortex_app::voice::status(&ctx).map_err(|e| e.to_string())?;
    if status["ready"] != true {
        return Err("Voice needs a speech model. Download one in Settings → Voice.".into());
    }
    let voice = voice.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = voice.recording.lock().unwrap();
        if slot.is_some() {
            return Err("Already listening.".to_string());
        }
        // Do not record Cortex's own voice.
        hush(&voice);
        *slot = Some(open(app, hands_free.unwrap_or(false))?);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn voice_listen_stop(
    ctx: State<'_, Arc<AppCtx>>,
    voice: State<'_, Arc<Voice>>,
) -> Res<Value> {
    let ctx = ctx.inner().clone();
    let voice = voice.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Taken here, off the async thread: the lock is held while a device opens.
        let Some(recording) = voice.recording.lock().unwrap().take() else {
            return Err("Not listening.".into());
        };
        drop(recording.stop);
        // Give the capture thread a moment to hand over its last block.
        std::thread::sleep(Duration::from_millis(60));
        let raw = std::mem::take(&mut *recording.samples.lock().unwrap());
        // Half a sentence is not the sentence: "Yes, but not the invoice" cut
        // after "Yes" must never be heard as a yes. A recording whose
        // microphone was lost is reported, not transcribed.
        if let Some(why) = recording.failed.lock().unwrap().take() {
            return Err(why);
        }
        if raw.is_empty() {
            return Err("The microphone sent no sound. Check the input device in your system settings.".into());
        }
        let audio = resample(&raw, recording.rate);
        drop(raw);
        let heard = cortex_app::voice::transcribe(&ctx, &audio).map_err(|e| e.to_string())?;
        serde_json::to_value(heard).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn voice_listen_cancel(voice: State<'_, Arc<Voice>>) -> Result<(), String> {
    // Off the window's thread: the lock is held while a device is being opened.
    let voice = voice.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Dropping the recording closes the device and frees the samples.
        voice.recording.lock().unwrap().take();
    })
    .await
    .map_err(|e| e.to_string())
}

// ── Speaking ────────────────────────────────────────────────────────────────

/// The system voice this desktop has, if any. Cortex uses what is installed
/// rather than shipping a synthesiser of its own.
fn speaker() -> Option<(&'static str, &'static [&'static str])> {
    let candidates: &[(&str, &[&str])] = if cfg!(target_os = "macos") {
        &[("say", &[])]
    } else if cfg!(target_os = "windows") {
        &[(
            "powershell",
            &[
                "-NoProfile",
                "-Command",
                "Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak([Console]::In.ReadToEnd())",
            ],
        )]
    } else {
        // `-w` waits for the end; `-e` reads the text from stdin.
        &[("spd-say", &["-w", "-e"]), ("espeak-ng", &["--stdin"]), ("espeak", &["--stdin"])]
    };
    candidates.iter().copied().find(|(program, _)| on_path(program))
}

fn on_path(program: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|paths| {
        std::env::split_paths(&paths).any(|dir| {
            dir.join(program).is_file() || cfg!(windows) && dir.join(format!("{program}.exe")).is_file()
        })
    })
}

fn hush(voice: &Voice) {
    voice.spoken.fetch_add(1, Ordering::SeqCst);
    if let Some(mut child) = voice.speaking.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
        if cfg!(all(unix, not(target_os = "macos"))) && on_path("spd-say") {
            // spd-say hands the text to a daemon; killing the client is not enough.
            let _ = Command::new("spd-say").arg("-S").stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }
}

#[tauri::command]
pub fn voice_speech_status() -> Value {
    json!({
        "engine": speaker().map(|(program, _)| program),
        // What a compositor shortcut should run to start listening from anywhere.
        "trigger": if cfg!(unix) { std::env::current_exe().ok().and_then(|p| p.into_os_string().into_string().ok()).map(|p| format!("{p} --voice")) } else { None },
        "tiling": cfg!(target_os = "linux") && std::env::var("XDG_CURRENT_DESKTOP").unwrap_or_default().to_ascii_lowercase().contains("hyprland"),
        "hint": if cfg!(target_os = "linux") { "Install speech-dispatcher or espeak-ng to hear Cortex on this computer." } else { "" },
    })
}

/// Say `text` and return when it has been said or stopped. The text goes in on
/// stdin, never through a shell or an argument list.
#[tauri::command]
pub async fn voice_speak(voice: State<'_, Arc<Voice>>, text: String) -> Res<bool> {
    let voice = voice.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (program, args) = speaker().ok_or("No system voice is installed.")?;
        // One line, no control characters: speech-dispatcher reads lines that
        // start with `!-!` as commands.
        let text: String = text
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(4000)
            .collect::<String>()
            .replace("!-!", " ");
        if text.trim().is_empty() {
            return Ok(false);
        }
        hush(&voice);
        if voice.recording.lock().unwrap().is_some() {
            return Ok(false);
        }
        let turn = voice.spoken.load(Ordering::SeqCst);
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "The system voice could not be started.")?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(text.as_bytes());
        }
        {
            // A stop that arrived while the voice was starting found nothing to
            // stop: it must not be left talking.
            let mut slot = voice.speaking.lock().unwrap();
            if voice.spoken.load(Ordering::SeqCst) != turn {
                let _ = child.kill();
                let _ = child.wait();
                return Ok(false);
            }
            *slot = Some(child);
        }
        // Poll so a stop (which takes the child) is noticed promptly.
        let started = Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(60));
            let mut slot = voice.speaking.lock().unwrap();
            if voice.spoken.load(Ordering::SeqCst) != turn {
                return Ok(false);
            }
            match slot.as_mut().map(|c| c.try_wait()) {
                Some(Ok(None)) if started.elapsed() < Duration::from_secs(600) => {}
                Some(Ok(Some(status))) => {
                    slot.take();
                    return Ok(status.success());
                }
                _ => {
                    drop(slot);
                    hush(&voice);
                    return Ok(false);
                }
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn voice_speak_stop(voice: State<'_, Arc<Voice>>) -> Result<(), String> {
    // Off the window's thread: stopping waits for the speech client to exit.
    let voice = voice.inner().clone();
    tauri::async_runtime::spawn_blocking(move || hush(&voice)).await.map_err(|e| e.to_string())
}

// ── Listening from outside the window ───────────────────────────────────────
// A compositor shortcut runs `cortex --voice`, which pokes the running app
// through a socket only this user can reach. Works under Wayland, where an
// application cannot claim a global key for itself.

#[cfg(unix)]
fn socket() -> Option<std::path::PathBuf> {
    let dir = std::env::var_os("XDG_RUNTIME_DIR")
        .filter(|dir| !dir.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(dirs_runtime_fallback)?;
    Some(dir.join("cortex-voice.sock"))
}

#[cfg(unix)]
fn dirs_runtime_fallback() -> Option<std::path::PathBuf> {
    // macOS has no runtime dir; its per-user temp dir is private to the user.
    // Elsewhere a shared /tmp is not a place for a control socket: no trigger.
    if cfg!(target_os = "macos") {
        std::env::var_os("TMPDIR").map(std::path::PathBuf::from)
    } else {
        None
    }
}

const TRIGGERS: &[&str] = &["toggle", "start", "stop", "cancel", "brief"];

/// `cortex --voice [toggle|start|stop|cancel|brief]`: returns the process exit code.
pub fn send_trigger(arg: Option<&str>) -> i32 {
    let word = arg.unwrap_or("toggle");
    if !TRIGGERS.contains(&word) {
        eprintln!("Usage: --voice [toggle|start|stop|cancel|brief]");
        return 2;
    }
    #[cfg(unix)]
    {
        use std::os::unix::net::UnixStream;
        if let Some(mut stream) = socket().and_then(|path| UnixStream::connect(path).ok()) {
            if stream.write_all(word.as_bytes()).is_ok() {
                return 0;
            }
        }
    }
    eprintln!("Cortex is not running. Open it first.");
    1
}

pub fn listen_for_triggers(app: AppHandle) {
    #[cfg(unix)]
    {
        use std::io::Read;
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::net::{UnixListener, UnixStream};
        let Some(path) = socket() else { return };
        // A live socket belongs to another window of this app: leave it be.
        if UnixStream::connect(&path).is_ok() {
            return;
        }
        let _ = std::fs::remove_file(&path);
        let Ok(listener) = UnixListener::bind(&path) else { return };
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
        let running = Arc::new(AtomicBool::new(true));
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                if !running.load(Ordering::Relaxed) {
                    break;
                }
                let Ok(mut stream) = stream else { continue };
                let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
                let mut word = [0u8; 16];
                let n = stream.read(&mut word).unwrap_or(0);
                if let Some(word) = std::str::from_utf8(&word[..n]).ok().filter(|w| TRIGGERS.contains(w)) {
                    let _ = app.emit("voice://trigger", word);
                }
            }
        });
    }
    #[cfg(not(unix))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_lost_microphone_ends_a_recording() {
        use cpal::ErrorKind::*;
        // Recovered from by the audio layer: a sentence must not be cut here.
        for kind in [Xrun, DeviceChanged, RealtimeDenied, DeviceBusy, ResourceExhausted, BackendError, Other] {
            assert!(!lost_for_good(kind), "{kind:?}");
        }
        for kind in [DeviceNotAvailable, HostUnavailable, StreamInvalidated, PermissionDenied] {
            assert!(lost_for_good(kind), "{kind:?}");
        }
    }

    #[test]
    fn resampling_keeps_length_and_level() {
        let tone: Vec<f32> = (0..48_000).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
        let out = resample(&tone, 48_000);
        assert_eq!(out.len(), 16_000);
        assert!(out.iter().all(|s| s.abs() <= 0.5));
        assert_eq!(resample(&tone, 16_000).len(), tone.len());
        assert_eq!(resample(&tone[..8_000], 8_000).len(), 16_000);
        assert_eq!(resample(&tone[..44_100], 44_100).len(), 16_000);
        assert!(resample(&[], 48_000).is_empty());
        // A steady signal stays steady: no gain, no gaps.
        let flat = resample(&vec![0.25; 44_100], 44_100);
        assert!(flat.iter().all(|s| (s - 0.25).abs() < 1e-6));
    }

    #[test]
    fn hands_free_waits_for_a_voice_then_for_the_pause() {
        let block = 0.02;
        let feed = |e: &mut Endpoint, level: f32, seconds: f32| {
            for _ in 0..(seconds / block) as usize {
                e.feed(level, block);
            }
            e.done
        };
        // A moment to think is fine; a microphone nobody speaks into closes.
        let mut e = Endpoint::default();
        assert!(!feed(&mut e, 0.001, 7.0));
        assert!(feed(&mut e, 0.001, 1.5));
        let mut e = Endpoint::default();
        assert!(!feed(&mut e, 0.001, 5.0));
        // Speech, a breath, more speech, then a real pause.
        assert!(!feed(&mut e, 0.1, 1.0));
        assert!(!feed(&mut e, 0.001, 0.8), "a breath is not the end");
        assert!(!feed(&mut e, 0.1, 1.0));
        assert!(feed(&mut e, 0.001, 1.7));
        // Clipped words with stops between them still add up to speech.
        let mut e = Endpoint::default();
        for _ in 0..4 {
            feed(&mut e, 0.1, 0.12);
            feed(&mut e, 0.001, 0.1);
        }
        assert!(feed(&mut e, 0.001, 1.7));
        // A click or a cough is not a sentence.
        let mut e = Endpoint::default();
        feed(&mut e, 0.2, 0.1);
        assert!(!feed(&mut e, 0.001, 5.0));
        // A loud room is still a room: it never dips, so it becomes the floor
        // and the microphone closes instead of recording it as speech.
        let mut e = Endpoint::default();
        assert!(feed(&mut e, 0.03, 12.0));
        // ...and a sentence over that room still ends at its pause.
        let mut e = Endpoint::default();
        feed(&mut e, 0.03, 3.0);
        for _ in 0..6 {
            feed(&mut e, 0.2, 0.3);
            feed(&mut e, 0.03, 0.12);
        }
        assert!(!e.done);
        assert!(feed(&mut e, 0.03, 1.7));
        // A steady fan raises the floor instead of counting as a voice.
        let mut e = Endpoint::default();
        assert!(!feed(&mut e, 0.008, 6.0));
        feed(&mut e, 0.1, 0.3);
        feed(&mut e, 0.01, 0.06);
        feed(&mut e, 0.2, 0.3);
        feed(&mut e, 0.01, 0.06);
        assert!(!feed(&mut e, 0.1, 0.3));
        assert!(feed(&mut e, 0.008, 1.7));
    }

    #[test]
    fn only_known_trigger_words_are_accepted() {
        assert_eq!(send_trigger(Some("rm -rf")), 2);
        assert!(TRIGGERS.contains(&"toggle"));
    }
}
