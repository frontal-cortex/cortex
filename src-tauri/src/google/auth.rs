//! Google desktop OAuth. These blocking calls run on a worker thread.
//! Only the account identity and explicitly granted permissions leave the backend.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use keyring::Entry;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use url::Url;

const KEYRING_ERROR: &str = "Cannot access the OS keyring. Unlock it and try again.";
const RECONNECT: &str = "Google authorization is missing or expired. Reconnect this account.";
const LOOPBACK_ERROR: &str = "Cannot receive Google sign-in on the local loopback interface.";
const NETWORK_ERROR: &str = "Cannot reach Google sign-in. Check the connection and try again.";
const BAD_RESPONSE: &str = "Google returned an invalid sign-in response. Try again.";

// Serialize read/modify/write operations including token rotation and removal.
// Never hold this while the user is in the browser.
static KEYRING: Mutex<()> = Mutex::new(());

pub struct Identity {
    pub id: String,
    pub email: String,
    pub scopes: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct Grant {
    vault: String,
    client_id: String,
    client_secret: String,
    refresh_token: String,
}

// One entry per Google subject, with its vault binding INSIDE the protected
// record. A different vault cannot adopt, overwrite or revoke this grant.
fn entry(id: &str) -> Result<Entry, String> {
    if id.is_empty() || id.len() > 255 || !id.bytes().all(|b| b.is_ascii_graphic()) {
        return Err("Invalid Google account identifier.".into());
    }
    // Avoid exposing the subject in keyring metadata and case-folding it on Windows.
    let account = hex::encode(Sha256::digest(id.as_bytes()));
    Entry::new("com.cortex.app.google", &account).map_err(|_| KEYRING_ERROR.into())
}

const OTHER_VAULT: &str =
    "This Google account is already connected to another vault. Disconnect it there first.";
fn existing(entry: &Entry, vault: &str) -> Result<Option<Grant>, String> {
    if vault.is_empty() {
        return Err("A vault is required for Google access.".into());
    }
    let raw = match entry.get_password() {
        Ok(value) => value,
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(_) => return Err(KEYRING_ERROR.into()),
    };
    let grant: Grant = serde_json::from_str(&raw).map_err(|_| KEYRING_ERROR)?;
    if grant.vault != vault {
        return Err(OTHER_VAULT.into());
    }
    Ok(Some(grant))
}

fn save(entry: &Entry, grant: &Grant) -> Result<(), String> {
    let value = serde_json::to_string(grant).map_err(|_| KEYRING_ERROR)?;
    entry.set_password(&value).map_err(|_| KEYRING_ERROR.into())
}

fn random_string() -> Result<String, String> {
    let mut bytes = [0; 32];
    OsRng
        .try_fill_bytes(&mut bytes)
        .map_err(|_| "Cannot start secure Google sign-in.")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn authorization(
    client_id: &str,
    redirect: &str,
    scopes: &[&str],
    state: &str,
    verifier: &str,
    expected: Option<&str>,
) -> Url {
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    // Installed apps must request their full desired set on each consent.
    // Avoid include_granted_scopes, which can add unrelated project grants.
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("redirect_uri", redirect),
        ("response_type", "code"),
        ("access_type", "offline"),
        ("scope", &format!("openid email {}", scopes.join(" "))),
        ("state", state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        (
            "prompt",
            if expected.is_some() {
                "consent"
            } else {
                "select_account consent"
            },
        ),
    ]);
    if let Some(id) = expected {
        url.query_pairs_mut().append_pair("login_hint", id);
    }
    url
}

// Ignore unrelated requests (including speculative connections), mismatched
// state and ambiguous query parameters. Only a matching denial cancels login.
fn callback(request: &str, host: &str, state: &str) -> Option<Result<String, String>> {
    let mut lines = request.split("\r\n");
    let (path, version) = lines.next()?.strip_prefix("GET /?")?.split_once(' ')?;
    if !matches!(version, "HTTP/1.1" | "HTTP/1.0") {
        return None;
    }
    let mut hosts = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("host").then_some(value.trim())
        });
    if hosts.next() != Some(host) || hosts.next().is_some() {
        return None;
    }
    let (mut returned, mut code, mut error) = (None, None, None);
    for (key, value) in url::form_urlencoded::parse(path.as_bytes()) {
        let slot = match key.as_ref() {
            "state" => &mut returned,
            "code" => &mut code,
            "error" => &mut error,
            _ => continue,
        };
        if slot.replace(value.into_owned()).is_some() {
            return None;
        }
    }
    if returned.as_deref() != Some(state) {
        return None;
    }
    match (code, error) {
        (Some(code), None) if !code.is_empty() => Some(Ok(code)),
        (None, Some(_)) => Some(Err("Google sign-in was cancelled or denied.".into())),
        _ => None,
    }
}

