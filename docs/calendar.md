# The calendar

One screen for everything in the vault that belongs to a day. A measurement
logged on the 27th, an apartment issue found that day, a visit booked for the
3rd, a task due on the 30th and each day's journal note all sit on their days,
whichever collection or folder they live in. Nothing is written to make this
work, and nothing needs setting up: the calendar reads the dates your notes
and rows already carry.

Open it from **Calendar** at the foot of the sidebar, from the command palette
(*Calendar*), from Home → More → Tools & settings, or with `Ctrl+Shift+D`
(`⌘⇧D` on a Mac; rebindable like any shortcut). In a browser served by
`cortex serve` its address is `/#calendar`.

## What puts a thing on a day

- **It was logged that day**: its `created` date. A collection's row says
  "Logged", a loose note "Created".
- **A date written on it names that day**: any other property that holds a
  date. The property's own name is the label, so `visit_on` reads "Visit on",
  `date` reads "Date" and `due` reads "Due". A range property (`start` and
  `end`) is on every day it covers.
- **It is that day's journal note**: a file named for the date in a folder
  called `journal`, or in someone's own folder inside it. The sidebar leaves
  these notes out of its tree, since this is where they are found.
- **It is an open task dated to that day** in the daily briefing.

One thing is on one day once, with every reason it is there: an issue found
and logged on the 27th shows there as "Logged · Found on". Templates, the
trash and a collection's own page are never on a day. The rules live in
`crates/cortex-core/src/calendar.rs`; the screen only lays the answer out.

## The screen

- **The month.** Weeks start on Monday, as everywhere in the app. Each day
  lists what is on it, one line each, tinted in its group's colour; when a
  day holds more than its cell has room for, the last line is "+N more".
  Today is marked with the accent disc, and the days of the neighbouring
  months that fill the first and last weeks are shown faded.
- **A row titled with its own date.** A tracker's rows and the journal's
  notes are usually titled `2026-12-27`, which says nothing inside the cell
  for the 27th. Such a thing goes by what it is filed under instead
  ("Muscle Tracker", "Journal"); in the day's list it reads "This day's
  entry". Titled for another day than the one it is shown on, it says which
  ("Muscle Tracker · 23 Dec").
- **The chosen day.** Click a day, or move to it with the keyboard, and the
  pane on the right lists everything on it under what each is filed under,
  with why it is there beneath its title. In a narrow window the list sits
  under the grid.
- **Groups.** The chips above the grid are the legend: one per collection,
  plus Journal, Notes and Tasks, each with its colour and how many things it
  has in view. Click one to hide that group, and again to bring it back.
- **Opening.** Click a thing (in a cell or in the day's list) to open it as
  the page. Back returns to the calendar on the same month and day. A
  collection's row can also open to the side, beside the calendar, with the
  button on its line or `p`.

The calendar reads the vault again whenever something changes: a note saved,
a row added, an agent or a sync writing files.

## Keys

| Key | Does |
|---|---|
| `←` `→` `↑` `↓` (or `h` `l` `k` `j`) | Move the chosen day by a day or a week |
| `Home` / `End` | First / last day of the week |
| `Page Up` / `Page Down` | The same day a month earlier / later |
| `t` | Today |
| `Enter` | Into the day's list; `Enter` on a thing opens it |
| `↑` `↓` in the list | Move between the day's things |
| `p` in the list | Open a row to the side |
| `Escape` in the list | Back to the day |

## For developers

`commands.readCalendar(from, to, today)` is the one call; the screen asks for
the days its grid shows. `src/lib/vaultCalendar.ts` holds the arithmetic and
the wording (which days a grid shows, where a key moves the day, grouping,
what fits in a cell, what a date-titled row is called) and is tested in
`vaultCalendar.test.ts`. `src/components/Shell/VaultCalendarView.tsx` draws
it. The calendar is an entry in the navigation history
(`CALENDAR_PLACE` in `src/hooks/useNavHistory.ts`), which is what makes Back
return to it; Shell keeps its month, chosen day and hidden groups.
