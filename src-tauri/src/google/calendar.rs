//! The native approval layer owns the pinned calendar ID and the original event
//! ETag. Never select a write target by title, or accept one from a proposal.
use super::Api;
use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::form_urlencoded;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    pub title: String,
    pub start: String,
    pub end: String,
    pub link: String,
    #[serde(default)]
    pub free: bool,
}

fn required(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Incomplete Google Calendar response".into())
}

fn instant(value: &str) -> Result<DateTime<Utc>, String> {
    DateTime::parse_from_rfc3339(value)
        .map(|t| t.with_timezone(&Utc))
        .map_err(|_| "Expected an RFC3339 timestamp with a time zone".into())
}

fn interval(start: &str, end: &str) -> Result<(DateTime<Utc>, DateTime<Utc>), String> {
    let (a, b) = (instant(start)?, instant(end)?);
    if b <= a {
        return Err("Calendar interval must end after it starts".into());
    }
    Ok((a, b))
}

fn event_time(value: &Value) -> Result<String, String> {
    if let Some(time) = value.get("dateTime") {
        let time = required(time)?;
        instant(time)?;
        Ok(time.into())
    } else {
        // All-day dates are local calendar dates, with an exclusive end date.
        let date = required(&value["date"])?;
        date.parse::<NaiveDate>()
            .map_err(|_| "Invalid all-day event date")?;
        Ok(date.into())
    }
}

pub fn agenda(api: &dyn Api, now: DateTime<Utc>) -> Result<Vec<Event>, String> {
    let mut query = form_urlencoded::Serializer::new(String::new());
    query
        .append_pair("timeMin", &now.to_rfc3339_opts(SecondsFormat::Secs, true))
        .append_pair(
            "timeMax",
            &(now + Duration::days(7)).to_rfc3339_opts(SecondsFormat::Secs, true),
        )
        .append_pair("singleEvents", "true")
        .append_pair("orderBy", "startTime")
        .append_pair(
            "fields",
            "nextPageToken,items(id,summary,start,end,status,htmlLink,transparency,attendees(self,responseStatus))",
        );
    let base = format!("/calendar/v3/calendars/primary/events?{}", query.finish());
    let mut path = base.clone();
    let mut events = Vec::new();
    let mut seen = std::collections::HashSet::new();
    loop {
        let page = api.request("GET", &path, None, None)?;
        for item in page["items"].as_array().ok_or("Missing calendar events")? {
            if item["status"] == "cancelled"
                || item["attendees"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|a| a["self"] == true && a["responseStatus"] == "declined")
            {
                continue;
            }
            let link = item["htmlLink"].as_str().filter(|s| {
                s.starts_with("https://www.google.com/calendar/event?")
                    || s.starts_with("https://calendar.google.com/calendar/event?")
            });
            events.push(Event {
                id: required(&item["id"])?.into(),
                title: item["summary"].as_str().unwrap_or("(No title)").into(),
                start: event_time(&item["start"])?,
                end: event_time(&item["end"])?,
                link: link.unwrap_or_default().into(),
                free: item["transparency"] == "transparent",
            });
        }
        let Some(token) = page["nextPageToken"].as_str() else {
            return Ok(events);
        };
        if !seen.insert(token.to_owned()) {
            return Err("Repeated calendar results page".into());
        }
        let encoded: String = form_urlencoded::byte_serialize(token.as_bytes()).collect();
        path = format!("{base}&pageToken={encoded}");
    }
}

pub(super) fn secondary(calendar: &str) -> Result<(), String> {
    let name = calendar
        .strip_suffix("@group.calendar.google.com")
        .unwrap_or_default();
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
    {
        return Err("Expected the pinned Cortex secondary calendar".into());
    }
    Ok(())
}

/// Only called on explicit approval. Calendar creation has no client-supplied
/// ID, so a failed request must never be retried automatically.
pub fn create_calendar(api: &dyn Api) -> Result<String, String> {
    let calendar = api.request(
        "POST",
        "/calendar/v3/calendars",
        Some(json!({"summary":"Cortex"})),
        None,
    )?;
    let id = required(&calendar["id"])?;
    secondary(id)?;
    Ok(id.into())
}