fn read_request(stream: &mut TcpStream, deadline: Instant) -> Option<String> {
    let mut buf = [0; 16 * 1024];
    let mut used = 0;
    while used < buf.len() {
        stream
            .set_read_timeout(Some(deadline.checked_duration_since(Instant::now())?))
            .ok()?;
        let n = stream.read(&mut buf[used..]).ok()?;
        if n == 0 {
            break;
        }
        let start = used.saturating_sub(3);
        used += n;
        if buf[start..used].windows(4).any(|w| w == b"\r\n\r\n") {
            return String::from_utf8(buf[..used].to_vec()).ok();
        }
    }
    None
}

fn wait_for_code(
    listener: TcpListener,
    host: &str,
    state: &str,
    deadline: Instant,
    check: impl Fn() -> Result<(), String>,
) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|_| LOOPBACK_ERROR)?;
    while Instant::now() < deadline {
        check()?;
        let mut stream = match listener.accept() {
            Ok((socket, _)) => socket,
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(40));
                continue;
            }
            Err(_) => return Err(LOOPBACK_ERROR.into()),
        };
        stream.set_nonblocking(false).map_err(|_| LOOPBACK_ERROR)?;
        let until = deadline.min(Instant::now() + Duration::from_secs(2));
        let result =
            read_request(&mut stream, until).and_then(|request| callback(&request, host, state));
        let (status, body) = if result.is_some() {
            ("200 OK", "You can close this tab and return to Cortex.")
        } else {
            ("400 Bad Request", "Invalid sign-in request.")
        };
        if stream
            .set_write_timeout(Some(Duration::from_secs(1)))
            .is_ok()
        {
            let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{body}", body.len());
        }
        if let Some(result) = result {
            return result;
        }
    }
    Err("Google sign-in timed out. Try again.".into())
}

fn google() -> ureq::Agent {
    ureq::Agent::config_builder()
        .https_only(true)
        .proxy(None)
        .max_redirects(0)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(20)))
        .build()
        .into()
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    #[serde(default)]
    scope: String,
}

fn tokens(form: &[(&str, &str)]) -> Result<Tokens, String> {
    let response = google()
        .post("https://oauth2.googleapis.com/token")
        .send_form(form.iter().copied())
        .map_err(|_| NETWORK_ERROR)?;
    token_response(response)
}

fn token_response(mut response: ureq::http::Response<ureq::Body>) -> Result<Tokens, String> {
    if !response.status().is_success() {
        // Never propagate provider response bodies, callback URLs or keyring errors.
        let error = response.body_mut().read_json::<serde_json::Value>().ok();
        return Err(match error.as_ref().and_then(|e| e["error"].as_str()) {
            Some("invalid_client" | "unauthorized_client") => "Check the Google Desktop OAuth client ID and secret.",
            Some("invalid_grant") => RECONNECT,
            _ => "Google could not authorize access. Check the Desktop OAuth configuration and try again.",
        }.into());
    }
    let tokens: Tokens = response.body_mut().read_json().map_err(|_| BAD_RESPONSE)?;
    if tokens.access_token.is_empty() {
        return Err(BAD_RESPONSE.into());
    }
    Ok(tokens)
}

#[derive(Deserialize)]
struct UserInfo {
    sub: String,
    email: String,
    email_verified: bool,
}

fn identity(
    user: UserInfo,
    expected: Option<&str>,
    requested: &[&str],
    granted: &str,
) -> Result<Identity, String> {
    if !user.email_verified || user.email.is_empty() || user.sub.is_empty() {
        return Err("Google did not provide a verified account email.".into());
    }
    if expected.is_some_and(|id| id != user.sub) {
        return Err("Sign in with the original Google account to change permissions.".into());
    }
    let scopes: Vec<String> = requested
        .iter()
        .filter(|&&scope| granted.split_ascii_whitespace().any(|s| s == scope))
        .map(|&scope| scope.to_owned())
        .collect();
    if scopes.is_empty() {
        return Err("No requested Google permissions were granted.".into());
    }
    Ok(Identity {
        id: user.sub,
        email: user.email,
        scopes,
    })
}

