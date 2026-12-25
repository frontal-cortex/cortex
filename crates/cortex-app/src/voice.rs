//! Speech to text on this machine.
//!
//! Audio is transcribed in this process by a Whisper model the user chose to
//! download; it is never written to disk and never sent anywhere. The desktop
//! app records natively and hands samples straight to [`transcribe`]; a served
//! phone records in its browser and posts them to `voice_transcribe`, so the
//! words still only travel to the user's own machine.
//!
//! The engine is behind the `voice` feature. Without it (`cortex serve` built
//! lean) every command still exists and `voice_status` says so, which lets the
//! interface explain instead of failing.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use cortex_core::error::{AppError, Result};

use crate::ctx::AppCtx;

/// What Whisper and the voice detector expect.
pub const SAMPLE_RATE: u32 = 16_000;
/// The longest recording one request may carry. Long enough to think aloud,
/// short enough that a paired device cannot keep this machine's CPU busy.
pub const MAX_SECONDS: usize = 300;

pub struct ModelFile {
    pub name: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub size: u64,
}

pub struct Model {
    pub id: &'static str,
    pub label: &'static str,
    pub detail: &'static str,
    /// `en` for an English-only model; empty for one that detects the language.
    pub language: &'static str,
    pub files: &'static [ModelFile],
}

/// Every file is pinned to a revision and a SHA-256, so what runs is what was
/// reviewed here, whatever the host serves later.
const VAD: ModelFile = ModelFile {
    name: "silero_vad.onnx",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx",
    sha256: "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
    size: 643_854,
};

pub const MODELS: &[Model] = &[
    Model {
        id: "base-en",
        label: "English",
        detail: "Fast and accurate for English.",
        language: "en",
        files: &[
            ModelFile {
                name: "encoder.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base.en/resolve/59eea950fc76df2453efb57e6c0fd334548e8ffe/base.en-encoder.int8.onnx",
                sha256: "ef6b936f4c9b1d90a3b68634b60c4ed8576b26172b33c2535ec0e933c9edb823",
                size: 29_120_534,
            },
            ModelFile {
                name: "decoder.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base.en/resolve/59eea950fc76df2453efb57e6c0fd334548e8ffe/base.en-decoder.int8.onnx",
                sha256: "f7162ad6db2dbef16cfaeaa7f945b9d7dd9c1b8d472f6aca82f2273d185e4d41",
                size: 130_669_978,
            },
            ModelFile {
                name: "tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base.en/resolve/59eea950fc76df2453efb57e6c0fd334548e8ffe/base.en-tokens.txt",
                sha256: "306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930",
                size: 835_554,
            },
            VAD,
        ],
    },
    Model {
        id: "small-en",
        label: "English, more accurate",
        detail: "Hears names and short commands better. Larger and a little slower.",
        language: "en",
        files: &[
            ModelFile {
                name: "encoder.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small.en/resolve/d9533f69affd85061aee349af7fea5cb2996dbbe/small.en-encoder.int8.onnx",
                sha256: "8bdac288f369aa94ee2194059238c465ed82ea9d47ee8fa4a8c0a891873e462f",
                size: 112_442_483,
            },
            ModelFile {
                name: "decoder.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small.en/resolve/d9533f69affd85061aee349af7fea5cb2996dbbe/small.en-decoder.int8.onnx",
                sha256: "710ccf890e10f3faa15f51ec346081a2723c9f3adb6e4da81c6573a5a6f877fb",
                size: 262_223_042,
            },
            ModelFile {
                name: "tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small.en/resolve/d9533f69affd85061aee349af7fea5cb2996dbbe/small.en-tokens.txt",
                sha256: "306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930",
                size: 835_554,
            },
            VAD,
        ],
    },
    Model {
        id: "small",
        label: "Multilingual",
        detail: "Spanish and 90 other languages. Larger and slower.",
        language: "",
        files: &[
            ModelFile {
                name: "encoder.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/resolve/8f3c18b358db4d1f2fc1eae49d75cd20989e4309/small-encoder.int8.onnx",
                sha256: "4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9",
                size: 112_442_483,
            },
            ModelFile {
                name: "decoder.onnx",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/resolve/8f3c18b358db4d1f2fc1eae49d75cd20989e4309/small-decoder.int8.onnx",
                sha256: "acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee",
                size: 262_226_114,
            },
            ModelFile {
                name: "tokens.txt",
                url: "https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/resolve/8f3c18b358db4d1f2fc1eae49d75cd20989e4309/small-tokens.txt",
                sha256: "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
                size: 816_730,
            },
            VAD,
        ],
    },
];

