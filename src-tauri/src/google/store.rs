//! Device-local. Nothing below the vault root, no shared personal profile.
use super::*;
use chacha20poly1305::{aead::Aead, KeyInit, XChaCha20Poly1305, XNonce};
use rand::{rngs::OsRng, RngCore};
use std::io::Write;
const IO: &str = "Could not read or persist the encrypted Google profile.";
const LOCKED: &str = "Unlock the desktop keyring to access Google.";
fn vault_id(root: &std::path::Path) -> Res<String> {
    #[cfg(unix)]
    {
        use sha2::{Digest, Sha256};
        use std::os::unix::fs::MetadataExt;
        let m = root.metadata().map_err(|_| IO)?;
        // Stable on same-volume moves. Replacing a folder at the same path
        // must not silently attach an old mailbox.
        let stamp = m
            .created()
            .ok()
            .and_then(|d| d.duration_since(std::time::UNIX_EPOCH).ok());
        // A Btrfs mount's anonymous device number can change on reboot.
        if let Some(birth) = stamp {
            Ok(hex::encode(Sha256::digest(format!(
                "google:{}:{}",
                m.ino(),
                birth.as_nanos()
            ))))
        } else {
            cortex_app::personal::id(root, &format!("google:{}", m.ino()))
                .map_err(|e| e.to_string())
        }
    }
    #[cfg(not(unix))]
    {
        let stamp = root.metadata().map_err(|_| IO)?.created().ok();
        cortex_app::personal::id(root, &format!("google:{stamp:?}")).map_err(|e| e.to_string())
    }
}
pub struct Store<'a> {
    pub ctx: &'a AppCtx,
    pub root: PathBuf,
    pub id: String,
    locator: String,
    damaged_binding: bool,
    pub dir: PathBuf,
    key: Option<[u8; 32]>,
}
impl<'a> Store<'a> {
    pub fn new(ctx: &'a AppCtx, vault: &str) -> Res<Self> {
        let root = ctx.vault_path().map_err(|e| e.to_string())?;
        if root != std::path::Path::new(vault) {
            return Err("Vault changed".into());
        }
        let dir = ctx
            .config_dir()
            .map_err(|e| e.to_string())?
            .join("google-v1");
        let locator = vault_id(&root)?;
        let binding = dir.join(format!("{locator}.binding"));
        let mut damaged_binding = false;
        let id = match fs::read(binding) {
            Ok(v) if v.len() == 64 && v.iter().all(u8::is_ascii_hexdigit) => {
                String::from_utf8(v).map_err(|_| IO)?
            }
            Ok(_) => {
                damaged_binding = true;
                locator.clone()
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => locator.clone(),
            _ => return Err(IO.into()),
        };
        Ok(Self {
            ctx,
            root,
            locator,
            damaged_binding,
            id,
            dir,
            key: None,
        })
    }
    pub fn binding_ok(&self) -> Res<()> {
        if self.damaged_binding {
            return Err("Damaged Google profile binding. Use Recover damaged profile, then replace the lost connection.".into());
        }
        Ok(())
    }
    pub fn check(&self) -> Res<()> {
        if self.ctx.vault_path().ok().as_ref() != Some(&self.root)
            || vault_id(&self.root)? != self.locator
        {
            return Err("Vault changed".into());
        }
        if self.paused()? {
            return Err("Google is paused.".into());
        }
        Ok(())
    }
    pub fn paused(&self) -> Res<bool> {
        self.path("paused").try_exists().map_err(|_| IO.into())
    }
    pub fn path(&self, suffix: &str) -> PathBuf {
        self.dir.join(format!("{}.{}", self.id, suffix))
    }
    pub fn lock(&self) -> Res<fs::File> {
        fs::create_dir_all(&self.dir).map_err(|_| IO)?;
        let lock = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.dir.join("writer"))
            .map_err(|_| IO)?;
        lock.try_lock()
            .map_err(|_| "Another Google operation is in progress. Try again.")?;
        Ok(lock)
    }
    fn entry(&self) -> Res<keyring::Entry> {
        keyring::Entry::new("com.cortex.app.google.cache", &self.id).map_err(|_| LOCKED.into())
    }
    pub fn recover(&mut self) -> Res<()> {
        if self.damaged_binding {
            fs::rename(
                self.dir.join(format!("{}.binding", self.locator)),
                self.path(&format!(
                    "damaged-binding-{}",
                    Utc::now().timestamp_millis()
                )),
            )
            .map_err(|_| IO)?;
            return Ok(());
        }
        // Never retire a readable profile or run this against a locked keyring.
        let file = self.path("bin");
        let bytes = fs::read(&file).map_err(|_| IO)?;
        match self.entry()?.get_password() {
            Ok(k) => {
                let key = hex::decode(k)
                    .ok()
                    .and_then(|k| k.try_into().ok())
                    .ok_or(LOCKED)?;
                if decrypt(&key, &bytes).is_ok() {
                    return Err("Google profile is readable. Reload it instead.".into());
                }
            }
            Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err(LOCKED.into()),
        }
        let backup = self.path(&format!("damaged-{}", Utc::now().timestamp_millis()));
        fs::rename(&file, backup).map_err(|_| IO)?;
        Ok(())
    }
    pub fn load(&mut self, create: bool) -> Res<Accounts> {
        self.binding_ok()?;
        if create && self.id == self.locator {
            let mut key = [0; 32];
            OsRng.fill_bytes(&mut key);
            let mut f = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| IO)?;
            let id = hex::encode(key);
            f.write_all(id.as_bytes()).map_err(|_| IO)?;
            f.as_file().sync_all().map_err(|_| IO)?;
            f.persist_noclobber(self.dir.join(format!("{}.binding", self.locator)))
                .map_err(|_| IO)?;
            self.id = id;
        }
        let file = self.path("bin");
        let exists = file.try_exists().map_err(|_| IO)?;
        if !exists && !create {
            return Ok(Accounts::default());
        }
        let entry = self.entry()?;
        let key = match entry.get_password() {
            Ok(k) => hex::decode(k)
                .ok()
                .and_then(|k| k.try_into().ok())
                .ok_or(LOCKED)?,
            Err(keyring::Error::NoEntry) if !exists => {
                let mut k = [0; 32];
                OsRng.fill_bytes(&mut k);
                entry.set_password(&hex::encode(k)).map_err(|_| LOCKED)?;
                k
            }
            _ => return Err(LOCKED.into()),
        };
        self.key = Some(key);
        if !exists {
            return Ok(Accounts::default());
        }
        let data = fs::read(file).map_err(|_| IO)?;
        decrypt(&key, &data)
    }
    pub fn save(&self, accounts: &Accounts) -> Res<()> {
        if accounts.is_empty() {
            if self.path("bin").try_exists().map_err(|_| IO)? {
                fs::remove_file(self.path("bin")).map_err(|_| IO)?;
            }
            self.entry()?.delete_credential().map_err(|_| LOCKED)?;
            return Ok(());
        }
        let encrypted = encrypt(self.key.as_ref().ok_or(LOCKED)?, accounts)?;
        let mut f = tempfile::NamedTempFile::new_in(&self.dir).map_err(|_| IO)?;
        f.write_all(&encrypted).map_err(|_| IO)?;
        f.as_file().sync_all().map_err(|_| IO)?;
        f.persist(self.path("bin")).map_err(|_| IO)?;
        Ok(())
    }
}
fn encrypt(key: &[u8; 32], accounts: &Accounts) -> Res<Vec<u8>> {
    let mut nonce = [0; 24];
    OsRng.fill_bytes(&mut nonce);
    let data = serde_json::to_vec(accounts).map_err(|_| IO)?;
    let mut bytes = nonce.to_vec();
    bytes.extend(
        XChaCha20Poly1305::new(key.into())
            .encrypt(XNonce::from_slice(&nonce), data.as_slice())
            .map_err(|_| IO)?,
    );
    Ok(bytes)
}
fn decrypt(key: &[u8; 32], bytes: &[u8]) -> Res<Accounts> {
    if bytes.len() < 40 {
        return Err(IO.into());
    }
    let data = XChaCha20Poly1305::new(key.into())
        .decrypt(XNonce::from_slice(&bytes[..24]), &bytes[24..])
        .map_err(|_| IO)?;
    serde_json::from_slice(&data).map_err(|_| IO.into())
}
#[test]
fn encrypted_profiles_reject_substitution_and_damage() {
    let mut accounts = Accounts::default();
    accounts.insert("example@google.com".into(), Account::default());
    let mut data = encrypt(&[1; 32], &accounts).unwrap();
    assert!(!String::from_utf8_lossy(&data).contains("example@google.com"));
    assert_eq!(decrypt(&[1; 32], &data).unwrap().len(), 1);
    assert!(decrypt(&[2; 32], &data).is_err());
    data[2] ^= 1;
    assert!(decrypt(&[1; 32], &data).is_err());
}