pub fn connect(
    store: &super::Store,
    transfer: bool,
    client_id: &str,
    client_secret: &str,
    scopes: &[&str],
    expected: Option<&str>,
    connected: impl FnOnce(&str) -> bool,
) -> Result<Identity, String> {
    let vault = &store.id;
    // Elsewhere keyring may silently use its per-entry mock backend.
    if !cfg!(any(
        target_os = "linux",
        target_os = "macos",
        target_os = "windows",
        target_os = "freebsd",
        target_os = "openbsd"
    )) {
        return Err("Google sign-in requires a supported desktop OS keyring.".into());
    }
    let (client_id, client_secret) = if let Some(id) = expected {
        let _lock = KEYRING.lock().map_err(|_| KEYRING_ERROR)?;
        let grant = existing(&entry(id)?, vault)?.ok_or(RECONNECT)?;
        (grant.client_id, grant.client_secret)
    } else {
        (client_id.trim().to_owned(), client_secret.trim().to_owned())
    };
    if !client_id.ends_with(".apps.googleusercontent.com")
        || client_id.contains(char::is_whitespace)
    {
        return Err("Enter the client ID for a Google Desktop OAuth app.".into());
    }
    if vault.is_empty()
        || scopes.is_empty()
        || scopes
            .iter()
            .any(|s| s.is_empty() || s.contains(char::is_whitespace))
    {
        return Err("Choose a vault and Google permissions first.".into());
    }
    // Detect a missing Secret Service before asking Google to issue a grant.
    // The test entry is never created and we don't inspect any real account.
    if expected.is_none() {
        let _lock = KEYRING.lock().map_err(|_| KEYRING_ERROR)?;
        let probe =
            Entry::new("com.cortex.app.google", "availability").map_err(|_| KEYRING_ERROR)?;
        match probe.get_password() {
            Ok(_) | Err(keyring::Error::NoEntry) => {}
            Err(_) => return Err(KEYRING_ERROR.into()),
        }
    }
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(|_| LOOPBACK_ERROR)?;
    let host = listener
        .local_addr()
        .map_err(|_| LOOPBACK_ERROR)?
        .to_string();
    let redirect = format!("http://{host}/");
    let state = random_string()?;
    let verifier = random_string()?;
    let url = authorization(&client_id, &redirect, scopes, &state, &verifier, expected);
    open::that_detached(url.as_str())
        .map_err(|_| "Cannot open the system browser for Google sign-in.")?;
    let code = wait_for_code(
        listener,
        &host,
        &state,
        Instant::now() + Duration::from_secs(180),
        || store.check(),
    )?;
    let token = tokens(&[
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("code_verifier", &verifier),
        ("redirect_uri", &redirect),
        ("client_id", &client_id),
        ("client_secret", &client_secret),
    ])?;
    let refresh_token = token
        .refresh_token
        .filter(|s| !s.is_empty())
        .ok_or("Google did not grant offline access. Reconnect and approve access.")?;
    // Use Google's authenticated UserInfo endpoint, never an unverified JWT.
    let mut response = google()
        .get("https://openidconnect.googleapis.com/v1/userinfo")
        .header("Authorization", format!("Bearer {}", token.access_token))
        .call()
        .map_err(|_| NETWORK_ERROR)?;
    if !response.status().is_success() {
        return Err(
            "Cannot verify the Google account. Allow email identification and try again.".into(),
        );
    }
    let user = response.body_mut().read_json().map_err(|_| BAD_RESPONSE)?;
    let identity = identity(user, expected, scopes, &token.scope)?;
    if identity.scopes.len() != scopes.len() {
        return Err("Some permissions were declined. Previous settings kept. Reconnect and allow all selected permissions.".into());
    }
    let _lock = KEYRING.lock().map_err(|_| KEYRING_ERROR)?;
    let entry = entry(&identity.id)?;
    store.check()?;
    // An explicit transfer replaces the credential only after fresh consent.
    // It never reads or copies the old account's data or write grants.
    let prior = if transfer && expected.is_none() {
        None
    } else {
        existing(&entry, vault)?
    };
    if !transfer && expected.is_none() && connected(&identity.id) {
        return Err("Account already connected. Choose Reconnect in Account.".into());
    }
    if expected.is_some() && prior.is_none() {
        return Err(RECONNECT.into());
    }
    if prior.is_some_and(|grant| grant.client_id != client_id) {
        return Err(
            "Disconnect the existing Google account before changing its OAuth client.".into(),
        );
    }
    save(
        &entry,
        &Grant {
            vault: vault.to_owned(),
            client_id,
            client_secret,
            refresh_token,
        },
    )?;
    Ok(identity)
}