fn model(id: &str) -> Result<&'static Model> {
    MODELS
        .iter()
        .find(|m| m.id == id)
        .ok_or_else(|| AppError::Other("Unknown speech model.".into()))
}

/// Which model transcribes, and in which language. Per machine, never synced.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Choice {
    #[serde(default)]
    pub model: String,
    /// A two-letter code, or empty to let a multilingual model decide.
    #[serde(default)]
    pub language: String,
}

#[derive(Default)]
pub struct VoiceState {
    #[cfg(feature = "voice")]
    engine: Arc<Mutex<Option<engine::Loaded>>>,
    /// Set while a download runs; flipping it stops the download.
    download: Mutex<Option<(String, Arc<AtomicBool>)>>,
    progress: Mutex<Option<(String, u64, u64)>>,
}

fn dir(ctx: &AppCtx) -> Result<PathBuf> {
    let dir = ctx.config_dir()?.join("voice");
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

fn model_dir(ctx: &AppCtx, id: &str) -> Result<PathBuf> {
    Ok(dir(ctx)?.join(model(id)?.id))
}

/// Present with the right size. The hash was checked when the file was
/// published under its final name, so status stays cheap.
fn installed(dir: &Path, m: &Model) -> bool {
    m.files.iter().all(|f| {
        std::fs::metadata(dir.join(f.name)).is_ok_and(|meta| meta.is_file() && meta.len() == f.size)
    })
}

pub fn choice(ctx: &AppCtx) -> Choice {
    let read = || -> Option<Choice> {
        serde_json::from_slice(&std::fs::read(dir(ctx).ok()?.join("choice.json")).ok()?).ok()
    };
    let mut c = read().unwrap_or_default();
    let usable = |id: &str| {
        model(id).is_ok_and(|m| model_dir(ctx, id).is_ok_and(|d| installed(&d, m)))
    };
    if !usable(&c.model) {
        // Fall back to whichever model is installed, so removing one model
        // never leaves voice switched off while another is ready.
        c.model = MODELS
            .iter()
            .find(|m| usable(m.id))
            .map(|m| m.id.to_string())
            .unwrap_or_default();
    }
    if let Ok(m) = model(&c.model) {
        if !m.language.is_empty() {
            c.language = m.language.into();
        }
    }
    if !(c.language.is_empty() || c.language.len() == 2 && c.language.bytes().all(|b| b.is_ascii_lowercase())) {
        c.language.clear();
    }
    c
}

pub fn configure(ctx: &AppCtx, next: Choice) -> Result<Value> {
    let m = model(&next.model)?;
    if !installed(&model_dir(ctx, m.id)?, m) {
        return Err(AppError::Other("Download this speech model first.".into()));
    }
    if !(next.language.is_empty()
        || next.language.len() == 2 && next.language.bytes().all(|b| b.is_ascii_lowercase()))
    {
        return Err(AppError::Other("Unknown language.".into()));
    }
    crate::personal::publish(&dir(ctx)?.join("choice.json"), &json!(next))?;
    status(ctx)
}

pub fn status(ctx: &AppCtx) -> Result<Value> {
    let current = choice(ctx);
    let progress = ctx.voice.progress.lock().unwrap().clone();
    let models: Vec<Value> = MODELS
        .iter()
        .map(|m| {
            json!({
                "id": m.id,
                "label": m.label,
                "detail": m.detail,
                "language": m.language,
                "size": m.files.iter().map(|f| f.size).sum::<u64>(),
                "installed": model_dir(ctx, m.id).is_ok_and(|d| installed(&d, m)),
            })
        })
        .collect();
    Ok(json!({
        "available": cfg!(feature = "voice"),
        "models": models,
        "model": current.model,
        "language": current.language,
        "ready": cfg!(feature = "voice") && !current.model.is_empty(),
        "downloading": progress.map(|(id, done, total)| json!({"id": id, "done": done, "total": total})),
        "maxSeconds": MAX_SECONDS,
    }))
}

/// Download a model's missing files. Blocks until done, cancelled or failed;
/// progress goes out as `voice://download` events and through `status`.
pub fn install(ctx: &AppCtx, id: &str) -> Result<Value> {
    let m = model(id)?;
    let target = model_dir(ctx, id)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = ctx.voice.download.lock().unwrap();
        if slot.is_some() {
            return Err(AppError::Other("Another speech model is downloading.".into()));
        }
        *slot = Some((id.to_string(), cancel.clone()));
    }
    let total: u64 = m.files.iter().map(|f| f.size).sum();
    let report = |done: u64| {
        *ctx.voice.progress.lock().unwrap() = Some((id.to_string(), done, total));
        ctx.emit("voice://download", json!({"id": id, "done": done, "total": total}));
    };
    let run = || -> Result<()> {
        std::fs::create_dir_all(&target)?;
        let mut before = 0u64;
        for f in m.files {
            let path = target.join(f.name);
            if !std::fs::metadata(&path).is_ok_and(|meta| meta.len() == f.size) {
                fetch::file(f, &path, &cancel, &mut |n| report(before + n))?;
            }
            before += f.size;
            report(before);
        }
        Ok(())
    };
    let result = run();
    *ctx.voice.download.lock().unwrap() = None;
    *ctx.voice.progress.lock().unwrap() = None;
    ctx.emit("voice://download", Value::Null);
    result?;
    if choice(ctx).model.is_empty() || !dir(ctx)?.join("choice.json").exists() {
        let _ = crate::personal::publish(
            &dir(ctx)?.join("choice.json"),
            &json!(Choice { model: id.into(), language: m.language.into() }),
        );
    }
    status(ctx)
}

