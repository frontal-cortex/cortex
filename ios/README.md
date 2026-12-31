# Cortex for iPhone Duo

Cortex on the phone is optimized for the iPhone Duo: two columns when it is unfolded, one hand and the outer display when it is folded, and the same rail of controls on the right in both.

![Cortex on an unfolded iPhone Duo: the list of the vault beside Home](../docs/screenshots/duo/open-home.png)

| | | |
|---|---|---|
| ![Folded: Home](../docs/screenshots/duo/closed-home.png) | ![Folded: a conversation with Claude](../docs/screenshots/duo/closed-claude.png) | ![Folded, light theme: the calendar](../docs/screenshots/duo/closed-calendar.png) |

This SwiftUI client uses [Cortex Serve](../docs/SERVE.md). The desktop holds the vault, runs the index and manages Git. The phone loads the list of notes and fetches bodies as you open them. It keeps a copy of what it last showed, and anything captured while the desktop is away, as described under [Away from the desktop](#away-from-the-desktop).

## Try it

1. Open [Cortex.xcodeproj](Cortex.xcodeproj) in Xcode 27.1 or later. Select the **Cortex** scheme and the iPhone Duo simulator. For a physical phone, choose your development team under Signing & Capabilities and use a bundle identifier available to that team.
2. Run the app. It opens on [Home](#home) in the **Sample vault**, an editable local notebook. Changes to it stay on the phone and never upload. Tap **Today** for the [calendar](#calendar), which opens on today with today’s journal note first, the square and pencil for a new note, or the star to mark a favorite.
3. On the outer screen, tap the sidebar icon for the list of what is in the vault. Choose a note to open it. Unfold for a side-by-side library and reader when there is enough room. Tap the page twice to edit in place: there is no Edit button. The keyboard comes up with the cursor at the end of the line you tapped (the title, when it was the title; the end of the note, when it was blank space). Two taps inside a database view, a chart or a row of buttons start nothing, and holding text still selects it to copy. The active line reveals its Markdown markers. A task’s day is chosen on a calendar, not typed: the calendar button in the editor’s tools puts one where the keyboard was, and so does writing `@due`. Choosing a day writes `@due(2026-12-18)` at the end of the line (a line that is not a task becomes one) and brings the keyboard back, with **Today**, **Tomorrow** and **No date** under the month. In the reader the day shows beside the task as “Tomorrow” or “22 Dec”, red once it has passed, and tapping it opens the same calendar under the task; a ticked task says “Done 21 Dec”. A link or a tag need not be typed out either: after `[[` or `#` the notes or tags that fit what has been written so far are offered in a row over the tools (the notes last changed first, the tags most used first), and pressing one finishes it. The keyboard hides the sidebar on a fully open Duo and the draft and caret follow you between screens. Tap the check mark to save changes or the cross to cancel and return to the reader; both are in the toolbar on the right, with every other control.

## Appearance and layout

The sample uses warm Gruvbox colors. A connected vault reads its theme, palette and accent from the host on refresh. Use **More → Appearance** to follow the system or choose the stock light or dark colors on this device. The setting does not change the desktop. The reader shares the web app’s bundled Ysabeau typeface and its SIL license. The system, serif and mono preferences use native equivalents. Other web fonts currently fall back to Ysabeau.

The [iPhone Duo design guidelines](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo) inform the native toolbars, adaptive columns and reserved space at the fold. The list of notes and the page each run the full height of the display. Nothing is pinned to the foot of either, where the system keeps a band clear, so a note’s word count is its last line and scrolling text fades out at the top and bottom edges. In [T3 Code’s Device panel](https://t3.codes/docs/devices), use the fold control to compare the screens with the same note open.

## Connect a real vault

1. Use a desktop build that supports vault IDs in Cortex Serve. Open the desired vault on the desktop and enable **Settings → Serve to my devices**. Follow the Tailscale command shown there. For an always-on host, use [the CLI instructions](../docs/SERVE.md#without-a-desktop-session) instead. Run only one host for a vault.
2. With both devices on the same tailnet, tap the vault name and choose **Connect to desktop** (the same button ends the sample vault’s list of notes), then enter the HTTPS address from the host. Enter a pairing code only if the host requires it. The app uses Serve’s existing Tailscale identity and optional token header. The simulator also accepts HTTP on 127.0.0.1 for local testing.
3. The address and code are stored together in this device’s Keychain. **More** (⋯) in the toolbar is always there and holds **Refresh**, **Appearance**, **Assistant**, **What Claude did**, **Reminders** and **Connect to desktop**, which reads **Server** once connected, and **n waiting to send** while captures are kept on the phone; on a note it also has sharing, copying and the trash. Pressing the vault’s name at the top of the list opens the same server sheet. **Server → Disconnect and open sample vault** removes the saved connection. Pull down to refresh the library or reader. The app also refreshes on return to the foreground when neither the editor nor the connection sheet is open.

## The list

The side panel is not the vault's folders written out. Nothing moves on disk; the list only chooses what to show, top to bottom:

- **Home** and **Today**, then **Favorites** in the order you starred them.
- **Collections**, one line each with how many rows it holds. The line opens the collection's page; its rows are never listed. A collection whose page names another as its `parent:` sits under it. One with no page of its own opens in place to list its rows.
- **Recent**: the last five notes you opened.
- **Notes**: the notes written as notes and the folders they are in, newest first, a folder counting as its newest note. A folder lists seven and then **Show n more**; **Show fewer** cuts it short again. The note being read is always listed.
- **Vault files**: templates and the files at the top of the vault (`AGENTS.md`, `VAULT.md`), closed until asked for.
- **Trash**, when there is something in it. Pressing a note puts it back.

A day's journal note is not in the list. It is on the calendar, on its day.

## Home

The app opens on **Home**: the date and a greeting, then **To do**, one list of what is late, due today and due tomorrow (a chosen focus first, up to seven, a short list filled out with what comes after), with **Add a task** as its last line. No task is set apart above the rest, which is where the phone differs from the desktop's Home. Under the list are the notes opened last and, last of all, the latest conversation with Claude. The house in the toolbar and the **Home** row at the top of the list return to it.

- Tasks are the ones the desktop’s [briefing](../docs/briefings.md) finds in the vault: dated checkboxes such as `- [ ] Renew the domain @due(2026-12-18)` and task notes. Home leads with the same one the desktop would. Late work and today’s come first, and tomorrow’s when there is room.
- **Add a task** writes a dated checkbox into today’s note; the check mark adds it and the cross cancels, both in the toolbar on the right. Its day is **Today**, **Tomorrow** or **Pick a day**, which opens a calendar in the form itself.
- **Move to another day**, under a task’s **⋯**, opens the calendar under the task. The day chosen is written where the task is: its `@due(…)` in its note, and the `due` property of a task note. **No date** takes the day away. A task whose line has changed since Home read it is refused, not overwritten. **Write a note** starts a new page.
- **Done** ticks the task where it is written and adds the day it was finished. **Undo** opens it again. The desktop marks a task done only for someone it can name, so this needs a Tailscale sign-in. With a pairing code alone the phone opens the note, where you can tick the box yourself. If the note has edits not yet in its history, the desktop asks before saving a version of it.
- A task in the journal offers **Not today**, which keeps it off Home on this phone until tomorrow without changing its due date. Open **1 task back tomorrow** under the list to bring it back sooner. **Make my focus** in a task’s menu puts that task first until you unpin it. Both choices stay on this phone.
- **All tasks** lists everything open: due today, overdue, coming up and tasks with no deadline. **Back** in the toolbar returns to Home.
- Tap a task’s title to read its note. **Back** returns to where you opened it from. While there is somewhere to go back to, **Back** takes the place of the sidebar button; **Search** still shows the list.

The weekly review, snoozing for longer, hidden tasks and briefing settings are on the desktop and in the browser.

## Reminders

The phone can say what is due without being opened, and without the computer being awake. It is off until you turn it on: **More** (⋯) → **Reminders** → **Remind me of tasks due**. That press is the only moment iOS asks whether Cortex may send notifications.

- **A line in the morning.** On each day that has something due: “3 due today”, and under it the first three by name. **Morning line** in the same menu sets its hour, from 5 to 11; it starts at 8. Pressing the line opens Home.
- **Each task by itself.** At 1 in the afternoon, each task due that day and still open has a reminder of its own, the most pressing first. Pressing one opens the task’s note, and **Back** leads Home. A day with more than eight tasks announces eight of them one by one; the morning line counts them all.
- **Planned ahead, on the phone.** These are local notifications. The phone plans today and the six days after it from the tasks it last read and hands them to iOS, which delivers them with nothing else running: the computer can be asleep or out of reach. No server pushes anything, and the phone talks to nothing it did not already talk to. iOS keeps 64 notifications waiting for an app; Cortex hands it 60 at most, the nearest first.
- **Planned again at every reading.** Whenever the phone reads the vault (on opening, on coming back to the app, on **Refresh**, after **Done** or **Add a task**) the reminders are planned again. A task done or moved since is not announced, and one of its reminders still on the Lock Screen is taken off. A task finished on the desktop is still announced if the phone has not read the vault since.
- **With the app closed.** iOS also lets the app read the tasks now and then while it is out of sight (a background app refresh, `Cortex/Notices.swift`, allowed by `UIBackgroundModes` and the second name in `Info.plist`). iOS chooses when and whether, the computer must be reachable at that moment, and a phone that is locked and has closed the app completely cannot read its saved connection; in each of those cases what was planned stays as it was. The Simulator has no background refresh.
- **Not today** quiets a task’s reminders until the day it returns. A late task is not announced again; Home leads with it.
- **What shows.** A task’s title is on the Lock Screen. Nothing of a note’s text is ever put in a notification.
- **Refused.** If notifications are turned off for Cortex in iOS Settings, **Reminders** in the menu reads “Turned off in iOS Settings”, the switch is greyed, and **Open iOS Settings** goes there. Turned on there, reminders start again by themselves.

Which reminders there are for a set of tasks is decided in `Cortex/Reminders.swift` and tested in `Tests/ReminderTests.swift`.

## Calendar

**Today** in the toolbar (the calendar icon) and the **Today** row of the list open the calendar on today. It is the desktop’s [calendar](../docs/calendar.md) fitted to the phone: one month, and under it everything in the vault that belongs to the picked day.

- **A mark for each thing.** Each day of the month carries a dot for each thing on it, in the colour of what it is filed under: up to four, or three and a plus when the day holds more. The journal’s dot is in the accent colour, each collection keeps one colour in every month, a loose note’s is grey and a task’s is a ring. Today has a ring around its number and the picked day is filled. The chips under the month name the colours and count what the month holds.
- **Hiding a group.** Each chip under the month is a group with something in it: every collection, Journal, Notes and Tasks, with its colour and how many things it has in the month. Press one to take its group out of the month’s marks and the days’ lists, and again to bring it back; a hidden chip is struck through and keeps its count. A day that holds hidden things says how many under its list, with **Show every group**. Today’s note keeps its place on today with the journal hidden. The choice is kept on this phone, for each vault, between launches; the desktop keeps its own.
- **A day’s things** are listed under what they are filed under, each with why it is there: “Logged”, “Created”, the name of the date property that names the day (“Found on”, “Due”), or a range with both its ends. A tracker’s row that is named for its own date reads “Entry for 27 Dec” with its first figures under it. A task dated to a day that has passed says it is overdue.
- **Today’s note is first on today.** **Today’s note** opens it and **Start today’s note** creates it from the journal template and opens the editor, as the Today button did before. Another day’s journal note leads that day in the same way.
- **Moving about.** The arrows above the month, or a swipe across it, turn the month. **Today** beside them returns to today, as the toolbar’s button does from anywhere. Tap anything to read it; **Back** in the toolbar returns to the same day and month, with the list where you left it.
- **Both displays.** Closed, the month and the day’s list are one column. Open, the calendar has the page beside the list of notes: the month and its chips on the left and the picked day’s list on the right, each scrolling on its own. Folding keeps the day. At the largest text sizes the two are one column on both displays.
- A day or a month with nothing dated says so. If the desktop cannot be reached the calendar says what went wrong where the day’s list is, keeps what it had already read, and offers **Try again**. Pull down to read it again. The calendar is not in the [copy kept on the phone](#away-from-the-desktop), so a month not read since the app was opened is empty until the desktop is back.

## Capture

The capture button in the toolbar (a microphone with a plus) takes a thought, a question or something to do, by voice, by photo, by file or typed. The same can be done [without opening the app](#capture-without-opening-the-app): from a shortcut, a widget or another app’s share sheet. It is handed to Claude on the desktop, which answers it, looks it up or files it. Start with “note” and it is only saved, as one line of today’s note; the same happens when the assistant is off or the desktop has no Claude Code.

- **Hold to talk.** Hold the button, speak, and let go: the recording is sent to the desktop, turned into words there and saved. While you hold it, **Camera**, **Type** and **File** come out beside the button. Slide onto one and let go to take a photo, type instead, or attach a file. What you said before sliding to the camera or a file is kept, and listening goes on when you come back. Let go anywhere else and it keeps listening without your finger.
- **Tap for hands-free.** A tap opens the microphone and leaves it open until you press **Finish**. The same camera, photo library, file and keyboard buttons are under the waveform.
- **Attachments.** Up to six photos or files go with a capture. A photo is sent as a JPEG no longer than 2,560 points on its long side; a file can be up to 25 MB. They are kept in the vault’s `assets` folder and the line refers to them: a picture is shown under its words when you read the note, here and on the desktop, and any other file is a link. A photo needs no words to be saved.
- **Typing.** **Type** swaps the microphone for a text field. If the desktop has no speech engine or no speech model, capture opens on the text field and says why, so photos, files and typed lines still work.
- **The assistant.** While Claude works, capture shows the model it is running on and what it is doing (“Searching the web…”, “Writing notes/research/…”), with **Stop**. Then it shows the answer, **Open the note** when it wrote one, and **Undo**, which takes back everything that request changed. If it asks you something, **Answer** opens the microphone and whatever you say next is the answer. A follow-up within ten minutes continues the same conversation. If it cannot finish, **Save as a note** keeps your words and attachments as a line of today’s note. What you say, what you attach and the notes it reads are sent to Anthropic, and requests count against the Claude plan signed in on the desktop. Turn it off, or pick another model, under **More** (⋯) → **Assistant** in the toolbar; the choice is kept on this phone. It is on until you do.
- **After a saved line.** You see what was saved, with **Undo** to take the whole line back and **Fix a word** to correct it. It closes by itself after nine seconds. Undo removes the line; a file already sent stays in `assets`.

The desktop turns speech into words with the model chosen in its **Settings → Voice**. If your daily notes are kept in a collection, a captured line goes to the journal folder (`notes/journal`) instead, as it does on the desktop, and capture says so.

On a closed phone, capture is a sheet that comes up from the foot of the screen, as tall as what it shows; pulled or grown up to the clock and the island, it keeps clear of them. An answer too long for the screen scrolls above its buttons, which stay at the foot; so does anything else that runs out of room, as under a keyboard or at the largest text sizes. Swipe it down to cancel a recording or put a result away. On an open phone the page beside the list becomes capture until you close it, and the list and the other toolbar buttons wait while it is listening.

- Cortex’s own spoken commands (“mark the report done”, “snooze that”) and the briefing are on the desktop and in the browser ([voice.md](../docs/voice.md)). Here such a sentence goes to the assistant, or is saved as a line when the assistant is off.
- The assistant needs [Claude Code](https://claude.com/claude-code) installed and signed in on the desktop, and a phone the desktop knows by its Tailscale sign-in. A phone connected with a pairing code only saves lines.
- The answer is shown, not spoken.
- A request carries on while you do something else. **Run in background**, swiping the sheet down, opening another page or leaving the app all leave Claude working on the desktop; the capture button turns into a speech bubble that brings the progress back, and the answer comes up by itself when it is ready. Only **Stop** ends it, and what it had written by then is kept. One request runs at a time. If the app is closed completely before the answer arrives, the answer is not shown, but any note Claude wrote is in the vault.
- Left while Claude is working, the request is in the Dynamic Island and on the Lock Screen: “Claude is working” with what it is doing now, then “Claude is done” with the first sentence of the answer, or “Claude has a question”. The phone goes on following the request meanwhile, so the answer is on the card when you come back. Stopping it there stops Claude, as **Stop** does. iOS draws this itself (a continued background task, `Cortex/Errands.swift`, allowed by the one key in `Info.plist`); its bar is an estimate that keeps moving, because nobody knows how long Claude will take and iOS ends a task whose bar stands still. The Simulator has no background tasks: there a request is followed only while the app is in sight.
- Opening or closing the phone moves a capture between the sheet and the page without ending it.
- The words that ask for a note are not saved: “note that the garden needs water” is kept as “The garden needs water”.
- For speech the desktop needs a build with the speech engine (the Linux desktop app has one) and a downloaded model. The sample vault has no desktop, so capture asks you to connect one.
- A recording lives in memory until it is sent or cancelled, and a call or a lost microphone discards it. The phone keeps audio only for a capture the desktop could not be reached for, and only until it has been sent ([Away from the desktop](#away-from-the-desktop)). If the desktop refuses to save a line, the words stay on screen so you can try again.
- Capture is off while a note is being edited, because Save writes the whole note.
- The hold is read from the button the system draws in the toolbar. A tap never depends on it.

To see which build a phone has, open the server sheet (**More** → **Server**): the version and build number are at its foot. `xcrun devicectl device info apps --device <id> --bundle-id com.cortex.duo` shows the same number from a Mac. Give each build its own number with `CURRENT_PROJECT_VERSION=$(date +%y%m%d.%H%M)` on the `xcodebuild` command line.

## Capture without opening the app

There are three ways in from outside the app. Each ends where a capture made in the app ends: with your computer, or kept on this phone until your computer can be reached ([Away from the desktop](#away-from-the-desktop)). None of them needs setting up, and nothing is sent twice.

### Shortcuts, Siri and the Action Button

- **Capture to Cortex** takes some words and captures them with the app out of sight. Say “Capture to Cortex” to Siri and then what you want kept, run it from Shortcuts or Spotlight, or put it on the Action Button in iOS Settings. It answers in one sentence: “Saved to today’s note.”, “Handed to Claude. The answer is in Cortex when it is ready.” or “Kept on this phone until your computer can be reached.”
- The words go where they would have gone from the app: to Claude while the assistant is on, and into today’s note when it is off or they begin with “note”. Claude’s answer is not read out. It waits behind the capture button, as it does for anything sent from the queue.
- **When the computer is away.** The words are written to the phone before anything is sent, and the computer is waited on for six seconds. If it does not answer, they stay in the queue and go when the app is next open. Anything else that was waiting is sent in the same go when the computer does answer.
- **On a locked phone.** The saved connection cannot be read while the phone is locked, so the capture is kept and not refused. It is kept for the vault the app last had open.
- **Talk to Cortex** opens the app with the microphone open, as pressing the capture button does. **Type to Cortex** opens it on the text field.
- With no computer connected there is nowhere for a capture to go: **Capture to Cortex** says so and keeps nothing, and the other two open the app, which says the same.

### Widgets and controls

- **On the Home Screen** there are five to choose between, in the widget gallery under Cortex. Each opens the app straight into a capture, and each says how many captures are waiting to be sent.
  - **Capture**, in two sizes. A row wide: a tile for **Talk to Cortex**, and beside it **Type** over **Photo**. A square: press it to talk, or one of its two buttons to type or take a photo.
  - **Today**, a row wide: the day, and under it a line to write on with the microphone and the camera beside it.
  - **Three buttons**, a row wide: Talk, Type and Photo as three round buttons and nothing else.
  - **Talk**, a square that is only the microphone.
- **Talk** opens with the microphone open, **Type** on the text field, and **Photo** on the text field with the camera up, so the photo can be given a line.
- **See-through.** A widget cannot make itself transparent: iOS puts a solid plate behind each one. Hold the Home Screen, then **Edit** → **Customize** → **Clear** (or **Tinted**), and iOS draws every icon and widget on glass. All five are drawn for that; Today, Three buttons and the two squares put nothing of their own behind their words, so they are the most see-through.
- **Sizes.** iOS has no Home Screen widget one row of icons tall. The shortest are two rows tall: a square, or a row wide.
- **Capture** and **Type a capture**, on the Lock Screen, each as a circle or as a line. The line says how many are waiting.
- **Talk to Cortex** and **Type to Cortex** are controls: for Control Center, the corners of the Lock Screen and the Action Button.
- Each of these only opens the app, straight into the capture, on the sheet of a closed phone or the page of an open one. From the Lock Screen iOS asks for the phone to be unlocked first. What happens next is what the app does: with the computer away, what you say or type is kept on the phone.
- The app waits up to two seconds for the computer to answer before the capture begins, so that what you say goes straight to it. A computer that takes longer is not waited for.
- While a note is being edited, capture is off. The app then opens on the editor and nothing else happens.

### Another app’s share sheet

- Choose **Cortex** in the share sheet of any app. Words, links, pictures and files become one capture. The sheet shows what is being shared and a field for a line of your own, with **Save** and **Cancel**. Your line comes first, then the words and links that were shared.
- **Nothing is sent from the sheet.** iOS gives it no way to reach your computer, so the capture is kept on the phone and the sheet says so. The app sends it the next time it is open, at once when the computer is there. Until then it is counted on the capture button and on the widget, and listed under **More** (⋯) → **n waiting to send**, where it can be discarded.
- **Pictures and files.** Up to six go with a capture, as in the app. A photograph is kept as a JPEG no longer than 2,560 points on its long side; a PNG, a GIF or a WebP goes as it is. A file can be up to 25 MB. One that is larger or cannot be read, and any past the sixth, is left out, and the sheet says which.
- **Which vault.** A shared capture is for the vault that was connected when it was shared, and waits for that one. With no computer connected the sheet says so and **Save** is off.
- **Cancel** leaves nothing behind on the phone.
- Where a shared capture goes is decided when it is sent, as the assistant is set then: to Claude, or into the note of the day it was shared, at the time it was shared.

## What Claude did

**More → What Claude did** lists every conversation with the assistant in this vault, the one last spoken in first and by day. A request that was never gone on with is a conversation of one. Each row has the time of the latest request, how many requests there are when there is more than one, the words the conversation began with, the latest thing you asked when that is something else, and the start of the latest answer.

Press a row to open the conversation whole. It reads from the top down, oldest first, and opens at the latest answer: each thing you asked on the right, and under it what Claude said in full, the question it ended on if it asked one, and each note it created, changed or deleted. Press a note to open it; **Back** returns to the conversation, and from there to the list.

- **The reply box** at the foot goes on with the conversation, however long ago it was. Type and press the arrow: Claude has all of it in front of it, so “and from Madrid?” needs no more than that. Nothing comes up over the page. What you sent appears as the next turn with what Claude is doing under it and a **Stop**, and the answer takes its place when it is done. What you are typing is kept while you look at a note and come back.
- It carries on if you leave the page or the app. No card comes up over wherever you have gone: the answer waits behind the capture button, which shows a filled bubble, and is in the conversation when you come back to it.
- A reply is never lost. If Claude is busy with another request the box says so and keeps your words. If the computer turns the reply down, the words go back in the box with the reason over it. With the computer out of reach the reply is kept on the phone, shown in the conversation as waiting, and sent when the computer is back. If the computer will not take it then, it stays in the conversation with the reason and **Send again** and **Discard** under it; it is never written to the journal as a line.
- If the computer drops out of reach while Claude has a reply, the page says so and keeps looking for it. Nothing is held up meanwhile: a new capture or another reply can be made, and **Stop waiting** takes it off the page. Whatever Claude made of it is in the conversation when the computer is back. If the computer was restarted and no longer knows the request, the words go back in the box to send again.
- The microphone in the box opens the usual listening card, and what you say goes on with this conversation; once Claude has it the card goes away and it is carried out on the page. The paperclip opens the typing card, with what you had typed, for a reply that needs a photo or a file.
- The capture button on the rail is still a new capture, not a reply.
- **Home** has the conversation last spoken in under **With Claude**, and **All conversations** beside it. After any answer on the capture card, **Open the conversation** goes to the page for it.
- If your computer has dropped the conversation (Claude Code keeps one for a few weeks), Claude is told what the record holds of it and carries on from that.
- **Take back** undoes what that one request changed and leaves everything done since. It is under each answer in the conversation. It asks once, in place, then does it. A request that only answered a question has nothing to take back.
- When later changes to the same notes are in the way, the computer refuses and nothing is changed; the reason is written under the request, naming the notes.
- A request that was stopped or could not finish is listed too, and what it had already written can be taken back the same way.
- The record is kept by the computer, in the vault's local cache, and is not part of what the vault syncs. A request appears once it has ended. The list reads twenty requests at a time; **Show earlier conversations** reads on until at least one more conversation is listed. A conversation is read up to its last hundred requests.
- A computer running an older Cortex keeps no record; the page says so. One that keeps a record but cannot go on with a request shows the conversation with no reply box, and says why.
- The record is read from the computer and is not in the [copy kept on the phone](#away-from-the-desktop).

## Away from the desktop

The vault is on the desktop, and the desktop is not always there: it is asleep, the phone is off the tailnet, or there is no signal. The phone then does two things, and says so in a quiet line rather than an error.

### A capture is never refused

- **Kept on this phone.** If the desktop cannot be reached, a capture is kept: a typed line, a recording, and any photos and files with it. Capture says “Kept on this phone” and that it will be sent when your computer can be reached. The button reads **Keep** in place of **Save** when the phone already knows. A capture is also kept when the connection fails part of the way through sending it.
- **A count on the button.** The capture button carries the number waiting. **More** (⋯) → **n waiting to send** lists them, oldest first, each with when it was captured, which vault it is for and how it stands. **Discard** removes one. Nothing here is a pop-up, and no toolbar button moves.
- **Sent in order.** They go, oldest first, when the app comes forward, after anything the desktop answers, on pull-to-refresh, and every half minute while the app is open. One is removed only once the desktop has confirmed it. If the connection fails again, the rest wait.
- **Where each goes.** A capture goes where it would have gone when it was made. With the assistant off, or begun with “note”, it is saved as a line, in the note of the day it was captured and with the time it was captured. With the assistant on it is handed to Claude, with a note of when it was said if that was more than ten minutes ago. A recording is turned into words on the desktop first; if it begins with “note” it is a line.
- **Claude’s answer waits.** A request sent from the queue runs out of sight. The capture button becomes a speech bubble when Claude has answered or has a question; press it to read. Nothing comes up over what you are doing. **Answer** then goes on with the same conversation, and a question’s ten minutes start when you read it, not when it was asked. The next request for Claude is not sent until you have read this one. If Claude cannot finish, or the phone signs in with a pairing code only, the capture is saved as a line instead.
- **Never twice.** A line is sent under the name it was given when captured, and the desktop writes a name once however often it arrives, so a lost answer cannot double it. The assistant has no such name for a request. So if a request was sent and no answer came back, the phone does not ask again by itself: the item says “Sent, but your computer did not answer. It may already have it.” and offers **Send again** and **Discard**. A request that never left the phone is retried freely.
- **Refused.** If the desktop answers and refuses (no speech model for a recording, a file too large), the item stays with the reason and **Send again**; the ones behind it still go.
- **Another vault.** A capture is for the vault that was connected when it was made, and waits for that one.
- The app must be open to send. Nothing is sent from the background, with one exception: **Capture to Cortex**, run from a shortcut, sends what it captured and anything that was waiting, there and then ([Capture without opening the app](#capture-without-opening-the-app)).
- A capture shared from another app waits here too, from the moment it is saved in the share sheet.
- A file is uploaded before its line is written. If the answer to an upload is lost, the file is sent again and the first copy stays in `assets` with nothing referring to it. The desktop has no way yet to recognise an upload it has already taken.
- If the app is closed completely while Claude is working on a queued request, its answer or question is not shown; what it wrote is in the vault.

### Reading from a copy

- **What is kept.** The list of notes, favorites, Home’s tasks, the bodies of the last sixty notes read on this phone, and today’s note. It is kept as the app shows these, so there is nothing to turn on.
- **When it is used.** If the desktop cannot be reached at launch or on refresh, the app opens from the copy at once. Under the vault’s name, under Home’s heading and above a note it says “A copy from 13:21. Your computer can’t be reached.” The app looks for the desktop again when it comes forward, on pull-to-refresh and every half minute, and goes back to the vault itself without being asked.
- **Reading only.** Editing, new notes, favorites, ticking a task or a box, row properties and the trash are greyed or absent while it is a copy. Capture is not: it goes to the queue above. Search looks through titles, tags and the bodies in the copy. A note that was not read on this phone is listed dimmed; pressing it says so in the same quiet line. Database views, pictures and the calendar are not in the copy.
- **When it is cleared.** Connecting to another vault or another desktop, the desktop opening a different vault, and **Disconnect and open sample vault** remove the copy. Captures waiting to be sent are not removed by any of these; discard them under **More**.
- **Where it is.** Both are on the phone and nowhere else. The copy is in the app’s own storage. Captures waiting to be sent are in a folder the app shares with its own widgets and its share sheet, and with nothing else, so that a capture can be added from outside the app. Neither can be read while the phone is locked; a capture can still be added then. Beside the captures the app leaves the address and the name of the vault it has open, so that the share sheet can say where a capture is going. The pairing code is not there, and nothing of any note. The copy is left out of backups; queued captures are in them, since until one is sent the phone has the only one. The contents of neither are written to any log.
- Captures kept by an earlier build of the app are moved into that folder the first time this one is opened. None is dropped: one that cannot be moved stays where it was and is tried again the next time.

## Database views

A page shows the views written in it, drawn by the phone from what the desktop works out: the same rows, sums and chart points the desktop shows.

- **Every view type.** Table, board, list, gallery, calendar, timeline, chart, stats and tracker, from a `cortex-view` or `cortex-chart` block, a `cortex-views` block, or a collection’s own page. A page with several saved views has a row of tabs to switch between them; the choice is kept while the app is open. The magnifying glass beside the tabs narrows the rows to the ones holding what you type.
- **Fitted to the display.** A wide table scrolls sideways under its first column. A board moves a lane at a time. A calendar is a month with the picked day’s rows listed under it, or a week or a day. A timeline scrolls under its names and opens on today. Tap a point or a bar of a chart for its value; tap it again to put the value away. A year of a tracker is fitted to the width. `::: columns` sit side by side when each has room and one under another when not, so a page reads on both displays and stays where it was when the phone opens or closes.
- **Rows.** Tap a row, a card, a bar or a calendar entry to open its note. A row’s properties are under its title, each with a control that fits: a tick, stars, choices, a date, a text or number field. A tick, a star, a choice or a date is saved as you make it; typed text is saved with **Save**. A date is chosen on a calendar set into the page, with **Today**, **Tomorrow** and **No date** under the month. An empty property is given the calendar when the collection says it is a date or its name does (`due`, `deadline`, `start_date`, `renewed_on`); one named like that but holding words keeps its text field with a calendar button beside it. A date with an hour (`2027-03-04T09:30`) has the hour in its calendar, and a run of days has one calendar for both ends, **Starts** then **Ends**; both are saved with **Save**, written the way they were. A date with a time zone is still typed. Where no options are declared, the values two or more other rows hold are offered under the field while it is empty or being written in, and typing a new one stays possible. A formula or a rollup is shown and cannot be changed.
- **Adding.** **New …** under a view adds a row from the collection’s row template and opens it; on a board it adds to that lane, and in a calendar to the picked day. A `cortex-button` does what it says: `add-row`, `open`, `log`, `set` and `url`. A button the phone cannot carry out is greyed, with the reason under it.
- **A tracker** can be ticked for today and past days in its Today, Week and Month ranges.
- **Not on the phone.** Views are arranged on the desktop: filters, sorting, columns, grouping, chart settings and new views. Cards are not dragged between lanes; change the property on the row instead. Cells are not edited inside a table. Relations, date ranges and files are shown on a row and changed on the desktop. A row is renamed in the editor.
- The sample vault has no desktop to ask, so a view there is one line saying to connect one.

## What to expect

- The desktop must be reachable to change hosted notes, and to read one that is not in the [copy on the phone](#away-from-the-desktop). Save is explicit. If a save fails, the editor stays open so you can retry or copy your text. Unsaved drafts are in memory and do not survive app termination.
- Editing preserves the note’s other frontmatter. Serve checks the vault ID on each note operation. Switching or reopening a vault invalidates the previous ID, even when two folders share a name. The client re-reads the original note before saving, and the desktop then writes only if the note is still the one that read came from, checking and writing as one step. An edit made on the desktop is never written over, whenever it lands: the save is refused, your draft stays in the editor, and you can copy it or save it as a new note. A desktop too old to send versions is written to as before, with only the re-read.
- Search, journal templates, favorites, wiki links, backlinks, and Trash use the desktop commands. A deleted note is put back from **Trash** in the list. Git commits and sync remain host operations.
- The reader supports common inline Markdown, headings, lists, quotes, callouts, fenced code, checkboxes, Markdown tables, columns, buttons and database views. Use the desktop for the other blocks, for arranging views, for proposals and other advanced features.

## Development

The Xcode project is checked in. After changing the target structure, regenerate it with `cd ios && xcodegen generate`. The app targets iOS 26+. The project has no third-party Swift dependencies.

There are three targets, built together by the **Cortex** scheme: the app, its widgets (`Widgets/`, `com.cortex.duo.widgets`) and its share sheet (`Share/`, `com.cortex.duo.share`). All three belong to the app group `group.com.cortex.duo`, named in the three `.entitlements` files and in `Cortex/Shared.swift`. To sign for a phone, the team must have that group registered and assigned to all three app ids; with another team, give the group a name of its own in those four places. The Simulator needs none of this.

Run the model tests from the repository root with `swift test --package-path ios`. To include the tests that talk to a server (the notes, the calendar, and a collection’s views, new rows and properties) on macOS, run the following commands.

```sh
npm ci --legacy-peer-deps
npm run build
cargo build --locked -p cortex-cli
ios/test-server.sh
```

The script uses a temporary home, an isolated starter vault, a fresh code and a dynamically allocated loopback port. It stops the host and removes the fixture on exit.

The queue of captures is one directory, `Outbox` in the app group’s container, with one small JSON file per capture and its recording and attachments beside it. The format is written out at the top of `Cortex/Outbox.swift`. Other processes write to it: the share sheet adds a capture with `Parcel` (`Cortex/Shared.swift`, which is compiled into all three targets and needs nothing else of the app), copying files on disk and writing the JSON last. So the app reads the directory again whenever it comes forward, passes over a file it cannot read, and never assumes it wrote everything there. Only the app sends, through the one `Outbox.shared`, which a shortcut’s capture uses too (`Cortex/Handoff.swift`, `Cortex/Intents.swift`). `Destination.json` beside the directory is the vault a capture made outside the app is for.

A widget, a control or a shortcut opens the app with `cortex://capture?mode=talk`, `mode=type` or `mode=photo` (`Door`, in `Cortex/Shared.swift`). In a simulator, `xcrun simctl openurl <device> "cortex://capture?mode=type"` does the same. The Duo simulator has no Photos, Files or Shortcuts app: to share a picture, open the picture itself in Safari and share that. The copy for reading is `Application Support/Offline` (`Cortex/Offline.swift`). To see either at work in a simulator, stop the host: the app takes about eight seconds to decide the desktop is away.

To try voice in a simulator without speaking, launch a debug build with `-CortexVoiceFixture <file>`, where the file holds 16 kHz, 16-bit mono samples (`say -o said.wav --data-format=LEI16@16000 "…"` and strip the header). The recording is played in place of the microphone. The host must be built with `--features voice` and have a model installed.

To look at capture with no request made, launch a debug build with `-CortexStage answer` (a long answer with a question), `-CortexStage steps` (Claude at work) or `-CortexStage listening` (the open microphone, with no sound).

To see a reminder arrive without a task due, turn reminders on and launch a debug build with `-CortexRemind home` (the morning line) or `-CortexRemind <path of a note>` (a task’s): one made-up reminder comes twelve seconds later, and pressing it opens what the real one would.

To make a request with no hand on the device, launch a debug build with `-CortexAsk "<words>"`: they are sent as if typed, once the vault is connected. On a phone, `xcrun devicectl device process launch --device <id> --console com.cortex.duo -- -assistantModel haiku -CortexAsk "…"` does it on a cheaper model for that launch only, and `xcrun devicectl device capture screenshot` shows what the phone shows, island included.
