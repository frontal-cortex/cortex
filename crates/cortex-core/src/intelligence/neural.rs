//! Optional machine-local embeddings. Only explicitly opted-in desktop and
//! CLI callers can enable this path. Never take a URL from a vault or a query.
use super::organizer::{err, hash, Corpus};
use crate::error::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use std::{
    path::Path,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
struct Row {
    index: usize,
    embedding: Vec<f32>,
}
#[derive(Deserialize)]
struct Reply {
    data: Vec<Row>,
}

fn normalize(mut v: Vec<f32>, dim: usize) -> Result<Vec<f32>> {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if v.len() != dim || !n.is_finite() || n < 1e-8 {
        return Err(err("Invalid local embedding or model dimension"));
    }
    for x in &mut v {
        *x /= n;
    }
    Ok(v)
}
pub(super) fn prune(root: &Path, inputs: &[(String, String)]) -> Result<()> {
    let dir = root.join(".brain");
    let file = dir.join("neural.db");
    if !file.exists() {
        return Ok(());
    }
    if dir.is_symlink() || file.is_symlink() {
        return Err(err("Unsafe embedding cache path"));
    }
    let db = Connection::open(file)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS vectors(id TEXT PRIMARY KEY,data BLOB);CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,source TEXT); CREATE TEMP TABLE eligible(source TEXT PRIMARY KEY);")?;
    for (path, text) in inputs {
        db.execute(
            "INSERT OR IGNORE INTO eligible VALUES (?)",
            [hash(&format!("{path}|{text}"))],
        )?;
    }
    db.execute_batch("BEGIN IMMEDIATE; DELETE FROM sources WHERE source NOT IN (SELECT source FROM eligible); DELETE FROM vectors WHERE id NOT IN (SELECT id FROM sources); COMMIT;")?;
    Ok(())
}
pub(super) struct Space<'a> {
    permission: Option<(std::path::PathBuf, String)>,
    root: &'a Path,
    corpus: &'a Corpus,
    model: String,
    dim: usize,
    id: String,
    deadline: Instant,
    agent: ureq::Agent,
}
impl<'a> Space<'a> {
    pub fn new(
        root: &'a Path,
        corpus: &'a Corpus,
        permission: Option<(std::path::PathBuf, String)>,
    ) -> Result<Self> {
        let model = std::env::var("CORTEX_EMBED_MODEL").unwrap_or_default();
        let rev = std::env::var("CORTEX_EMBED_REVISION").unwrap_or_default();
        let dim = std::env::var("CORTEX_EMBED_DIM")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(384);
        if model.trim().is_empty() || rev.trim().is_empty() || !(32..=4096).contains(&dim) {
            return Err(err("Set CORTEX_EMBED_MODEL, CORTEX_EMBED_REVISION and the model dimension on this machine"));
        }
        Ok(Self {
            permission,
            root,
            corpus,
            id: hash(&format!("local-v1|{model}|{rev}|{dim}")),
            model,
            dim,
            deadline: Instant::now() + Duration::from_secs(60),
            agent: ureq::Agent::config_builder()
                .proxy(None)
                .max_redirects(0)
                .timeout_global(Some(Duration::from_secs(10)))
                .build()
                .into(),
        })
    }
    fn batch(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        self.corpus.check(self.root)?;
        if let Some((path, expected)) = &self.permission {
            if std::fs::read_to_string(path)? != *expected {
                return Err(err("Neural permission changed"));
            }
        }
        if Instant::now() > self.deadline {
            return Err(err(
                "Embedding time budget reached. Retry to continue indexing",
            ));
        }
        let payload = serde_json::json!({"model":self.model,"input":texts});
        let mut response = self
            .agent
            .post("http://127.0.0.1:11435/v1/embeddings")
            .header("Content-Type", "application/json")
            .send(payload.to_string())
            .map_err(|_| err("Local embedding service unavailable on port 11435"))?;
        let body = response
            .body_mut()
            .with_config()
            .limit(4 * 1024 * 1024)
            .read_to_string()
            .map_err(|_| err("Unreadable local embeddings"))?;
        let mut reply: Reply =
            serde_json::from_str(&body).map_err(|_| err("Invalid embedding response"))?;
        reply.data.sort_by_key(|r| r.index);
        if reply.data.len() != texts.len()
            || reply.data.iter().enumerate().any(|(i, r)| r.index != i)
        {
            return Err(err("Incomplete embedding batch"));
        }
        self.corpus.check(self.root)?;
        if let Some((path, expected)) = &self.permission {
            if std::fs::read_to_string(path)? != *expected {
                return Err(err("Neural permission changed"));
            }
        }
        reply
            .data
            .into_iter()
            .map(|r| normalize(r.embedding, self.dim))
            .collect()
    }
    pub fn query(&self, text: &str) -> Result<Vec<f32>> {
        Ok(self.batch(&[text.chars().take(512).collect()])?.remove(0))
    }
    pub fn passages(&self, inputs: &[(String, String)]) -> Result<Vec<Vec<f32>>> {
        let dir = self.root.join(".brain");
        let file = dir.join("neural.db");
        if dir.is_symlink() || file.is_symlink() {
            return Err(err("Unsafe embedding cache path"));
        }
        std::fs::create_dir_all(&dir)?;
        let mut db = Connection::open(file)?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS vectors (id TEXT PRIMARY KEY, data BLOB); CREATE TEMP TABLE live (id TEXT PRIMARY KEY);CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY,source TEXT);")?;
        let mut vectors = vec![vec![]; inputs.len()];
        let mut pending = Vec::new();
        for (i, (path, text)) in inputs.iter().enumerate() {
            let id = hash(&format!("{}|{path}|{text}", self.id));
            db.execute("INSERT OR IGNORE INTO live VALUES (?)", [&id])?;
            let cached: Option<Vec<u8>> = db
                .query_row("SELECT data FROM vectors WHERE id=?", [&id], |row| {
                    row.get(0)
                })
                .optional()?;
            if let Some(data) = cached.filter(|d| d.len() == self.dim * 4) {
                if let Ok(v) = normalize(
                    data.chunks_exact(4)
                        .map(|w| f32::from_le_bytes(w.try_into().unwrap()))
                        .collect(),
                    self.dim,
                ) {
                    vectors[i] = v;
                    continue;
                }
            }
            pending.push((i, id));
        }
        db.execute(
            "DELETE FROM vectors WHERE id NOT IN (SELECT id FROM live)",
            [],
        )?;
        db.execute(
            "DELETE FROM sources WHERE id NOT IN (SELECT id FROM live)",
            [],
        )?;
        for chunk in pending.chunks(16) {
            let texts = chunk
                .iter()
                .map(|(i, _)| inputs[*i].1.chars().take(512).collect())
                .collect::<Vec<_>>();
            let result = self.batch(&texts)?;
            let tx = db.transaction()?;
            for ((i, id), v) in chunk.iter().zip(result) {
                let bytes = v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<_>>();
                tx.execute(
                    "INSERT OR REPLACE INTO vectors VALUES (?,?)",
                    params![id, bytes],
                )?;
                let (path, text) = &inputs[*i];
                tx.execute(
                    "INSERT OR REPLACE INTO sources VALUES (?,?)",
                    params![id, hash(&format!("{path}|{text}"))],
                )?;
                vectors[*i] = v;
            }
            tx.commit()?;
        }
        Ok(vectors)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_bad_vectors() {
        assert!(
            serde_json::from_str::<super::super::retrieval::Query>(r#"{"neural":true}"#).is_err()
        );
        assert!(normalize(vec![0.; 32], 32).is_err());
        assert!(normalize(vec![f32::NAN; 32], 32).is_err());
        assert!(normalize(vec![1.; 64], 32).is_err());
    }
    #[test]
    #[ignore = "Requires a local embedding model on port 11435"]
    fn live_semantics() {
        use crate::intelligence::retrieval::{related, Query};
        let t = tempfile::tempdir().unwrap();
        let root = t.path();
        std::fs::create_dir_all(root.join("notes")).unwrap();
        std::fs::create_dir_all(root.join(".cortex")).unwrap();
        for (name, body) in [
            ("pet", "The kitten curled up on the sofa."),
            ("book", "Write a literary review."),
            ("private", "Cat sleeping on a couch"),
        ] {
            std::fs::write(root.join(format!("notes/{name}.md")), body).unwrap();
        }
        std::fs::write(
            root.join(".cortex/intelligence.yaml"),
            "excluded: [notes/private.md]",
        )
        .unwrap();
        let q = Query {
            neural: true,
            text: "A cat sleeping on a couch".into(),
            ..Default::default()
        };
        for _ in 0..2 {
            let hits = related(root, &q).unwrap();
            assert_eq!(hits[0].source, "notes/pet.md");
            assert!(hits[0].reason.contains("neural"));
        }
        let db = Connection::open(root.join(".brain/neural.db")).unwrap();
        assert_eq!(
            db.query_row("select count(*) from vectors", [], |row| row
                .get::<_, usize>(0))
                .unwrap(),
            2
        );
        std::fs::write(
            root.join(".cortex/intelligence.yaml"),
            "excluded: [notes/private.md,notes/pet.md]",
        )
        .unwrap();
        related(
            root,
            &Query {
                text: "book".into(),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM vectors", [], |row| row
                .get::<_, usize>(0))
                .unwrap(),
            1
        );
    }
}