pub fn cancel_install(ctx: &AppCtx) -> Result<Value> {
    if let Some((_, flag)) = ctx.voice.download.lock().unwrap().as_ref() {
        flag.store(true, Ordering::SeqCst);
    }
    status(ctx)
}

pub fn remove(ctx: &AppCtx, id: &str) -> Result<Value> {
    let target = model_dir(ctx, id)?;
    if ctx
        .voice
        .download
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|(active, _)| active == id)
    {
        return Err(AppError::Other("Cancel the download first.".into()));
    }
    #[cfg(feature = "voice")]
    {
        *ctx.voice.engine.lock().unwrap() = None;
    }
    if target.exists() {
        std::fs::remove_dir_all(&target)?;
    }
    status(ctx)
}

#[derive(Debug, Serialize)]
pub struct Transcript {
    pub text: String,
    /// Length of the recording.
    pub seconds: f32,
    /// Whether any speech was heard at all, so silence is not mistaken for
    /// an empty sentence.
    pub speech: bool,
}

/// 16 kHz mono samples in −1…1.
pub fn transcribe(ctx: &AppCtx, samples: &[f32]) -> Result<Transcript> {
    if samples.len() > MAX_SECONDS * SAMPLE_RATE as usize {
        return Err(AppError::Other(format!(
            "Recordings can be up to {} minutes.",
            MAX_SECONDS / 60
        )));
    }
    let current = choice(ctx);
    if current.model.is_empty() {
        return Err(AppError::Other(
            "Voice needs a speech model. Download one in Settings → Voice.".into(),
        ));
    }
    #[cfg(feature = "voice")]
    {
        let dir = model_dir(ctx, &current.model)?;
        engine::run(&ctx.voice.engine, &dir, &current, samples)
    }
    #[cfg(not(feature = "voice"))]
    {
        let _ = samples;
        Err(AppError::Other("This build of Cortex has no speech engine.".into()))
    }
}

/// The served form: little-endian 16-bit samples, base64.
pub fn transcribe_encoded(ctx: &AppCtx, audio: &str) -> Result<Transcript> {
    use base64::Engine as _;
    if audio.len() > MAX_SECONDS * SAMPLE_RATE as usize * 2 * 4 / 3 + 8 {
        return Err(AppError::Other(format!(
            "Recordings can be up to {} minutes.",
            MAX_SECONDS / 60
        )));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio)
        .map_err(|_| AppError::Other("Unreadable recording.".into()))?;
    transcribe(ctx, &pcm16(&bytes)?)
}

pub fn pcm16(bytes: &[u8]) -> Result<Vec<f32>> {
    if bytes.len() % 2 != 0 {
        return Err(AppError::Other("Unreadable recording.".into()));
    }
    Ok(bytes
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect())
}

