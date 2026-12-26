# Cortex for iPhone Duo

This SwiftUI client uses [Cortex Serve](../docs/SERVE.md). The desktop holds the vault, runs the index and manages Git. The phone loads the list of notes and fetches bodies as you open them.

## Try it

1. Open [Cortex.xcodeproj](Cortex.xcodeproj) in Xcode 27.1 or later. Select the **Cortex** scheme and the iPhone Duo simulator. For a physical phone, choose your development team under Signing & Capabilities and use a bundle identifier available to that team.
2. Run the app. **Sample vault** is an editable local notebook. Changes to it stay on the phone and never upload. Tap **Today** for the journal, the square and pencil for a new note, or the star to mark a favorite.
3. On the outer screen, tap the sidebar icon for Recent, Favorites and the notes tree. Choose a note to open it. Unfold for a side-by-side library and reader when there is enough room. Tap the pencil to edit in place. The active line reveals its Markdown markers. The keyboard hides the sidebar on a fully open Duo and the draft and caret follow you between screens. Tap **Save** to keep changes or **Cancel** to return to the reader.

## Appearance and layout

The sample uses the warm Gruvbox colors in the [web editor](../docs/screenshots/editor.png). A connected vault reads its theme, palette and accent from the host on refresh. Use **More → Appearance** to follow the system or choose the stock light or dark colors on this device. The setting does not change the desktop. The reader shares the web app’s bundled Ysabeau typeface and its SIL license. The system, serif and mono preferences use native equivalents. Other web fonts currently fall back to Ysabeau.

The [iPhone Duo design guidelines](https://developer.apple.com/design/human-interface-guidelines/designing-for-iphone-duo) inform the native toolbars, adaptive columns and reserved space at the fold. The list of notes and the page each run the full height of the display. Nothing is pinned to the foot of either, where the system keeps a band clear, so a note’s word count is its last line and scrolling text fades out at the top and bottom edges. In [T3 Code’s Device panel](https://t3.codes/docs/devices), use the fold control to compare the screens with the same note open.

## Connect a real vault

1. Use a desktop build that supports vault IDs in Cortex Serve. Open the desired vault on the desktop and enable **Settings → Serve to my devices**. Follow the Tailscale command shown there. For an always-on host, use [the CLI instructions](../docs/SERVE.md#without-a-desktop-session) instead. Run only one host for a vault.
2. With both devices on the same tailnet, tap the vault name and choose **Connect to desktop** (the same button ends the sample vault’s list of notes), then enter the HTTPS address from the host. Enter a pairing code only if the host requires it. The app uses Serve’s existing Tailscale identity and optional token header. The simulator also accepts HTTP on 127.0.0.1 for local testing.
3. The address and code are stored together in this device’s Keychain. The vault name’s menu also holds **Appearance** and **Refresh**, and once connected its first item is **Server**. **Server → Disconnect and open sample vault** removes the saved connection. Pull down to refresh the library or reader. The app also refreshes on return to the foreground when neither the editor nor the connection sheet is open.

## Voice

Tap the microphone (beside **+** in the library, or in the bottom bar while reading) and say a thought. **Finish** sends the recording to the desktop, which turns it into words with the speech model chosen in its **Settings → Voice** and adds the line to today’s note. The card then shows what was heard, with **Undo** to take the line back and **Fix** to correct a misheard word. It closes by itself after nine seconds. If your daily notes are kept in a collection, a spoken line goes to the journal folder (`notes/journal`) instead, as it does on the desktop, and the card says so.

- This is capture only. Spoken commands, questions, the briefing and the assistant are on the desktop and in the browser ([voice.md](../docs/voice.md)).
- The words that ask for a note are not saved: “note that the garden needs water” is kept as “The garden needs water”.
- The desktop needs a build with the speech engine (the Linux desktop app has one) and a downloaded model. Without either, the card says which is missing. The sample vault has no desktop, so voice asks you to connect one.
- The phone keeps no audio. A recording lives in memory until it is sent or cancelled, and a call or a lost microphone discards it. If saving fails, the card keeps the words so you can try again.
- Voice is off while a note is being edited, because Save writes the whole note.

## What to expect

- The desktop must be reachable for hosted notes. Save is explicit. If a save fails, the editor stays open so you can retry or copy your text. Unsaved drafts are in memory and do not survive app termination.
- Editing preserves the note’s other frontmatter. Serve checks the vault ID on each note operation. Switching or reopening a vault invalidates the previous ID, even when two folders share a name. The client re-reads the original note before saving. It can detect an edit already on the host. The server has no atomic compare-and-swap, so avoid simultaneous editing of the same note.
- Search, journal templates, favorites, wiki links, backlinks, and Trash use the desktop commands. Restore deleted hosted notes on the desktop. Git commits and sync remain host operations.
- The reader supports common inline Markdown, headings, lists, quotes, callouts, fenced code and checkboxes. Use the desktop for full block rendering, database views, attachments, proposals and other advanced features.

## Development

The Xcode project is checked in. After changing the target structure, regenerate it with `cd ios && xcodegen generate`. The app targets iOS 26+. The project has no third-party Swift dependencies.

Run the model tests from the repository root with `swift test --package-path ios`. To include the authenticated HTTP test on macOS, run the following commands.

```sh
npm ci --legacy-peer-deps
npm run build
cargo build --locked -p cortex-cli
ios/test-server.sh
```

The script uses a temporary home, an isolated starter vault, a fresh code and a dynamically allocated loopback port. It stops the host and removes the fixture on exit.

To try voice in a simulator without speaking, launch a debug build with `-CortexVoiceFixture <file>`, where the file holds 16 kHz, 16-bit mono samples (`say -o said.wav --data-format=LEI16@16000 "…"` and strip the header). The recording is played in place of the microphone. The host must be built with `--features voice` and have a model installed.
