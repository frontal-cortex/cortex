//! The calendar of the whole vault: what belongs to each day of a span.
//! See `cortex_core::calendar` for what puts a thing on a day.
use crate::ctx::AppCtx;
use chrono::NaiveDate;
use cortex_core::{calendar, error::Result, intelligence};

#[derive(serde::Deserialize)]
pub struct Request {
    from: NaiveDate,
    to: NaiveDate,
    /// The viewer's own date, which open tasks are read at. Without it no
    /// tasks are added; notes and rows do not depend on it.
    today: Option<NaiveDate>,
}

pub fn read(ctx: &AppCtx, request: Request) -> Result<calendar::Calendar> {
    let root = ctx.vault_path()?;
    // The briefing has its own scope file and can refuse to read. A calendar
    // without tasks is still a calendar, so that is not this command's failure.
    let tasks = request
        .today
        .and_then(|today| intelligence::brief_while(&root, today, || true).ok())
        .map(|brief| {
            brief
                .queue
                .iter()
                .chain(&brief.upcoming)
                .chain(&brief.remaining)
                .filter_map(|item| item.date.map(|on| (item.path.clone(), item.title.clone(), on)))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    calendar::read(&root, request.from, request.to, &tasks)
}