/// Whisper invents a caption for silence or noise. None of these is something
/// a person dictates on its own.
pub fn tidy(text: &str) -> String {
    let mut out = String::new();
    // Drop bracketed stage directions: [BLANK_AUDIO], (music), [ Silence ].
    // Only a bracket that is closed: a stray one must not swallow the rest of
    // what was said.
    let mut rest = text;
    while let Some(at) = rest.find(['[', '(']) {
        let close = if rest[at..].starts_with('[') { ']' } else { ')' };
        out.push_str(&rest[..at]);
        match rest[at..].find(close) {
            Some(end) => rest = &rest[at + end + 1..],
            None => {
                rest = &rest[at + 1..];
            }
        }
    }
    out.push_str(rest);
    let out: String = out.chars().filter(|c| !matches!(c, ']' | ')')).collect();
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

mod fetch {
    use super::*;
    use sha2::{Digest, Sha256};
    use std::io::{Read, Seek, SeekFrom, Write};

    fn failed(what: &str) -> AppError {
        AppError::Other(format!("The speech model download {what}. Check your connection and try again."))
    }

    const PIECE: u64 = 8 << 20;

    /// Fetch the next piece of `f` onto the end of `out`. `Ok(Err(why))` is a
    /// failure worth retrying; `Err` is final.
    #[allow(clippy::too_many_arguments)]
    fn piece(
        agent: &ureq::Agent,
        f: &ModelFile,
        out: &mut std::fs::File,
        hash: &mut Sha256,
        have: &mut u64,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(u64),
        buf: &mut [u8],
    ) -> Result<std::result::Result<(), &'static str>> {
        let end = (*have + PIECE).min(f.size) - 1;
        let Ok(response) = agent.get(f.url).header("Range", format!("bytes={have}-{end}")).call() else {
            return Ok(Err("could not start"));
        };
        let status = response.status().as_u16();
        if status == 200 && *have > 0 {
            // The server ignored the range: start over with what it sends.
            out.set_len(0)?;
            *hash = Sha256::new();
            *have = 0;
        } else if !(status == 200 || status == 206) {
            return Err(failed("was refused"));
        }
        out.seek(SeekFrom::Start(*have))?;
        let mut body = response.into_body().into_reader();
        let mut last = std::time::Instant::now();
        loop {
            if cancel.load(Ordering::SeqCst) {
                return Err(AppError::Other("Download cancelled.".into()));
            }
            let Ok(n) = body.read(buf) else {
                return Ok(Err("was interrupted"));
            };
            if n == 0 {
                // A server that closes early leaves a short piece: ask again.
                return Ok(if *have > end || *have == f.size { Ok(()) } else { Err("was interrupted") });
            }
            *have += n as u64;
            if *have > f.size {
                return Err(failed("did not match the expected file"));
            }
            out.write_all(&buf[..n])?;
            hash.update(&buf[..n]);
            if last.elapsed().as_millis() > 200 {
                last = std::time::Instant::now();
                progress(*have);
            }
        }
    }

    /// Download to `<path>.part`, resuming one left by an interrupted run, and
    /// publish under the final name only once the whole file hashes right.
    pub fn file(
        f: &ModelFile,
        path: &Path,
        cancel: &AtomicBool,
        progress: &mut dyn FnMut(u64),
    ) -> Result<()> {
        let part = path.with_extension("part");
        let mut out = std::fs::OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(&part)?;
        let mut have = out.metadata()?.len();
        if have > f.size {
            out.set_len(0)?;
            have = 0;
        }
        let mut hash = Sha256::new();
        let mut buf = vec![0u8; 1 << 16];
        out.seek(SeekFrom::Start(0))?;
        let mut left = have;
        while left > 0 {
            let n = out.read(&mut buf[..left.min(1 << 16) as usize])?;
            if n == 0 {
                break;
            }
            hash.update(&buf[..n]);
            left -= n as u64;
        }
        if have < f.size {
            // The body timeout is a budget for a whole response, not an idle
            // limit, so the file is fetched in pieces small enough for a slow
            // line to finish inside it (about 0.6 Mbit/s). A piece that fails
            // is asked for again from where it stopped.
            let agent: ureq::Agent = ureq::Agent::config_builder()
                .https_only(!f.url.starts_with("http://127.0.0.1"))
                .timeout_connect(Some(std::time::Duration::from_secs(20)))
                .timeout_recv_response(Some(std::time::Duration::from_secs(30)))
                .timeout_recv_body(Some(std::time::Duration::from_secs(120)))
                .http_status_as_error(false)
                .build()
                .into();
            let mut strikes = 0u32;
            while have < f.size {
                if cancel.load(Ordering::SeqCst) {
                    return Err(AppError::Other("Download cancelled.".into()));
                }
                let before = have;
                let Err(why) = piece(&agent, f, &mut out, &mut hash, &mut have, cancel, progress, &mut buf)? else {
                    continue;
                };
                // Progress earns another try at once; three in a row without any ends it.
                strikes = if have > before { 0 } else { strikes + 1 };
                if strikes >= 3 {
                    return Err(failed(why));
                }
                std::thread::sleep(std::time::Duration::from_millis(500 * strikes as u64));
            }
        }
        out.sync_all()?;
        drop(out);
        if have != f.size || hex::encode(hash.finalize()) != f.sha256 {
            if have >= f.size {
                // A complete but wrong file can never be resumed into a right one.
                let _ = std::fs::remove_file(&part);
            }
            return Err(failed(if have < f.size { "was interrupted" } else { "did not match the expected file" }));
        }
        std::fs::rename(&part, path)?;
        Ok(())
    }
}