/// Query only busy ranges, including recurring and all-day events. Google can
/// return HTTP 200 alongside a per-calendar error. Fail closed for either one.
pub fn busy(
    api: &dyn Api,
    calendar: &str,
    start: &str,
    end: &str,
) -> Result<Vec<(String, String)>, String> {
    secondary(calendar)?;
    let (from, to) = interval(start, end)?;
    let request = json!({
        "timeMin":start, "timeMax":end,
        "items":[{"id":"primary"},{"id":calendar}]
    });
    let result = api.request("POST", "/calendar/v3/freeBusy", Some(request), None)?;
    let mut ranges = Vec::new();
    for key in ["primary", calendar] {
        let entry = &result["calendars"][key];
        if entry
            .get("errors")
            .is_some_and(|errors| errors != &json!([]))
        {
            return Err("Could not verify calendar availability".into());
        }
        for range in entry["busy"]
            .as_array()
            .ok_or("Missing calendar availability")?
        {
            let (a, b) = interval(required(&range["start"])?, required(&range["end"])?)?;
            if a < to && b > from {
                ranges.push((a, b));
            }
        }
    }
    ranges.sort_unstable();
    Ok(ranges
        .into_iter()
        .map(|(a, b)| (a.to_rfc3339(), b.to_rfc3339()))
        .collect())
}

pub fn check_free(api: &dyn Api, calendar: &str, start: &str, end: &str) -> Result<(), String> {
    if !busy(api, calendar, start, end)?.is_empty() {
        return Err("This time conflicts with a calendar event".into());
    }
    Ok(())
}

fn events_path(calendar: &str, id: &str) -> Result<String, String> {
    secondary(calendar)?;
    if !(5..=1024).contains(&id.len())
        || !id.bytes().all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9'))
    {
        return Err("Invalid Cortex event ID".into());
    }
    Ok(format!("/calendar/v3/calendars/{calendar}/events"))
}

fn own_etag<'a>(event: &'a Value, id: &str) -> Result<&'a str, String> {
    let tag = required(&event["etag"])?;
    if event["id"] != id
        || event["extendedProperties"]["private"]["cortexId"] != id
        || event["status"] != "confirmed"
        || event["visibility"] != "private"
        || event["organizer"]["self"] != true
        || event.get("recurrence").is_some()
        || event.get("recurringEventId").is_some()
        || event.get("attendees").is_some_and(|a| a != &json!([]))
        || event["attendeesOmitted"] == true
        || !tag.starts_with('"')
        || !tag.ends_with('"')
        || tag.len() <= 2
    {
        return Err("Cannot verify a private Cortex event".into());
    }
    Ok(tag)
}

pub fn insert(
    api: &dyn Api,
    calendar: &str,
    id: &str,
    title: &str,
    start: &str,
    end: &str,
    now: impl Fn() -> DateTime<Utc>,
) -> Result<String, String> {
    let path = events_path(calendar, id)?;
    let requested = interval(start, end)?;
    if title.trim().is_empty() {
        return Err("Calendar event needs a title".into());
    }

    // Recover a lost insert response before checking for conflicts with the
    // event itself. Never update, replace, or adopt an edited event on retry.
    let lookup = || api.request("GET", &format!("{path}/{id}"), None, None);
    let recover = |event: Value| -> Result<String, String> {
        let tag = own_etag(&event, id)?;
        if event["summary"] != title
            || interval(
                required(&event["start"]["dateTime"])?,
                required(&event["end"]["dateTime"])?,
            )? != requested
            // Creation may have only second precision. Reminder changes do
            // not update the Google event's "updated" timestamp.
            || instant(required(&event["created"])?)?.timestamp()
                != instant(required(&event["updated"])?)?.timestamp()
            || event["reminders"]["useDefault"] != true
            || event["transparency"] == "transparent"
            || event.get("description").is_some()
            || event.get("location").is_some()
            || event.get("attachments").is_some()
        {
            return Err("Calendar event has changed".into());
        }
        Ok(tag.into())
    };
    match lookup() {
        Err(err) if err == "HTTP 404" => {}
        other => return recover(other?),
    }

    // A lost response can be reconciled after the start, but never backfill
    // a missing event once the original time has passed.
    if requested.0 <= now() {
        return Err("Time passed. No matching event found. Check Google Calendar.".into());
    }
    let event = json!({
        "id":id, "summary":title,
        "start":{"dateTime":start}, "end":{"dateTime":end},
        "visibility":"private", "transparency":"opaque", "reminders":{"useDefault":true},
        "extendedProperties":{"private":{"cortexId":id}}
    });
    check_free(api, calendar, start, end)?;
    if requested.0 <= now() {
        return Err("The start time passed while checking availability.".into());
    }
    match api.request(
        "POST",
        &format!("{path}?sendUpdates=none"),
        Some(event),
        None,
    ) {
        Err(err) if err == "HTTP 409" => recover(lookup()?),
        result => Ok(own_etag(&result?, id)?.into()),
    }
}