#[cfg(test)]
impl Store<'_> {
    pub(super) fn test_key(&mut self) {
        self.key = Some([0; 32])
    }
}

#[cfg(all(test, target_os = "linux"))]
#[test]
#[ignore = "scripts/test-google-keyring.sh starts a temporary private Secret Service"]
fn isolated_secret_service_roundtrip() {
    assert_eq!(
        std::env::var("CORTEX_DISPOSABLE_KEYRING").as_deref(),
        Ok("1")
    );
    let home = PathBuf::from(std::env::var_os("HOME").unwrap());
    let dir = tempfile::tempdir_in(&home).unwrap();
    let vault = dir.path().join("vault");
    fs::create_dir(&vault).unwrap();
    let ctx = AppCtx::new(cortex_app::ctx::AppDirs {
        config: Some(dir.path().join("config")),
        cache: None,
    });
    *ctx.vault.0.lock().unwrap() = Some(vault.clone());
    let mut store = Store::new(&ctx, vault.to_str().unwrap()).unwrap();
    let _lock = store.lock().unwrap();
    let mut accounts = store.load(true).unwrap();
    accounts.insert("synthetic".into(), Account::default());
    store.save(&accounts).unwrap();
    assert!(store.recover().is_err());
    let moved = dir.path().join("moved");
    fs::rename(&vault, &moved).unwrap();
    fs::create_dir(&vault).unwrap();
    assert!(store.check().is_err());
    assert_ne!(store.locator, vault_id(&vault).unwrap());
    *ctx.vault.0.lock().unwrap() = Some(moved.clone());
    let mut reloaded = Store::new(&ctx, moved.to_str().unwrap()).unwrap();
    assert!(reloaded.load(false).unwrap().contains_key("synthetic"));
    fs::write(reloaded.path("bin"), b"damaged").unwrap();
    assert!(reloaded.load(false).is_err());
    reloaded.recover().unwrap();
    assert!(reloaded.load(true).unwrap().is_empty());
    reloaded.save(&Accounts::new()).unwrap();
    assert!(matches!(
        reloaded.entry().unwrap().get_password(),
        Err(keyring::Error::NoEntry)
    ));
}