pub fn access(vault: &str, id: &str) -> Result<String, String> {
    let _lock = KEYRING.lock().map_err(|_| KEYRING_ERROR)?;
    refresh(&entry(id)?, vault, tokens)
}

fn refresh(
    entry: &Entry,
    vault: &str,
    exchange: impl FnOnce(&[(&str, &str)]) -> Result<Tokens, String>,
) -> Result<String, String> {
    let mut grant = existing(entry, vault)?.ok_or(RECONNECT)?;
    let token = exchange(&[
        ("grant_type", "refresh_token"),
        ("refresh_token", &grant.refresh_token),
        ("client_id", &grant.client_id),
        ("client_secret", &grant.client_secret),
    ])?;
    if let Some(rotated) = token.refresh_token.filter(|s| !s.is_empty()) {
        grant.refresh_token = rotated;
        save(entry, &grant)?;
    }
    Ok(token.access_token)
}

fn forget(entry: &Entry, vault: &str, revoke: impl FnOnce(&str) -> bool) -> Result<(), String> {
    let grant =
        match existing(entry, vault) {
            Err(e) if e == OTHER_VAULT => return Err(
                "Disconnected locally. The transferred grant in the other vault was left intact."
                    .into(),
            ),
            Ok(None) => return Ok(()),
            Ok(Some(grant)) => grant,
            Err(e) => return Err(e),
        };
    entry.delete_credential().map_err(|_| KEYRING_ERROR)?;
    if !revoke(&grant.refresh_token) {
        return Err("Disconnected locally. Google could not confirm revocation. Remove the app in your Google Account connections.".into());
    }
    Ok(())
}

