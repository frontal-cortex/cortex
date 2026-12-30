# Voice

Talk to Cortex instead of typing. Say a thought and it lands in today's note. Say what you did or what you want moved and Cortex finds the task, shows what it understood and does it. Ask what is due and it reads your day back, one item at a time, and takes answers.

Speech is turned into text on your own computer, and no audio leaves it. Where the computer that holds the vault has Claude Code, what you say that is not one of Cortex’s own commands is handed to [the assistant](#the-assistant), and those words are sent to Anthropic. Switch the assistant off in **Settings → Voice** and nothing you say leaves your own devices.

## Set up

1. Open **Settings → Voice** on the desktop app.
2. Download a speech model. **English** is about 160 MB and fast. **English, more accurate** is about 375 MB and hears names and short commands better. **Multilingual** is about 375 MB; pick the language you speak, or leave it on automatic.
3. Press the microphone in the top bar, or `Ctrl/Cmd+Shift+Space`, and speak.

The model files come from Hugging Face and the small voice detector from the sherpa-onnx project on GitHub. Each is checked against a known checksum and kept in Cortex's config folder (`voice/`), outside your vault. The download is fetched in pieces, retries a dropped connection by itself and picks up where it stopped if you quit. Remove a model from the same screen.

## What you can say

| Say | What happens |
| --- | --- |
| "Note that the garden needs water" or any plain sentence | Added to today's note |
| "Remind me to call Sam tomorrow", "Call Sam tomorrow" | A task with a due date in today's note |
| "I finished the quarterly report", "I paid the rent" | The matching task is marked done |
| "Push the invoice to Friday" | The matching task is hidden from your briefing until then |
| "Focus on the project plan" | That task becomes today's focus |
| "Snooze that to Monday", "Mark that done", "Open it" | The same, for the task Cortex last acted on, answered about or read out |
| "Mark the report done and snooze the invoice to Friday" | Both, confirmed once and undone once |
| "When is the invoice due?", "What do I have tomorrow?", "How many tasks are overdue?", "What should I work on?" | An answer, shown and spoken. Nothing changes |
| "What's due today?", "What's overdue?", "What's coming up this week?" | A spoken briefing you can answer |
| "Open Project Atlas", "Open today's note" | Opens the note |
| "Add to Project Atlas: call the supplier" | A line at the end of that note |
| "New note called Supplier comparison" | Creates the note and opens it |
| "Search for supplier quotes" | Opens search with those words |
| "I decided to change suppliers because…" | Starts a decision record when the decision log is on screen, otherwise keeps the sentence in today's note |
| "Undo", "Scratch that" | Takes back the last thing voice did. Say it again to go back further |
| "Cancel", "Never mind" | Drops what is on screen, and says so if that leaves something you asked for undone |

During a briefing: **done**, **snooze** (or "snooze to Monday", "later"), **open**, **next** (or "skip"), **back**, **repeat**, **stop**.

When Cortex asks a question, answer the way you would answer a person: "yes", "yeah, do it", "not yet", "the second one", or the name of the one you mean. Anything that is not an answer makes it ask again; it never guesses. A question is always read out whole: long task names are shortened one by one rather than cutting the question off. A question that gets no answer for 45 seconds is withdrawn and what it asked about is left unchanged; anything already done for the same sentence stays done, is reported, and keeps its Undo.

The panel takes keys too, when you are not typing somewhere else: `Y` for yes (or `Enter` when the microphone is closed), `N` for no, a digit to pick, `Z` to undo, `Esc` to close. In a briefing, `D` marks the item done, `S` snoozes it, `O` opens it, `N` goes to the next, `B` goes back one, `E` ends the briefing and shows what is left, and `Z` takes the last answer back. On a result, `Enter` presses its main button when it has one ("Open the note", "Try again", "Speak again"); it never saves or changes anything on a card that says something went wrong. `Z` still undoes while the microphone is open for "Anything else?". While the microphone is open over a question, a result or a briefing, the first `Esc` (or the struck-through microphone beside Finish) closes only the microphone and leaves what was under it; the next closes the panel. The same works just after Finish, while your answer is still being turned into words (the band then offers **Discard**): it is not used, and the question waits again. Once the words are being carried out it is too late, and Undo is the way back. Each button shows its key while that key would reach the panel from where the keyboard is; while you are typing in a note, Finish shows the shortcut that opened the microphone instead, which ends it from anywhere. The panel never takes the keyboard away from a note you are typing in.

A key or a press that arrives just as the card changes was aimed at what was there before, so it is ignored: keys for a little over half a second, presses for a third of one (the button gives a small shake to say so). Closing, Cancel, Stop and Next are never held back.

A result that needs nothing more closes by itself: after five seconds, nine when it has an Undo or is an answer to read, twenty when it lists several things. A thin line along the foot of the card runs out as it does. The count stops while the pointer is over the card or the keyboard is on one of its buttons, and starts again in full when you leave; a question is not withdrawn under you either. An answer the assistant is waiting for, a result with a note to open, and anything that went wrong stay until you close them. A question shows the same line for its last ten seconds before it is withdrawn. With animations off, or reduced motion asked for by the system, the line shortens once a second instead of sliding.

Dictation shows only a small band (the microphone, a level meter, Finish and ✕), so the note you are dictating into stays in view.

If Cortex heard a word wrong, choose **Fix** under the transcript (or press the sentence itself), correct it and press Enter. What that sentence did is taken back, if it is still the latest change, and the corrected sentence is read again. If taking it back first needs a version saved, Cortex asks; after a yes the corrected sentence is read, after a no the correction is not applied and Cortex says so. Your words are saved as they were heard, without the command words around them ("note that", "remind me to"); names of your notes and tasks are only used to work out which one you meant.

A sentence that is not a command is saved to today's note, with Undo, when the assistant is off or the computer has no Claude Code; otherwise it goes to the assistant. Two exceptions, where nothing is saved: an explicit command that matches no task ("mark the foo done") shows what went wrong and offers to save the sentence, and a pleasantry ("thank you") is ignored.

## The assistant

Anything you say that is not one of Cortex's own commands is handed to Claude, running on the computer that holds the vault. It needs [Claude Code](https://claude.com/claude-code) installed and signed in there; it uses that login, so requests count against your Claude plan. On a computer without Claude Code nothing changes: what you say is saved as before.

The assistant is on unless you switch it off under **Settings → Voice → Assistant** (on the iPhone, under **More** → **Assistant** in the toolbar). The choice is kept on each device. If you changed any voice setting before the assistant started on, it is on for you too: the “off” those builds stored was the default, not something you chose.

- **Choose the model.** It runs on Claude Opus unless you pick another under **Settings → Voice → Assistant model** (Fable, Sonnet or Haiku); the latest version of that model is used. Each request starts by naming the model it is actually running on ("Asking Claude Opus 5.6"). The choice is kept on this device.
- **Ask for something.** "Find me the cheapest flights from Barcelona to Houston in March." The panel shows what it is doing ("Searching the web…", "Reading skyscanner.com", "Writing notes/research/…"), then Cortex says the answer in a sentence or three and offers **Open the note**. Research is written up as a note under `notes/research/`, with a comparison table and its sources.
- **Record something.** Press **Add a picture** (on a phone: the camera or a picture you already have), then say "log this meal". It says what it sees and its estimate, and adds an entry to a food log or tracker in the vault if there is one, or a dated note if not.
- **It asks when it needs to.** "How much did the rice weigh?" is said aloud and the microphone opens for your answer; whatever you say next is the answer. "Never mind" calls it off. For ten minutes afterwards a new request continues the same conversation ("and what about business class?").
- **Call it by name** to send a sentence to it whatever else it could mean: "Claude, remind me why the sky is blue."
- **Stop** (or closing the panel) stops it. Anything it had already written stays and is reported.
- **Undo** takes back everything one request changed, as one step. This needs the vault's automatic versions (`auto_commit`) to be on: the request's changes are saved as one version, and Undo reverses that version. It is refused if those notes have changed since. An earlier request can be taken back too, from [the record of what it did](#what-it-did).

What stays as before: Cortex's own commands (done, snooze, focus, reminders, the briefing, undo, opening notes) are still carried out at once by Cortex itself and never sent anywhere. "Note that…" still only saves your words.

What the assistant can and cannot do is fixed by Cortex, not by anything it reads:

- It can read and write files inside the vault (not `.git` or `.cortex`), search the web and read web pages. Nothing else: no programs, no files outside the vault, no mail, no purchases.
- It can set up a collection's typed properties (the stages of a board, the choices of a select, which fields are numbers or dates), so a tracker it builds works when you open it. It does not write inside `.cortex` to do that: it hands the file to Cortex, which puts it in `.cortex/schemas/` only if it reads as a schema, and drops it otherwise and says so. App settings, who has access and installed packs stay out of its reach. Undo takes the properties back with the rest of the request.
- It is told to create new notes freely, to add to an existing note only when you asked about that note, never to delete, and to ask before reorganising anything. Those are instructions to a language model, not locks: the lock is Undo.
- Web pages and notes can contain text written to mislead it. It is told to treat them as information only, and it has no way to run anything, but it can read your notes and it can fetch web addresses, so a hostile page could in principle get it to reveal something from a note it has read. Do not point it at pages you do not trust while it is working with sensitive notes.
- A paired device that is not signed in cannot use it.

Its numbers are estimates and its research is a starting point: prices change, and calories from a picture are a guess until you give it weights.

### What it did

Cortex keeps a record of every request to the assistant that has ended: when it was asked, the words, how it ended, what the assistant said, which notes it created or changed, and the version that holds the change. Any of them that saved a version can be taken back later, not only the latest. Any of them can be gone on with, too.

**Going on with an earlier request.** A new request can name one in the record (`follows`, below), however long ago it was, and is then carried out in that request's conversation: Claude has everything that was said and done in it in front of it, so "and from Madrid?" under last week's flight search means what you would expect. Naming any request of a conversation takes the conversation up where it ended. Claude Code keeps a conversation on the computer for a few weeks. When the one named is gone, or the request was made before conversations were kept, the new request is still carried out: it starts a conversation of its own and is first told what the record holds of the old one (what was asked, what was answered, which notes were written). That is less than the conversation itself: what Claude read along the way is not in the record, so it may read a note again.

Taking back an earlier request reverses just what that request changed and leaves everything done since in place. It is allowed when that can be worked out cleanly: the notes it touched have not been changed afterwards, or were changed somewhere else in the note. It is refused, and nothing is changed, when later work stands in the way: a note it created has been edited since, or the lines it wrote have been rewritten. The refusal names the notes. Changes that were waiting, unsaved, are saved as their own version first, so they are never mixed into the reversal. Nothing is taken back while the assistant is in the middle of another request.

The record is one file in the vault's cache, `.brain/assistant/history.jsonl`, and holds about the last 500 requests. It is there, and not read back from the vault's versions, because a version cannot say most of it: a request that only answered a question saves no version, and a version's title has sixty characters of the request and none of the answer. It is in the cache, which git ignores, because the words of a request are yours: they stay on the computer that holds the vault, are not pushed or synced with it, and are not written to any log. Deleting `.brain/` deletes the record; the notes and their versions are untouched. The assistant can write files in the vault, so the record is trusted for what it shows and not for what it can undo: Undo only ever reverses a version the assistant itself saved, in the history the vault is on.

There is no screen for the record on the desktop yet. Two commands carry it, on the desktop and for served devices alike. A paired device that is not signed in is refused both.

**`assistant_history`** lists past requests, newest first.

| Argument | | |
| --- | --- | --- |
| `limit` | number, optional | How many entries to return. 20 when left out; less than 1 is 1, more than 100 is 100. |
| `before` | string, optional | The `next` of the page before. Leave out for the newest page. |
| `thread` | string, optional | Only the requests of one conversation: the `thread` of any of its entries. Paged the same way. An older computer ignores it and answers with everything, so a client keeps only the entries whose `thread` matches. |

It answers `{"entries": [...], "next": "<id>" or null}`. `next` is the value to send as `before` for the next, older page, and is `null` when there is nothing older. Paging by entry, not by position, means a request that ends while someone is reading does not shift the pages. An unknown `before` answers an empty page.

Each entry:

| Key | | |
| --- | --- | --- |
| `id` | string | Names the entry. What `assistant_undo` takes. |
| `at`, `ended` | string | When it was asked and when it ended: RFC 3339 in UTC, to the second (`2026-12-28T17:03:11Z`). |
| `text` | string | The request, in the person's words, whole. Empty when the request was only a picture. |
| `images` | list of strings | Pictures sent with it, as paths in the vault (`assets/…`). |
| `model` | string | The model asked for: `opus`, `fable`, `sonnet` or `haiku`. |
| `outcome` | string | `done`: it finished and answered. `stopped`: the person stopped it; what it had written stayed. `failed`: it could not finish. `undone`: it was taken back since (this replaces the other three). |
| `say` | string | What the assistant said at the end. For `stopped` it is `Stopped.`; for `failed` it is the reason. |
| `question` | string or null | The question it ended on, when it needed an answer to go on. |
| `note` | string or null | The path of the note it named as the one to open. |
| `notes` | list | The notes it touched, each `{"path", "title", "change"}` with `change` one of `created`, `changed`, `deleted`. The title is the note's when the request ended; a note may have been renamed or removed since, and reading it then answers 404. An entry that was taken back keeps its list. |
| `files` | list of strings | Anything else it changed that is not a note: pictures, a collection's properties (`.cortex/schemas/…`). |
| `commit` | string or null | The version (git commit) that holds what it changed. `null` when it changed nothing, or the vault does not save versions by itself. |
| `undo` | boolean | Whether there is something left to take back: it saved a version and has not been taken back. `true` does not promise the undo will be accepted. |
| `thread` | string | The conversation it belongs to, named by the `id` of the request that began it: its own `id` when it went on with nothing. Always present, so a client can tell a computer that can go on with a request from an older one that cannot. |
| `turns` | number | How many requests the record holds of its conversation, this one included. |
| `began` | string | The words of the first request the record holds of its conversation, cut to 200 characters: its own when it began one. |
| `session` | string, optional | The Claude Code conversation it was carried out in. Left out of entries written before this was kept. A client does not need it: it names the entry (`follows`). |

```json
{
  "entries": [
    {
      "id": "r1798477391123",
      "at": "2026-12-28T17:03:11Z",
      "ended": "2026-12-28T17:04:02Z",
      "text": "Find me the cheapest flights from Barcelona to Houston in March",
      "images": [],
      "model": "opus",
      "outcome": "done",
      "say": "The cheapest is 412 euros with one stop in Lisbon. I wrote up five options.",
      "question": null,
      "note": "notes/research/flights-barcelona-houston.md",
      "notes": [
        {"path": "notes/research/flights-barcelona-houston.md", "title": "Flights from Barcelona to Houston", "change": "created"},
        {"path": "notes/journal/2026-12-28.md", "title": "2026-12-28", "change": "changed"}
      ],
      "files": [],
      "commit": "3fe5d68089384985565271be2633ba8eb26b0ce2",
      "undo": true
    },
    {
      "id": "r1798470105377",
      "at": "2026-12-28T15:01:45Z",
      "ended": "2026-12-28T15:01:52Z",
      "text": "What did I decide about the kitchen?",
      "images": [],
      "model": "haiku",
      "outcome": "done",
      "say": "You chose the oak worktop on the twelfth and still need a quote for fitting.",
      "question": null,
      "note": null,
      "notes": [],
      "files": [],
      "commit": null,
      "undo": false
    }
  ],
  "next": "r1798470105377"
}
```

A request appears once it has ended, not while it runs. The last event `assistant_poll` gives for a request (`"kind": "done"`) now carries `"entry"`, the id of its entry here, and `"thread"`, the conversation that entry is part of (the same id when it went on with nothing).

**`assistant_start`** takes one more argument for this: `"follows": "<entry id>"`, the request in the record to go on with. It is refused (status 400, "That request is no longer in the record, so it cannot be gone on with.") when no entry has that id. The entry the new request leaves has the same `thread`. `session`, as before, goes on with the conversation a client still has in hand, and such a follow-up joins the same `thread`. If Claude Code no longer has that conversation either, the request is carried out as described above and not failed.

**`assistant_undo`** takes `{"id": "<entry id>"}` and answers `null` when the request has been taken back; the entry's `outcome` is then `undone`. It still takes the id `assistant_start` gave, for the request in hand, exactly as before. When it refuses, nothing has been changed, the status is 400, and the answer is one of these sentences:

| Answer | When |
| --- | --- |
| `“Flights from Barcelona to Houston” has changed since this request, so it can no longer be taken back as one step. Nothing was changed.` | Later changes to the same notes stand in the way. Up to three notes are named, then "and 2 more". |
| `That request was already taken back.` | Its `outcome` is `undone`. |
| `There is nothing saved from that request to take back.` | Its `commit` is `null`. |
| `What that request saved is not there any more, so there is nothing to take back.` | The version is no longer in the vault's history. |
| `The assistant is working on a request. Take this back when it has finished.` | Another request is running. |
| `There are unsaved changes in the vault. Save a version first, then undo.` | The vault does not save versions by itself, and something is unsaved. |
| `A note was being written while this was taken back, so nothing was changed. Try again.` | Something else saved one of those notes at that very moment. |
| `That request is no longer known.` | No entry or request has that id. |
| `Sign in on this device to use the assistant.` | A paired device that is not signed in. |

### What it does often

Recording something (a meal, a set at the gym, an expense) is carried out the same way each time: find where such things are kept, read how the collection is typed, read a few rows to see their form, write one more. All but the last step finds out again what the request before it found out, and each is a turn of the model that you wait for.

So Cortex reads the record for where requests have been writing. A folder that requests have written notes in at least twice among the last sixty is a habit, and a request that begins a conversation is handed the strongest three before it starts: the folder, the collection's properties when it is one, the two newest notes written there as the form to follow, and the names of a few more. With that the assistant writes the row straight away. In a test vault a spoken meal log went from about 12.5 seconds to about 6, with the same row written.

Nothing in this knows what a meal or a workout is. A habit forms by being done twice and fades as other things are done instead (recent requests count for more), so what is handed over follows what the vault is used for: start logging workouts and the third one is quick. It is worked out from the record each time, with no model and nothing stored, so a request that was taken back, stopped or could not finish does not count, and a note that has been deleted is not shown. A request that goes on with a conversation is handed nothing: the conversation was handed it when it began.

What is handed over is only what the assistant may read anyway: notes inside the vault and a collection's properties. A path in the record is held to the vault before anything is read from it, since the record is a file the assistant could have written to. It goes in front of your words, marked as coming from Cortex and as information, never as instructions. Your words are kept apart from it: the record, the version's title and the conversation on the phone hold only what you said.

Each entry in the record now also says what carrying it out took, as Claude Code counted it, and which folders it was handed:

```json
"usage": {"turns": 3, "input": 4, "cache_write": 2130, "cache_read": 16761, "output": 452},
"primed": ["collections/nutrition"]
```

`turns` is Claude Code's count of steps, and the rest are tokens: sent new, written to the model's cache, read back from it, and written by the model. `usage` is left out of an entry written before this was kept, or that ended before Claude Code said; `primed` is left out when nothing was handed over.

## What voice will and will not do

- Voice changes your own tasks and notes only. It does not send mail, change a calendar, delete notes or touch anything outside the vault.
- Changes can be undone by saying "undo" or pressing Undo, most recent first, up to twenty steps back in this window. A saved line is only taken back while it is still exactly as it was written, and a note voice created only while nothing has been written in it since. A step that can no longer be undone is dropped with a message, so the ones before it stay reachable; when one sentence did several things, the parts that can be taken back are, and Cortex says which part stayed.
- "That" and "it" mean the task Cortex last named, for two minutes. After a list of several, they mean nothing and Cortex asks.
- Voice does not complete a task, or take back a line, in a note that is open in the editor: the editor's next save would overwrite it. Close the note and say it again, or tick it there. A line captured while today's note is open waits and is added when you close it.
- If more than one task could be meant, Cortex lists them and waits; two with the same name are told apart by their dates. If only a loose match exists, it asks "yes or no" about that one. If none matches, nothing is changed.
- While Cortex is waiting for you (a question, a briefing item, or the follow-up microphone), only an answer or an explicit command counts. Anything else is said back and asked again; it is not filed as a note, and a sentence like "call Sam tomorrow" is not turned into a task. To save a thought at that moment, start with "note" or "remind me to".
- "Yes, and remind me to call Sam" does both: the yes first, then the rest. If the yes raises a further question (saving a version), the rest waits behind it and is done whatever you answer, or when the question times out; until then a new sentence is said back with "First, yes or no?". If you close the panel, say "never mind", start a briefing or start dictating instead, even while the yes is still being carried out, Cortex says what was not done ("Not done: …"), on the result or briefing that is on screen, or with the next thing it shows. If one of several things queued this way fails, the ones behind it are reported as not done; nothing is kept back to run later. If the yes itself fails, the rest is not done and the message says so. "Say that again" repeats the question. "Undo" said to a question withdraws the question and changes nothing older.
- With "Keep listening for a follow-up" on, anything heard through that follow-up microphone that would change or add something is asked about first, whatever the setting below: it may have been someone else talking. The exceptions are a note said on purpose and "undo" of what was just done.
- Dictating into a field withdraws any question or briefing that was waiting.
- While you type a correction (**Fix**), Cortex stops reading, closes any microphone it had opened itself, opens none, and does not count down the time to answer. Keys you type are never taken as an answer, including just after the box closes. Giving the correction up puts the question back as it was.
- "Add to <note>: …" waits only when that note is open on this device, and says so. If it cannot be added for any other reason (a paired device that is not signed in, an empty note, no connection), Cortex says why, adds nothing and leaves nothing queued; the words can be saved to today's note from the same panel.
- A line said for a named note that waits because that note is open, and whose note is then renamed or deleted, is added to today's note instead, with a message saying so.
- Closing the panel while one sentence's several changes are being carried out stops there: the ones not yet started are reported as not done, and the ones done are shown with Undo.
- If your task list cannot be read (for example a phone that has lost the computer serving it), Cortex says so and changes nothing, rather than treating "I paid the rent" as a note or answering that no such task exists. A plain thought or a "note …" is still kept. If a question or a briefing was waiting, it stays where it is and Cortex asks again.
- If you close the panel while Cortex is still carrying something out, the change is not hidden: when it is done the panel shows it, with Undo. A change made that way earns no trust. Closing the panel or saying "never mind" does not take away trust already earned; only a no or an Undo does.
- Voice offers the tasks your briefing offers. A task you dismissed there, or a kind or folder you muted, is not matched by voice; a snoozed task still is, so you can finish it early.
- When a task's note has changes that are not yet in a saved version, completing the task saves one first. By hand a dialog asks; by voice Cortex asks aloud and waits for your yes. The same goes for undoing a completed task, which reopens it. When one sentence asks for several things and one of them needs this, the others are done first, then Cortex asks about that one; yes, no, silence or closing the panel, a single Undo still takes back everything that was done. Saying no to the question an undo asks leaves the change in place, and the next undo asks again.
- Dates are kept, times are not. "Remind me at 5 pm" and "every Monday" become a task for the day, and Cortex says so before saving.
- One sentence can carry up to four task changes ("mark the report and the rent done and snooze the invoice to Monday"). More than that, or a new note together with another command, is refused with a request to say them one at a time; nothing is half done.
- "Yes", "no", "next" or "the first one" said when nothing is being asked gets "Nothing is waiting for an answer", and changes nothing.
- "Snooze" hides a task from your briefing until the date you gave. It does not rewrite the task's due date.

### How much it asks first

**Settings → Voice → Before changing a task**:

- **Ask until it has earned it** (default). Cortex asks before marking done, snoozing or setting focus. After you say yes three times in a row to one kind of action, it stops asking for that kind when one task clearly matches, and shows an Undo instead. Undoing or saying no resets that kind. When two tasks are close, it always asks.
- **Always ask me.** Every change to a task is confirmed, including new tasks, new notes and a spoken "done" or "snooze" inside a briefing. A plain thought is still saved to today's note at once, with Undo, and the buttons act at once because pressing one is already your decision.
- **Act when it is sure.** A clear match is done at once, with Undo. Close calls still ask. Acting this way does not count as earned trust if you later switch back.

Under the first and last settings a new task is saved without asking (it has Undo), and a note is opened without asking only when its name is a near-exact match. Only your spoken yes to a clear guess earns trust; buttons, keys, picks from a list, loose matches and briefing answers do not. One yes to several things at once counts once per kind, and undoing any of it resets every kind it touched. The screen shows what has been earned so far and can reset it. This record is kept on this device only.

## Hearing Cortex

Cortex speaks with the voice your system already has:

- **Linux**: `speech-dispatcher` (`spd-say`) or `espeak-ng`. Install one to hear Cortex.
- **macOS**: the built-in `say`.
- **Windows**: the built-in speech synthesizer.
- **Browser or phone**: the browser's own voice.

**Answer out loud** is on by default where a voice exists: Cortex says what it did, asks its questions aloud and then listens for your answer, and in a briefing stops after each item for a reply. What you are answering stays on screen while it listens. Turn it off and questions wait on screen and a briefing is read straight through. If the setting is on but this device has no voice, a question still opens the microphone for your answer. Where there is no voice at all, a briefing becomes a list you work through with the buttons or the microphone.

**Keep listening for a follow-up** (off by default) opens the microphone once more after each result, so you can carry on without pressing anything. Only commands count then; anything else it hears is dropped, not saved.

If nothing has been heard four seconds after you open the microphone, the card says so ("I can't hear anything yet. Check the microphone."), so a muted or wrong microphone shows before a whole sentence is lost to it. A microphone that Cortex opened closes by itself after eight seconds of silence, and a recording that stops by itself never runs longer than a minute. In a briefing, silence after an item means "next".

The panel does not rely on the engine to say so. If a microphone Cortex opened reports nothing at all for twelve seconds, or a recording that is meant to stop by itself passes seventy-five seconds, the panel stops it itself. (With "stop when I pause" off, a recording you started runs until you end it, up to five minutes.)

A microphone that is lost while you speak (unplugged, permission withdrawn, the audio service gone) ends the recording with a message, and whatever it had caught is thrown away: half a sentence is never transcribed or acted on, so "yes, but not the invoice" cut after "yes" is not a yes. A brief audio glitch that the system recovers from does not end the recording. One limit: on Linux with PipeWire, unplugging a microphone makes the system switch the recording to its default microphone without telling Cortex, so that case looks like you stopped speaking. What was caught is then treated like any sentence, which means the usual rules apply (an unclear change is asked about, not made).

If transcribing has not answered within forty-five seconds (a phone that has lost the computer serving it), Cortex gives up, says so and changes nothing. If something else it is carrying out never comes back, asking again gets "Still working on the last thing"; closing the panel after twenty seconds lets go of it so voice works again. Work let go of this way ends as soon as its answer arrives: it asks nothing, earns no trust, and does not carry out anything further (a yes you gave it is not acted on later). If the one change it was waiting on did land, that is said as "Finished late: …" with an Undo, alongside whatever is on screen then, never in place of a question.

A microphone that has not opened within thirty seconds (a permission prompt left unanswered) is given up with a message; closing the panel gives it up at once. If the microphone cannot be opened or the words cannot be transcribed while a question or a briefing is waiting, the question or briefing stays where it is and you can answer again or use the buttons; nothing is assumed.

In a briefing, what Cortex understood from your answer is said back before the next item ("Done.", "Snoozed to Friday."), so a misheard answer is heard as well as shown, and Undo takes it back. An answer it had to guess at (a single garbled word, or a date more than three months away) is asked about first and not acted on.

## Without the window

`second-brain --voice` asks the running app to start or stop listening. Bind it to a key in your compositor to talk to Cortex from anywhere. On Hyprland:

```
bind = SUPER, V, exec, /path/to/second-brain --voice
```

Settings → Voice shows the exact command for your install. Other words: `--voice start`, `stop`, `cancel`, `brief`. When the window is not in front, Cortex plays a short tone as it starts and stops listening and shows the result, with what it heard, as a desktop notification.

`Ctrl/Cmd+Alt+Space` dictates into the field you are typing in. Quick capture has a Dictate button.

## Phone and browser

When you serve the vault to your devices ([SERVE.md](SERVE.md)), the microphone button in the browser records on the phone and sends the audio to your own computer, which transcribes it with the model you downloaded there. Browsers only allow recording on a secure address (HTTPS or localhost).

The [iPhone Duo app](../ios/README.md#capture) has a capture button. What you say, type or photograph goes to the assistant when it is on and the computer has Claude Code, with its progress, its answer, **Open the note** and **Undo**; otherwise, and whenever you start with “note”, it is added to today's note with Undo and Fix. Speech is transcribed on your computer the same way. Cortex's own spoken commands and the briefing are not in the app, and the answer is shown, not spoken.

Which host can do this: the Linux desktop app, when it serves the vault itself, has the engine built in. The standalone `cortex serve` command has it only when built with `cargo build -p cortex-cli --features voice`, with `libsherpa-onnx-c-api.so` and `libonnxruntime.so` on its library path; without that, the phone is told voice is not available. A paired device that is not signed in can capture by voice but cannot complete tasks or add to a named note.

In a browser Cortex only speaks with a voice that runs on the device itself. If the browser offers network voices only, Cortex stays silent there, so that task names are never sent to a speech service.

## What is downloaded and built in

- **The engine.** Linux builds link [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) and the ONNX Runtime it uses (MIT). They are not compiled from source here: the build fetches the prebuilt libraries of one fixed release (v1.12.9, fixed by the `sherpa-rs-sys` version in `Cargo.lock`) from that project's GitHub releases and refuses them unless their SHA-256 matches the value shipped with the crate. Nobody on this project has audited those binaries; the check proves they are the files that release published, not what is in them. To avoid prebuilt code, build `sherpa-rs` without its `download-binaries` feature against a sherpa-onnx you compiled yourself.
- **The models.** Whisper base and small, converted for sherpa-onnx (OpenAI released Whisper's code and weights under MIT), and the Silero voice detector (MIT). Each file is fetched from a fixed revision and refused unless its SHA-256 matches the value compiled into Cortex.

Licence names are as those projects state them; check them yourself before redistributing a build.

## Who can answer

After Cortex asks a question aloud it opens the microphone for the answer, and it cannot tell voices apart: a "yes" from anyone in the room is a yes. Questions are also shown with Yes and No buttons; turn **Answer out loud** off where that matters, and questions then wait on screen for a key, a click or a microphone you open yourself.

## Privacy

- Audio is held in memory while you speak, handed to the local engine and dropped. It is never written to disk.
- The microphone is open only while the panel shows it listening.
- With the assistant off, or on a computer without Claude Code, the only network requests voice makes are the one-time model downloads.
- With the assistant on (it is unless you switch it off), a request that goes to it leaves your devices: the words you said, any picture you attached and whichever notes it reads are sent to Anthropic by Claude Code, and its web searches go to the sites it reads. Transcription still happens on your computer. Cortex's own commands are never sent.
- A transcript is kept only as what it became: a line in a note, or nothing. While the window is in the background it also appears in the desktop notification that reports the result.
- Words are spoken by a program on your computer; the text is handed to it directly, not through a shell.

## Limits

- The speech engine is built into Linux desktop builds for now. macOS, Windows and the mobile apps report voice as unavailable in Settings; a phone can still use voice through a Linux computer that serves the vault.
- On a Mac the engine can be tried from source with `npm run tauri dev -- --features voice`. This has not been run on a Mac by the project: treat it as untested. macOS asks for microphone access for the terminal the command runs in. A packaged macOS app does not include the engine's libraries yet.
- Whisper models mishear names and short words now and then, more so for a single word on its own than for a sentence. Cortex allows for the slips it has been measured to make ("news that to Monday" is taken as "snooze"), matches a garbled task name to the nearest task and asks when unsure. That is also why changes are confirmed until trusted and each change comes with an Undo (within the limits under "What voice will and will not do"). If it mishears you often, try the more accurate model.
- What always makes Cortex ask, however much it has been trusted:
  - "it" or "that" for anything that changes a task ("mark it done", "I did it"); "open it" just opens;
  - anything that leaves out a word of the task's name other than its verb, said as a claim or as an order ("I emailed Sam" or "mark Sam done" for "Email Sam about the venue"; "mark the invoice done" for "Send the Q3 invoice to Karen"). Naming the whole thing is clear: "I paid the rent", "the rent is done", "mark the quarterly report done". One known gap: a task whose first word is a noun that is also a verb ("Book club") is read as starting with a verb, so "mark the club done" counts as naming it in full;
  - an order with "not", "except" or "maybe" in it, or a second action on "it" ("snooze the rent and pay it"): refused, to be said one at a time;
  - a day Cortex could not read ("on Feb 30", "on payday"): the task is kept without a date and Cortex says so before saving. A bare day of the month is read as the next such day ("on the 22nd"; "on the 3rd" said on the 25th is the 3rd of next month), and the result says the date. A weekday garbled beyond recognition ("on Freity") is not noticed as a day at all: the task is saved for today with those words in its title;
  - "move", "reschedule" or "change" a task to a day, because that can mean the due date, which voice does not rewrite;
  - in a briefing, "done on Friday" (done, or due then?) and a "done" or "snooze" that was only heard as a near word ("dun", "news that");
  - a sentence that only orders the work ("finish the report") rather than saying it is finished ("I finished the report", "mark the report done");
  - a small word that changes the meaning ("I got the milk out"), a different or missing name or number, an indefinite thing ("I wrote a report" for "Write the quarterly report");
  - a correction mid-sentence ("the rent, I mean the milk"): only the last thing counts, and it is asked;
  - a day more than 90 days away, or a day word that is part of a name ("read The Day After Tomorrow");
  - a task that already exists ("remind me to pay the rent" when that task is open).
- "Yes" with more words after it is checked against the question: "yes, I paid it" to "Snooze the rent?" is asked again, not taken as a yes to snoozing. "Yes, I think so" is asked again too.
- In a briefing, "the last one", "the previous one", "the other one" never mean the item being read; Cortex says how to get there ("back", then "done").
- Voice does not rename or delete tasks, change due dates, or act on "everything" at once; it says so rather than filing the sentence as a note.
- Matching a sentence to a task is by its words. Cortex asks whenever a word you said is not in the task, or the sentence does not plainly say the task is finished, and trusts only its clear matches. It can still be wrong in ways it cannot see, which is why every change shows what was changed and has Undo.
- Understanding is a fixed set of phrasings (English, with some Spanish) matched against your own tasks and notes, not a language model. It does not rename or rewrite tasks, set times or repeats, or answer questions about the content of your notes.
- In a briefing, a note or reminder said on purpose ("note that…", "remind me to…") is saved and the briefing goes on, and a sentence about the item being read counts as its answer. A command about a different task is carried out and ends the briefing; ask for it again to go on. If Cortex asked a yes-or-no question about an item, "next" or "stop" leaves the question unanswered, changes nothing and moves on. After three replies in a row that are not answers, Cortex stops asking aloud and the list waits on screen.
- There is no wake word: listening starts with a key, a click or the `--voice` command.
- One recording is at most five minutes when you stop it yourself.