pub fn prepare_undo(api: &dyn Api, calendar: &str, id: &str, etag: &str) -> Result<bool, String> {
    let path = format!("{}/{id}", events_path(calendar, id)?);
    let event = match api.request("GET", &path, None, None) {
        Err(e) if e == "HTTP 410" || e == "HTTP 404" => return Ok(false),
        other => other?,
    };
    if event["id"] == id && event["status"] == "cancelled" {
        return Ok(false);
    }
    if own_etag(&event, id)? != etag {
        return Err("Calendar event changed since creation. Undo cancelled.".into());
    }
    Ok(true)
}
#[cfg(test)]
fn undo(api: &dyn Api, calendar: &str, id: &str, etag: &str) -> Result<(), String> {
    if prepare_undo(api, calendar, id, etag)? {
        delete_checked(api, calendar, id, etag)?
    }
    Ok(())
}
pub fn delete_checked(api: &dyn Api, calendar: &str, id: &str, etag: &str) -> Result<(), String> {
    let path = format!("{}/{id}", events_path(calendar, id)?);
    // Send the original ETag as If-Match, closing the race after the GET.
    api.request(
        "DELETE",
        &format!("{path}?sendUpdates=none"),
        None,
        Some(etag),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::VecDeque, sync::Mutex};

    const CAL: &str = "c_test@group.calendar.google.com";
    const ID: &str = "abcd1234";
    const ETAG: &str = "\"123\"";
    const START: &str = "2026-03-29T01:30:00+01:00";
    const END: &str = "2026-03-29T03:30:00+02:00";

    #[derive(Default)]
    struct Fake {
        responses: Mutex<VecDeque<Result<Value, String>>>,
        calls: Mutex<Vec<Value>>,
    }

    impl Fake {
        fn new(responses: impl IntoIterator<Item = Result<Value, String>>) -> Self {
            Self {
                responses: Mutex::new(responses.into_iter().collect()),
                ..Default::default()
            }
        }
    }

    impl Api for Fake {
        fn request(
            &self,
            method: &str,
            path: &str,
            body: Option<Value>,
            etag: Option<&str>,
        ) -> Result<Value, String> {
            self.calls
                .lock()
                .unwrap()
                .push(json!([method, path, body, etag]));
            self.responses
                .lock()
                .unwrap()
                .pop_front()
                .expect("unexpected request")
        }
    }

    fn free() -> Value {
        json!({"calendars":{"primary":{"busy":[]}, (CAL):{"busy":[]}}})
    }

    fn own() -> Value {
        json!({
            "id": ID, "etag":ETAG, "summary":"Focus",
            "start":{"dateTime":"2026-03-29T00:30:00Z"},
            "end":{"dateTime":"2026-03-29T01:30:00Z"},
            "created": START, "updated": "2026-03-29T00:30:00.207Z",
            "reminders":{"useDefault":true},
            "organizer":{"self":true},
            "status":"confirmed", "visibility":"private",
            "extendedProperties":{"private":{"cortexId":ID}}
        })
    }

    #[test]
    fn primary_agenda_paginates_and_preserves_local_dates_and_offsets() {
        let api = Fake::new([
            Ok(json!({"nextPageToken":"a&b","items":[
                {"status":"cancelled"},
                {"id":"day","start":{"date":"2026-03-29"},"end":{"date":"2026-03-30"},
                "htmlLink":"https://unrelated.example/"}
            ]})),
            Ok(
                json!({"items":[{"id":"time","summary":"Focus","start":{"dateTime":START},"end":{"dateTime":END}}]}),
            ),
        ]);
        let events = agenda(&api, instant(START).unwrap()).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].start, "2026-03-29");
        assert_eq!(events[0].end, "2026-03-30");
        assert!(events[0].link.is_empty());
        assert_eq!(events[1].start, START);
        assert_eq!(events[1].end, END);
        let calls = api.calls.lock().unwrap();
        let path = calls[0][1].as_str().unwrap();
        assert_eq!(calls[0][0], "GET");
        assert!(path.starts_with("/calendar/v3/calendars/primary/events?"));
        assert!(path.contains("timeMin=2026-03-29T00%3A30%3A00Z"));
        assert!(path.contains("timeMax=2026-04-05T00%3A30%3A00Z"));
        assert!(path.contains("singleEvents=true&orderBy=startTime"));
        assert_eq!(calls[1][1], format!("{path}&pageToken=a%26b"));
    }

    #[test]
    fn calendar_creation_is_explicit_and_never_targets_primary() {
        let api = Fake::new([Ok(json!({"id":CAL}))]);
        assert_eq!(create_calendar(&api).unwrap(), CAL);
        assert_eq!(
            api.calls.lock().unwrap()[0],
            json!(["POST","/calendar/v3/calendars",{"summary":"Cortex"},null])
        );
        for calendar in [
            "primary",
            "example@example.org",
            "../primary@group.calendar.google.com",
        ] {
            assert!(insert(&api, calendar, ID, "Focus", START, END, || {
                DateTime::UNIX_EPOCH
            })
            .is_err());
            assert!(undo(&api, calendar, ID, ETAG).is_err());
        }
        assert!(insert(&api, CAL, "../evt", "Focus", START, END, || {
            DateTime::UNIX_EPOCH
        })
        .is_err());
        assert!(check_free(&api, CAL, END, START).is_err());
        assert!(check_free(&api, CAL, "2026-03-29T01:30:00", END).is_err());
    }

    #[test]
    fn either_calendar_blocks_writes_on_conflict_or_incomplete_availability() {
        for calendar in [CAL, "primary"] {
            for entry in [
                json!({"busy":[{"start":"2026-03-29T01:00:00Z","end":END}]}),
                json!({"busy":[],"errors":[{"reason":"notFound"}]}),
                json!({"busy":[{}]}),
                Value::Null,
            ] {
                let mut reply = free();
                reply["calendars"][calendar] = entry;
                let api = Fake::new([Err("HTTP 404".into()), Ok(reply)]);
                assert!(
                    insert(&api, CAL, ID, "Focus", START, END, || DateTime::UNIX_EPOCH).is_err()
                );
                assert_eq!(api.calls.lock().unwrap().len(), 2);
            }
        }
    }

    #[test]
    fn private_insert_checks_both_calendars_and_allows_touching_intervals() {
        let mut reply = free();
        reply["calendars"]["primary"]["busy"] = json!([{"start":END,"end":"2026-03-29T02:00:00Z"}]);
        let api = Fake::new([Err("HTTP 404".into()), Ok(reply), Ok(own())]);
        assert_eq!(
            insert(&api, CAL, ID, "Focus", START, END, || DateTime::UNIX_EPOCH).unwrap(),
            ETAG
        );
        let calls = api.calls.lock().unwrap();
        assert_eq!(
            calls[1],
            json!(["POST","/calendar/v3/freeBusy",
            {"items":[{"id":"primary"},{"id":CAL}],"timeMin":START,"timeMax":END},null])
        );
        assert_eq!(
            calls[2][1],
            format!("/calendar/v3/calendars/{CAL}/events?sendUpdates=none")
        );
        let payload = &calls[2][2];
        assert_eq!(payload["id"], ID);
        assert_eq!(payload["visibility"], "private");
        assert_eq!(payload["extendedProperties"]["private"]["cortexId"], ID);
        assert!(payload.get("attendees").is_none());
    }

    #[test]
    fn elapsed_plan_can_be_recovered_but_never_inserted() {
        let now = instant(END).unwrap();
        let found = Fake::new([Ok(own())]);
        assert_eq!(
            insert(&found, CAL, ID, "Focus", START, END, || now).unwrap(),
            ETAG
        );
        let missing = Fake::new([Err("HTTP 404".into())]);
        assert!(insert(&missing, CAL, ID, "Focus", START, END, || now).is_err());
        for api in [found, missing] {
            let calls = api.calls.lock().unwrap();
            assert_eq!(calls.len(), 1);
            assert_eq!(calls[0][0], "GET");
        }
    }
    #[test]
    fn retries_recover_only_unchanged_owned_events() {
        let api = Fake::new([Ok(own())]);
        assert_eq!(
            insert(&api, CAL, ID, "Focus", START, END, || DateTime::UNIX_EPOCH).unwrap(),
            ETAG
        );
        let api = Fake::new([
            Err("HTTP 404".into()),
            Ok(free()),
            Err("HTTP 409".into()),
            Ok(own()),
        ]);
        assert_eq!(
            insert(&api, CAL, ID, "Focus", START, END, || DateTime::UNIX_EPOCH).unwrap(),
            ETAG
        );
        for key in [
            "summary",
            "updated",
            "extendedProperties",
            "start",
            "reminders",
        ] {
            let mut changed = own();
            changed[key] = json!("edited");
            let api = Fake::new([Ok(changed)]);
            assert!(insert(&api, CAL, ID, "Focus", START, END, || DateTime::UNIX_EPOCH).is_err());
        }
    }

    #[test]
    fn undo_requires_ownership_no_guests_and_the_original_etag_at_delete_time() {
        for (key, value) in [
            ("etag", json!("\"456\"")),
            ("extendedProperties", Value::Null),
            ("attendees", json!([{}])),
        ] {
            let mut changed = own();
            changed[key] = value;
            let api = Fake::new([Ok(changed)]);
            assert!(undo(&api, CAL, ID, ETAG).is_err());
        }
        let api = Fake::new([Ok(own()), Err("HTTP 412".into())]);
        assert_eq!(undo(&api, CAL, ID, ETAG).unwrap_err(), "HTTP 412");
        assert_eq!(
            api.calls.lock().unwrap()[1],
            json!([
                "DELETE",
                format!("/calendar/v3/calendars/{CAL}/events/{ID}?sendUpdates=none"),
                null,
                ETAG
            ])
        );
        let api = Fake::new([Ok(own()), Ok(Value::Null)]);
        undo(&api, CAL, ID, ETAG).unwrap();
    }
}