pub fn disconnect(vault: &str, id: &str) -> Result<(), String> {
    let _lock = KEYRING.lock().map_err(|_| KEYRING_ERROR)?;
    forget(&entry(id)?, vault, |token| {
        google()
            .post("https://oauth2.googleapis.com/revoke")
            .send_form([("token", token)])
            .is_ok_and(|response| response.status().is_success())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn offline_consent_uses_s256_and_only_requested_permissions() {
        // RFC 7636 Appendix B.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let state = random_string().unwrap();
        assert_eq!(state.len(), 43);
        assert_ne!(state, random_string().unwrap());
        let redirect = "http://127.0.0.1:12345/";
        let url = authorization("test", redirect, &["read"], &state, verifier, Some("123"));
        let query: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(query["redirect_uri"], redirect);
        assert_eq!(query["scope"], "openid email read");
        assert_eq!(query["state"], state);
        assert_eq!(query["access_type"], "offline");
        assert_eq!(query["prompt"], "consent");
        assert_eq!(query["login_hint"], "123");
        assert_eq!(query["code_challenge_method"], "S256");
        assert_eq!(
            query["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert!(!query.contains_key("include_granted_scopes"));
        assert!(!url.as_str().contains(verifier));
        assert!(!query.contains_key("client_secret"));
    }

    #[test]
    fn unrelated_or_ambiguous_callbacks_cannot_complete_or_cancel_consent() {
        for query in [
            "code=A",
            "state=stale&code=A",
            "state=S&state=S&code=A",
            "state=S&code=A&code=B",
            "state=S&code=A&error=denied",
            "error=denied&state=stale",
            "state=S&code=",
        ] {
            let request = format!("GET /?{query} HTTP/1.1\r\nHost: local\r\n\r\n");
            assert!(callback(&request, "local", "S").is_none());
        }
        let denied = "GET /?state=S&error=untrusted HTTP/1.1\r\nHost: local\r\n\r\n";
        assert!(callback(denied, "other", "S").is_none());
        let err = callback(denied, "local", "S").unwrap().unwrap_err();
        assert!(!err.contains("untrusted"));
    }

    #[test]
    fn loopback_accepts_only_the_matching_request_and_does_not_echo_secrets() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let host = listener.local_addr().unwrap().to_string();
        let deadline = Instant::now() + Duration::from_secs(5);
        let browser = std::thread::spawn({
            let host = host.clone();
            move || {
                for (state, status) in [("wrong", "400"), ("valid-state", "200")] {
                    let mut stream = TcpStream::connect(&host).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    write!(
                        stream,
                        "GET /?state={state}&code=abc%2F123 HTTP/1.1\r\nhost: {host}\r\n\r\n"
                    )
                    .unwrap();
                    let mut reply = String::new();
                    stream.read_to_string(&mut reply).unwrap();
                    assert!(reply.starts_with(&format!("HTTP/1.1 {status}")));
                    assert!(reply.contains("Cache-Control: no-store"));
                    assert!(!reply.contains(state) && !reply.contains("abc"));
                }
            }
        });
        let result = wait_for_code(listener, &host, "valid-state", deadline, || Ok(())).unwrap();
        assert_eq!(result, "abc/123");
        browser.join().unwrap();
    }

    #[test]
    fn token_errors_never_expose_response_data() {
        let response = |status, body| {
            ureq::http::Response::builder()
                .status(status)
                .body(ureq::Body::builder().data(body))
                .unwrap()
        };
        let rejected = response(
            400,
            r#"{"error":"invalid_grant","error_description":"SECRET"}"#,
        );
        assert_eq!(token_response(rejected).err().unwrap(), RECONNECT);
        let invalid = response(200, r#"{"access_token":42,"other":"SECRET"}"#);
        assert_eq!(token_response(invalid).err().unwrap(), BAD_RESPONSE);
        let redirect = response(302, r#"{"access_token":"SECRET"}"#);
        assert!(!token_response(redirect).err().unwrap().contains("SECRET"));
    }

    #[test]
    fn identity_checks_subject_email_and_intersects_real_grants() {
        let user = || UserInfo {
            sub: "123".into(),
            email: "a@example.com".into(),
            email_verified: true,
        };
        let scopes = &["mail", "calendar"];
        let accepted = identity(user(), Some("123"), scopes, "openid email mail other").unwrap();
        assert_eq!(accepted.id, "123");
        assert_eq!(accepted.scopes, vec!["mail"]);
        assert!(identity(user(), Some("456"), scopes, "mail").is_err());
        assert!(identity(user(), None, scopes, "mail.write").is_err());
        assert!(identity(
            UserInfo {
                email_verified: false,
                ..user()
            },
            None,
            scopes,
            "mail"
        )
        .is_err());
    }

    fn mock_entry() -> Entry {
        let entry = Entry::new_with_credential(Box::new(keyring::mock::MockCredential::default()));
        save(
            &entry,
            &Grant {
                vault: "first".into(),
                client_id: "client".into(),
                client_secret: "test-secret".into(),
                refresh_token: "before".into(),
            },
        )
        .unwrap();
        entry
    }

    #[test]
    fn refresh_accepts_rotation_without_asking_for_more_permissions() {
        let entry = mock_entry();
        for rotated in [None, Some("after".to_string())] {
            let token = refresh(&entry, "first", |form| {
                assert!(form.contains(&("refresh_token", "before")));
                assert!(form.contains(&("grant_type", "refresh_token")));
                assert!(!form.iter().any(|(key, _)| *key == "scope"));
                Ok(Tokens {
                    access_token: "short-lived".into(),
                    refresh_token: rotated,
                    scope: String::new(),
                })
            })
            .unwrap();
            assert_eq!(token, "short-lived");
            assert!(!entry.get_password().unwrap().contains(&token));
        }
        assert_eq!(
            existing(&entry, "first").unwrap().unwrap().refresh_token,
            "after"
        );
    }

    #[test]
    fn another_vault_cannot_read_refresh_or_revoke_a_grant() {
        let entry = mock_entry();
        assert!(existing(&entry, "second").is_err());
        assert!(refresh(&entry, "second", |_| panic!("sent credentials")).is_err());
        assert!(forget(&entry, "second", |_| panic!("revoked credentials"))
            .unwrap_err()
            .starts_with("Disconnected locally."));
        assert!(existing(&entry, "first").unwrap().is_some());
    }

    #[test]
    fn disconnect_forgets_locally_even_when_offline() {
        let entry = mock_entry();
        let err = forget(&entry, "first", |token| {
            assert_eq!(token, "before");
            assert!(existing(&entry, "first").unwrap().is_none());
            false
        })
        .unwrap_err();
        assert!(err.starts_with("Disconnected locally."));
        assert!(!err.contains("before"));
        forget(&entry, "first", |_| panic!("repeated revocation")).unwrap();
    }
}