#[cfg(feature = "voice")]
mod engine {
    use super::*;
    use sherpa_rs::silero_vad::{SileroVad, SileroVadConfig};
    use sherpa_rs::whisper::{WhisperConfig, WhisperRecognizer};
    use std::time::{Duration, Instant};

    pub struct Loaded {
        dir: PathBuf,
        choice: Choice,
        recognizer: WhisperRecognizer,
        used: Instant,
    }

    /// A loaded model holds a few hundred megabytes. Keep it warm between
    /// sentences and let it go once the user has stopped talking for a while.
    const IDLE: Duration = Duration::from_secs(600);

    fn path(dir: &Path, name: &str) -> Result<String> {
        dir.join(name)
            .into_os_string()
            .into_string()
            .map_err(|_| AppError::Other("The speech model folder has an unreadable name.".into()))
    }

    const RATE: usize = SAMPLE_RATE as usize;
    const LEAD: usize = RATE / 2;
    const TAIL: usize = RATE * 3 / 10;
    const PAD: usize = RATE / 10;
    const GAP: usize = RATE * 3;
    const MOST: usize = RATE * 25;

    /// What to hand the recogniser: whole utterances, not the detector's
    /// slices. Whisper hears a word by its neighbours and by the breath before
    /// it, and the detector reacts a moment after a word begins, so a tight
    /// slice loses first consonants ("snooze" comes back as "news"). Stretches
    /// of voice separated by short pauses are joined, each clip starts a
    /// little before its first word and ends a little after its last, and no
    /// clip is longer than the model can read at once. Clips never overlap.
    pub(super) fn clips(spans: &[(usize, usize)], len: usize) -> Vec<(usize, usize)> {
        let mut groups: Vec<(usize, usize)> = Vec::new();
        for &(start, end) in spans {
            match groups.last_mut() {
                Some(last) if start.saturating_sub(last.1) <= GAP && end.saturating_sub(last.0) <= MOST => last.1 = end.max(last.1),
                _ => groups.push((start, end)),
            }
        }
        let mut out: Vec<(usize, usize)> = Vec::new();
        for (i, &(start, end)) in groups.iter().enumerate() {
            let floor = out.last().map_or(0, |prev| prev.1);
            let ceiling = groups.get(i + 1).map_or(len, |next| next.0);
            let from = start.saturating_sub(LEAD).max(floor.min(start));
            let to = (end + TAIL).min(ceiling.max(end)).min(len);
            out.push((from, to));
        }
        out
    }

