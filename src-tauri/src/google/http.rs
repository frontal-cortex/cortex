use super::*;
pub struct Http<'a> {
    store: &'a Store<'a>,
    token: String,
    grant: Permissions,
    calendar: String,
    agent: ureq::Agent,
}
impl<'a> Http<'a> {
    pub fn new(store: &'a Store<'a>, id: &str, a: &Account) -> Res<Self> {
        store.check()?;
        Ok(Self {
            store,
            token: auth::access(&store.id, id)?,
            grant: a.grant,
            calendar: a.calendar.clone(),
            agent: ureq::Agent::config_builder()
                .max_redirects(0)
                .proxy(None)
                .timeout_global(Some(std::time::Duration::from_secs(25)))
                .http_status_as_error(false)
                .build()
                .into(),
        })
    }
}
fn allowed(g: Permissions, cal: &str, method: &str, path: &str, etag: Option<&str>) -> bool {
    if path.contains("..") || path.contains(['#', '\\']) {
        return false;
    }
    let base = path.split('?').next().unwrap_or("");
    if let Some(mail) = base.strip_prefix("/gmail/v1/users/me/") {
        let valid = |id: &str| {
            !id.is_empty()
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        };
        return g.mail
            && match (method, mail.split('/').collect::<Vec<_>>().as_slice()) {
                ("GET", ["profile" | "threads" | "history" | "labels"]) => true,
                ("GET", ["threads", id]) => valid(id),
                ("POST", ["labels"]) => g.modify,
                ("POST", ["messages", id, "modify"]) => g.modify && valid(id),
                _ => false,
            };
    }
    if base == "/calendar/v3/calendars/primary/events" {
        return g.agenda && method == "GET";
    }
    if !g.write {
        return false;
    }
    if base == "/calendar/v3/calendars" {
        return cal.is_empty() && method == "POST";
    }
    if !cal.ends_with("@group.calendar.google.com") {
        return false;
    }
    if base == "/calendar/v3/freeBusy" {
        return method == "POST";
    }
    if method == "GET" && path == format!("/calendar/v3/calendars/{cal}?fields=id") {
        return calendar::secondary(cal).is_ok();
    }
    let events = format!("/calendar/v3/calendars/{cal}/events");
    if method == "POST" {
        return path == format!("{events}?sendUpdates=none");
    }
    base.strip_prefix(&format!("{events}/")).is_some_and(|id| {
        id.len() >= 5
            && id.bytes().all(|b| b.is_ascii_hexdigit())
            && (method == "GET"
                || method == "DELETE" && etag.is_some() && path.ends_with("?sendUpdates=none"))
    })
}
impl Api for Http<'_> {
    fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        etag: Option<&str>,
    ) -> Res<Value> {
        if !allowed(self.grant, &self.calendar, method, path, etag) {
            return Err("Google operation outside the granted permissions.".into());
        }
        let host = if path.starts_with("/gmail/") {
            "gmail.googleapis.com"
        } else {
            "www.googleapis.com"
        };
        let url = format!("https://{host}{path}");
        let auth = format!("Bearer {}", self.token);
        self.store.check()?;
        let response = match method {
            "GET" => self.agent.get(url).header("Authorization", auth).call(),
            "POST" => self
                .agent
                .post(url)
                .header("Authorization", auth)
                .send_json(body.ok_or("Missing body")?),
            "DELETE" => self
                .agent
                .delete(url)
                .header("Authorization", auth)
                .header("If-Match", etag.ok_or("Missing revision")?)
                .call(),
            _ => return Err("Unsupported Google operation".into()),
        }
        .map_err(|_| "Could not reach Google. Check your connection and any pending changes.")?;
        decode(response)
    }
}
pub(super) const QUOTA: &str = "Google quota reached. Cortex will back off and retry.";
fn decode(mut response: ureq::http::Response<ureq::Body>) -> Res<Value> {
    let code = response.status().as_u16();
    match code {
        204 => Ok(Value::Null),
        200..=299 => response
            .body_mut()
            .with_config()
            .limit(16 * 1024 * 1024)
            .read_to_vec()
            .map_err(|e| match e {
                ureq::Error::BodyExceedsLimit(_) => {
                    "Invalid or oversized Google response.".to_string()
                }
                _ => "Interrupted Google response. The scan will retry.".to_string(),
            })
            .and_then(|bytes| {
                serde_json::from_slice(&bytes)
                    .map_err(|_| "Incomplete Google response. The scan will retry.".into())
            }),
        401 => Err("Google access expired. Reconnect in Account.".into()),
        403 => {
            let v = response
                .body_mut()
                .with_config()
                .limit(65536)
                .read_json::<Value>()
                .unwrap_or_default();
            if v["error"]["status"] == "RESOURCE_EXHAUSTED"
                || v["error"]["errors"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|e| {
                        matches!(
                            e["reason"].as_str(),
                            Some(
                                "rateLimitExceeded"
                                    | "userRateLimitExceeded"
                                    | "dailyLimitExceeded"
                                    | "quotaExceeded"
                            )
                        )
                    })
            {
                Err(QUOTA.into())
            } else {
                Err(
                    "Google refused access. Check enabled APIs, scopes and administrator policies."
                        .into(),
                )
            }
        }
        429 => Err(QUOTA.into()),
        _ => Err(format!("HTTP {code}")),
    }
}
#[test]
fn response_codes_preserve_preconditions_and_quota() {
    let result = |code, body| {
        decode(
            ureq::http::Response::builder()
                .status(code)
                .body(ureq::Body::builder().data(body))
                .unwrap(),
        )
        .unwrap_err()
    };
    assert_eq!(result(412, "private"), "HTTP 412");
    assert_eq!(
        result(
            403,
            r#"{"error":{"errors":[{"reason":"userRateLimitExceeded"}]}}"#
        ),
        QUOTA
    );
    assert_ne!(result(403, "private"), QUOTA);
    assert_eq!(result(429, "private"), QUOTA);
    assert!(result(200, "{").starts_with("Incomplete"));
}
#[test]
fn no_send_trash_or_foreign_calendar() {
    let mut p = Permissions {
        mail: true,
        agenda: true,
        modify: true,
        write: true,
    };
    let c = "id@group.calendar.google.com";
    for path in [
        "messages/send",
        "messages/batchModify",
        "drafts",
        "drafts/send",
        "messages/x/trash",
        "messages/x%2fsend/modify",
        "messages/x/delete",
    ] {
        assert!(!allowed(
            p,
            c,
            "POST",
            &format!("/gmail/v1/users/me/{path}"),
            None
        ))
    }
    assert!(!allowed(
        p,
        c,
        "POST",
        "/calendar/v3/calendars/primary/events?sendUpdates=none",
        None
    ));
    assert!(!allowed(
        p,
        c,
        "DELETE",
        "/calendar/v3/calendars/id@group.calendar.google.com/events/a1234?sendUpdates=none",
        None
    ));
    let probe = format!("/calendar/v3/calendars/{c}?fields=id");
    assert!(allowed(p, c, "GET", &probe, None));
    assert!(!allowed(
        p,
        "other@group.calendar.google.com",
        "GET",
        &probe,
        None
    ));
    assert!(!allowed(p, c, "DELETE", &probe, None));
    let modify = "/gmail/v1/users/me/messages/a1234/modify";
    assert!(allowed(p, c, "POST", modify, None));
    p.modify = false;
    assert!(!allowed(p, c, "POST", modify, None))
}