    pub fn run(
        slot: &Arc<Mutex<Option<Loaded>>>,
        dir: &Path,
        choice: &Choice,
        samples: &[f32],
    ) -> Result<Transcript> {
        let seconds = samples.len() as f32 / SAMPLE_RATE as f32;
        let mut guard = slot.lock().unwrap();
        if !guard
            .as_ref()
            .is_some_and(|l| l.dir == dir && &l.choice == choice)
        {
            let first = guard.is_none();
            *guard = None;
            let threads = std::thread::available_parallelism()
                .map(|n| (n.get() / 2).clamp(1, 4))
                .unwrap_or(2) as i32;
            let recognizer = WhisperRecognizer::new(WhisperConfig {
                encoder: path(dir, "encoder.onnx")?,
                decoder: path(dir, "decoder.onnx")?,
                tokens: path(dir, "tokens.txt")?,
                language: choice.language.clone(),
                num_threads: Some(threads),
                ..Default::default()
            })
            .map_err(|_| AppError::Other("The speech model could not be loaded. Download it again in Settings → Voice.".into()))?;
            *guard = Some(Loaded {
                dir: dir.to_path_buf(),
                choice: choice.clone(),
                recognizer,
                used: Instant::now(),
            });
            if first {
                let slot = Arc::downgrade(slot);
                std::thread::spawn(move || loop {
                    std::thread::sleep(Duration::from_secs(60));
                    let Some(slot) = slot.upgrade() else { return };
                    let mut guard = slot.lock().unwrap();
                    match guard.as_ref() {
                        Some(l) if l.used.elapsed() < IDLE => {}
                        _ => {
                            *guard = None;
                            return;
                        }
                    }
                });
            }
        }
        let loaded = guard.as_mut().unwrap();
        loaded.used = Instant::now();
        // Whisper reads at most 30 seconds at a time and invents text for
        // silence, so only the stretches with a voice in them are transcribed.
        let mut vad = SileroVad::new(
            SileroVadConfig {
                model: path(dir, "silero_vad.onnx")?,
                min_silence_duration: 0.6,
                min_speech_duration: 0.15,
                max_speech_duration: 24.0,
                threshold: 0.4,
                ..Default::default()
            },
            MAX_SECONDS as f32 + 10.0,
        )
        .map_err(|_| AppError::Other("The speech model could not be loaded.".into()))?;
        // Where the voice is: (start, end) in samples.
        let mut spans: Vec<(usize, usize)> = Vec::new();
        let mut collect = |vad: &mut SileroVad| {
            while !vad.is_empty() {
                let segment = vad.front();
                vad.pop();
                let start = (segment.start.max(0) as usize).min(samples.len());
                spans.push((start, (start + segment.samples.len()).min(samples.len())));
            }
        };
        for window in samples.chunks(512) {
            vad.accept_waveform(window.to_vec());
            collect(&mut vad);
        }
        vad.flush();
        collect(&mut vad);
        let speech = !spans.is_empty();
        let mut parts: Vec<String> = Vec::new();
        for (from, to) in clips(&spans, samples.len()) {
            let mut padded = vec![0.0f32; PAD];
            padded.extend_from_slice(&samples[from..to]);
            padded.extend(std::iter::repeat(0.0).take(PAD));
            let text = tidy(&loaded.recognizer.transcribe(SAMPLE_RATE, &padded).text);
            if !text.is_empty() {
                parts.push(text);
            }
        }
        loaded.used = Instant::now();
        Ok(Transcript { text: parts.join(" "), seconds, speech })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ctx::AppDirs;
    use std::io::{Read, Write};

    fn ctx(t: &tempfile::TempDir) -> Arc<AppCtx> {
        AppCtx::new(AppDirs { config: Some(t.path().join("profile")), cache: None })
    }

    #[test]
    fn the_catalogue_pins_every_file() {
        for m in MODELS {
            for f in m.files {
                assert!(f.url.starts_with("https://"), "{}", f.url);
                assert_eq!(f.sha256.len(), 64);
                assert!(f.size > 0);
                // A moving branch name would let the bytes change under the hash.
                assert!(!f.url.contains("/resolve/main/"), "{}", f.url);
            }
        }
    }

    #[test]
    fn nothing_is_ready_until_a_model_is_installed() {
        let t = tempfile::tempdir().unwrap();
        let ctx = ctx(&t);
        let s = status(&ctx).unwrap();
        assert_eq!(s["ready"], false);
        assert_eq!(s["model"], "");
        assert!(transcribe(&ctx, &[0.0; 16]).unwrap_err().to_string().contains("Settings"));
        assert!(configure(&ctx, Choice { model: "base-en".into(), language: "en".into() }).is_err());
    }

    #[test]
    fn recordings_are_bounded_and_decoded() {
        let t = tempfile::tempdir().unwrap();
        let ctx = ctx(&t);
        assert_eq!(pcm16(&[0, 0x40, 0, 0x80]).unwrap(), vec![0.5, -1.0]);
        assert!(pcm16(&[1, 2, 3]).is_err());
        assert!(transcribe_encoded(&ctx, "not base64!").is_err());
        let long = vec![0.0f32; MAX_SECONDS * SAMPLE_RATE as usize + 1];
        assert!(transcribe(&ctx, &long).unwrap_err().to_string().contains("minutes"));
    }

    #[test]
    fn captions_for_silence_are_dropped() {
        assert_eq!(tidy(" [BLANK_AUDIO] "), "");
        assert_eq!(tidy("(music)  Call Sam   tomorrow [ Silence ]"), "Call Sam tomorrow");
        assert_eq!(tidy(" [ ["), "");
        assert_eq!(tidy("Call Sam (the plumber tomorrow about the leak"), "Call Sam the plumber tomorrow about the leak");
    }

    /// One-connection HTTP server that honours `Range`, then stops.
    fn serve(body: Vec<u8>, drop_after: Option<usize>, hits: usize) -> String {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for _ in 0..hits {
                let Ok((mut s, _)) = listener.accept() else { return };
                let mut request = Vec::new();
                let mut byte = [0u8; 1];
                while !request.ends_with(b"\r\n\r\n") {
                    if s.read(&mut byte).unwrap_or(0) == 0 {
                        break;
                    }
                    request.push(byte[0]);
                }
                let text = String::from_utf8_lossy(&request).to_ascii_lowercase();
                let from = text
                    .split("range: bytes=")
                    .nth(1)
                    .and_then(|r| r.split('-').next()?.trim().parse::<usize>().ok());
                let to = text
                    .split("range: bytes=")
                    .nth(1)
                    .and_then(|r| r.split('-').nth(1)?.split_whitespace().next()?.parse::<usize>().ok())
                    .map_or(body.len(), |end| (end + 1).min(body.len()));
                let slice = &body[from.unwrap_or(0).min(to)..to];
                let head = match from {
                    Some(n) => format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {n}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        to.saturating_sub(1),
                        body.len(),
                        slice.len()
                    ),
                    None => format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", slice.len()),
                };
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(&slice[..drop_after.unwrap_or(slice.len()).min(slice.len())]);
            }
        });
        format!("http://127.0.0.1:{}/model", addr.port())
    }

    fn sha(data: &[u8]) -> String {
        use sha2::Digest;
        hex::encode(sha2::Sha256::digest(data))
    }

    #[test]
    fn an_interrupted_download_resumes_and_a_wrong_file_is_never_published() {
        let t = tempfile::tempdir().unwrap();
        let body: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        let leak = |s: String| -> &'static str { Box::leak(s.into_boxed_str()) };
        let path = t.path().join("model.onnx");
        let cancel = AtomicBool::new(false);

        // The connection drops part-way: nothing is published, the part stays.
        let f = ModelFile { name: "model.onnx", url: leak(serve(body.clone(), Some(70_000), 1)), sha256: leak(sha(&body)), size: body.len() as u64 };
        assert!(fetch::file(&f, &path, &cancel, &mut |_| {}).is_err());
        assert!(!path.exists());
        let kept = std::fs::metadata(path.with_extension("part")).unwrap().len();
        assert!(kept > 0 && kept < body.len() as u64);

        // A line that keeps dropping still finishes in one go, piece by piece.
        let flaky = t.path().join("flaky.onnx");
        let g = ModelFile { name: "flaky.onnx", url: leak(serve(body.clone(), Some(70_000), 3)), ..f };
        fetch::file(&g, &flaky, &cancel, &mut |_| {}).unwrap();
        assert_eq!(std::fs::read(&flaky).unwrap(), body);

        // The retry asks only for the rest and the whole file verifies.
        let f = ModelFile { url: leak(serve(body.clone(), None, 1)), ..f };
        fetch::file(&f, &path, &cancel, &mut |_| {}).unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), body);
        assert!(!path.with_extension("part").exists());

        // Right size, wrong bytes: refused and cleaned up.
        let other = t.path().join("other.onnx");
        let mut tampered = body.clone();
        tampered[5] ^= 1;
        let f = ModelFile { name: "other.onnx", url: leak(serve(tampered, None, 1)), sha256: leak(sha(&body)), size: body.len() as u64 };
        assert!(fetch::file(&f, &other, &cancel, &mut |_| {}).is_err());
        assert!(!other.exists() && !other.with_extension("part").exists());

        // Cancelling stops without publishing.
        let third = t.path().join("third.onnx");
        let f = ModelFile { name: "third.onnx", url: leak(serve(body.clone(), None, 1)), sha256: leak(sha(&body)), size: body.len() as u64 };
        assert!(fetch::file(&f, &third, &AtomicBool::new(true), &mut |_| {}).unwrap_err().to_string().contains("cancelled"));
        assert!(!third.exists());
    }

    #[cfg(feature = "voice")]
    #[test]
    fn utterances_reach_the_recogniser_whole_and_never_twice() {
        use engine::clips;
        let s = SAMPLE_RATE as usize;
        // One word: half a second before it, a little after, within the recording.
        assert_eq!(clips(&[(s, 2 * s)], 10 * s), vec![(s / 2, 2 * s + s * 3 / 10)]);
        assert_eq!(clips(&[(s / 10, s)], s + 100), vec![(0, s + 100)]);
        // Words with a breath between them are one clip; a long silence starts another.
        assert_eq!(clips(&[(s, 2 * s), (3 * s, 4 * s), (9 * s, 10 * s)], 12 * s).len(), 2);
        // A ramble is cut at a pause before the model's limit, and no sample is heard twice.
        let ramble: Vec<_> = (0..40).map(|i| (i * 2 * s, i * 2 * s + s * 3 / 2)).collect();
        let out = clips(&ramble, 90 * s);
        assert!(out.len() >= 3 && out.iter().all(|(a, b)| b - a <= 27 * s), "{out:?}");
        assert!(out.windows(2).all(|w| w[0].1 <= w[1].0), "{out:?}");
        assert!(clips(&[], s).is_empty());
    }

    /// Needs the real models: `CORTEX_VOICE_MODELS=<dir with base-en/…>` and a
    /// 16 kHz mono `sample.wav` beside them. Run with `--ignored`.
    #[cfg(feature = "voice")]
    #[test]
    #[ignore]
    fn live_transcription_hears_speech_and_ignores_silence() {
        let models = PathBuf::from(std::env::var("CORTEX_VOICE_MODELS").unwrap());
        let t = tempfile::tempdir().unwrap();
        let ctx = ctx(&t);
        let target = dir(&ctx).unwrap().join("base-en");
        std::fs::create_dir_all(&target).unwrap();
        for f in MODELS[0].files {
            std::fs::copy(models.join("base-en").join(f.name), target.join(f.name)).unwrap();
        }
        assert_eq!(status(&ctx).unwrap()["ready"], true);
        let wav = std::fs::read(models.join("sample.wav")).unwrap();
        let speech = pcm16(&wav[44..(wav.len() - (wav.len() - 44) % 2)]).unwrap();
        let heard = transcribe(&ctx, &speech).unwrap();
        assert!(heard.speech && heard.text.to_lowercase().contains("yellow lamps"), "{heard:?}");
        let quiet = transcribe(&ctx, &vec![0.0; 3 * SAMPLE_RATE as usize]).unwrap();
        assert!(!quiet.speech && quiet.text.is_empty(), "{quiet:?}");
        // A long ramble is cut at pauses and comes back whole.
        let mut long = Vec::new();
        for _ in 0..6 {
            long.extend_from_slice(&speech);
            long.extend(std::iter::repeat(0.0).take(SAMPLE_RATE as usize));
        }
        let ramble = transcribe(&ctx, &long).unwrap();
        assert_eq!(ramble.text.to_lowercase().matches("yellow lamps").count(), 6, "{ramble:?}");
    }

    /// For checking how command phrases are heard: prints `file<TAB>text` for
    /// every 16 kHz mono WAV in `CORTEX_VOICE_WAVS`, through the same path the
    /// app uses. `CORTEX_VOICE_MODEL` picks the model (default `base-en`).
    #[cfg(feature = "voice")]
    #[test]
    #[ignore]
    fn phrases_in_a_folder_are_transcribed() {
        let models = PathBuf::from(std::env::var("CORTEX_VOICE_MODELS").unwrap());
        let id = std::env::var("CORTEX_VOICE_MODEL").unwrap_or_else(|_| "base-en".into());
        let model = MODELS.iter().find(|m| m.id == id).unwrap();
        let t = tempfile::tempdir().unwrap();
        let ctx = ctx(&t);
        let target = dir(&ctx).unwrap().join(model.id);
        std::fs::create_dir_all(&target).unwrap();
        for f in model.files {
            std::fs::copy(models.join(model.id).join(f.name), target.join(f.name)).unwrap();
        }
        configure(&ctx, serde_json::from_value(serde_json::json!({"model": model.id, "language": ""})).unwrap()).unwrap();
        let mut wavs: Vec<_> = std::fs::read_dir(std::env::var("CORTEX_VOICE_WAVS").unwrap())
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|e| e == "wav"))
            .collect();
        wavs.sort();
        for path in wavs {
            let wav = std::fs::read(&path).unwrap();
            let mut audio = vec![0.0; SAMPLE_RATE as usize / 2];
            audio.extend(pcm16(&wav[44..(wav.len() - (wav.len() - 44) % 2)]).unwrap());
            audio.extend(std::iter::repeat(0.0).take(SAMPLE_RATE as usize));
            // A room is never digitally silent: `CORTEX_VOICE_ROOM` adds a
            // faint hiss (RMS, e.g. 0.002), as a real microphone would.
            if let Some(room) = std::env::var("CORTEX_VOICE_ROOM").ok().and_then(|v| v.parse::<f32>().ok()) {
                let mut seed = 0x2545F491u32;
                for sample in audio.iter_mut() {
                    seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                    *sample += ((seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5) * room * 3.46;
                }
            }
            let heard = transcribe(&ctx, &audio).unwrap();
            println!("HEARD\t{}\t{}", path.file_stem().unwrap().to_string_lossy(), heard.text);
        }
    }
}
