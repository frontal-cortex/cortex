import SwiftUI

/// One conversation with Claude, whole: what was asked and what it answered,
/// oldest first, with the notes each request touched and a way to take each
/// back. What is typed at the foot goes on with it, and is carried out here,
/// as the next turn, with nothing put up over what is being read.
struct Conversation: View {
    let thread: String
    let wide: Bool
    var lift: CGFloat = 0
    @Environment(Workspace.self) private var book
    @Environment(Voice.self) private var voice
    @Environment(Outbox.self) private var outbox
    @Environment(\.cortex) private var theme
    @Environment(\.scenePhase) private var scene
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The request whose Take back has been pressed once and waits to be pressed again.
    @State private var asking: String?
    /// The end of the conversation is in view: what is added to it is followed.
    @State private var atEnd = true
    /// An answer that arrived while the reader was further up: its request, to go to.
    @State private var fresh: String?
    /// What was being waited for when waiting for it was stopped.
    @State private var dropped: String?
    /// It has been put where it opens: at the latest request.
    @State private var placed = false
    @FocusState private var typing: Bool
    private static let end = "end"
    private static let hand = "in hand"

    /// The room the page has, and whether the end of the conversation is in it.
    private struct Room: Equatable {
        var height: CGFloat
        var end: Bool
    }

    var body: some View {
        let ledger = book.ledger
        let talk = ledger.talk
        let ids = talk?.turns.map(\.id) ?? []
        let reply = voice.turn(in: thread, of: ids)
        // What a reply came to is shown from the record as soon as the record has it.
        let live = reply.flatMap { turn in recorded(turn, in: talk) ? nil : turn }
        // Replies kept on this phone until the computer can be reached. One Claude has by now is the turn in hand.
        let waiting = outbox.items.filter { item in
            guard let follows = item.follows, follows == thread || ids.contains(follows) else { return false }
            return !(item.taken && live != nil)
        }
        ScrollViewReader { reader in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let talk {
                        if ledger.whole, talk.count > talk.turns.count {
                            note("Only the latest \(talk.turns.count) requests of this conversation are shown here.")
                                .padding(.bottom, 14)
                        }
                        ForEach(Array(talk.turns.enumerated()), id: \.element.id) { index, entry in
                            turn(entry, after: index > 0 ? talk.turns[index - 1] : nil, ledger)
                        }
                    } else if !ledger.whole {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                    } else if live == nil, ledger.threadProblem == nil {
                        note("This conversation is no longer in the record on your computer.")
                    }
                    if let problem = ledger.threadProblem {
                        VStack(alignment: .leading, spacing: 8) {
                            note(talk == nil ? problem : "This could not be read again. " + problem)
                            Button { Task { await read() } } label: { chip("Try again", "arrow.clockwise") }
                        }.padding(.bottom, 16)
                    }
                    ForEach(waiting) { kept($0) }
                    if let live { pending(live).id(Self.hand) }
                    Color.clear.frame(height: 1).id(Self.end)
                }
                .frame(maxWidth: 650, alignment: .leading)
                .padding(.horizontal, wide ? 24 : 20).padding(.top, 14).padding(.bottom, 14)
                .frame(maxWidth: .infinity)
            }
            // It opens where it left off: at the latest request, with the rest above it
            // (`place`). One shorter than the page starts at the top of it.
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.bottom, for: .sizeChanges)
            .defaultScrollAnchor(.top, for: .alignment)
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await read() }
            .safeAreaInset(edge: .top, spacing: 0) { head(talk) }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                Foot(thread: thread, latest: talk?.latest, canGoOn: talk?.canGoOn ?? true, wide: wide,
                     mine: live != nil, kept: !waiting.isEmpty, dropped: dropped,
                     below: fresh.map { id in { atEnd = true; fresh = nil; place(reader, at: id, moving: true) } },
                     typing: $typing) {
                    // What is sent or said next is the thing to look at. A reply that was still
                    // lost when it was sent over is not forgotten for it.
                    atEnd = true
                    fresh = nil
                    if live?.lost == true { dropped = live?.words }
                }
            }
            // Someone reading further up is left where they are. Only their own
            // scrolling says so: a turn that grows under the end has not moved them.
            .onScrollPhaseChange { old, new, context in
                guard new == .idle, old != .animating else { return }
                let place = context.geometry
                atEnd = place.contentOffset.y + place.containerSize.height >= place.contentSize.height - 80
                if atEnd { fresh = nil }
            }
            // The keyboard, or a second line in the box, takes room from under what is being answered.
            // Someone reading an answer from its first line is not taken to its last for it.
            .onScrollGeometryChange(for: Room.self) { place in
                Room(height: place.containerSize.height,
                     end: place.contentOffset.y + place.containerSize.height >= place.contentSize.height - 80)
            } action: { old, new in
                if new.height < old.height, typing, atEnd, old.end { latest(reader) }
            }
            .onChange(of: ids.last, initial: true) { old, new in
                guard let new else { return }
                // On arrival it is put at its latest request. After that, a new answer is
                // shown from its first line, to someone who was at the end to see it.
                // A reply still in hand, or waiting to be sent, is below it and is what is looked at.
                if !placed, live != nil || !waiting.isEmpty {
                    placed = true
                    latest(reader)
                } else if !placed { place(reader, at: new, moving: false) } else if atEnd, old != nil { place(reader, at: new, moving: true) }
                // Someone reading further up is left there, and told that there is more.
                else if old != nil { fresh = new }
                if old != nil { dropped = nil }
            }
            // Each thing Claude does is kept in view. Its answer is not followed to its
            // last line: it is put where its first line can be read (`place`).
            .onChange(of: live?.steps) { _, steps in if steps != nil, live?.ended != true, atEnd { latest(reader) } }
            // The phone was opened or closed: the page is another width, and what was at its end still is.
            .onChange(of: wide) { if atEnd { latest(reader) } }
            // That the computer cannot be reached, and the way to stop waiting for it.
            .onChange(of: live?.lost) { _, lost in if lost == true, atEnd { latest(reader) } }
            .onChange(of: live?.ended) { _, ended in if ended == true, atEnd { place(reader, at: Self.hand, moving: true) } }
            .onChange(of: waiting.count) { if atEnd { latest(reader) } }
            // What was just sent is the thing to look at: sending says so (`send`), and so does saying it.
            .onChange(of: live == nil) { _, none in if !none, atEnd { latest(reader) } }
        }
        .background(theme.panel)
        .buttonStyle(.plain)
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "cortex", let target = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value {
                Task { await book.run { try await book.visitPast(named: target) } }
                return .handled
            }
            return ["http", "https", "mailto"].contains(url.scheme) ? .systemAction : .discarded
        })
        // Read on arrival, and again when the notes were read again: a request may have ended since.
        .task(id: book.revision) { await read() }
        // What a reply came to is in the record by now: it is read from there.
        .task(id: [reply?.ended == true, scene == .active]) { if reply?.ended == true { await read() } }
        .onChange(of: ids.last) { settle() }
        // Waiting was stopped for a reply Claude may still finish: the record is looked
        // at again, for ten minutes, until it shows what came of it.
        .task(id: dropped) {
            for _ in 0..<75 {
                try? await Task.sleep(for: .seconds(8))
                guard dropped != nil, !Task.isCancelled else { return }
                await book.loadTalk(quiet: true)
            }
            // Not promised for longer than it is looked for.
            if !Task.isCancelled { dropped = nil }
        }
        // Words that were not sent are back in the box: a reply Claude never had, with
        // why, or what was typed on the card before it was put away.
        .onChange(of: voice.returned[thread], initial: true) { _, back in
            guard let back else { return }
            let typed = (book.ledger.drafts[thread] ?? "").trimmed
            // What has been typed since is kept under them, not thrown away for them.
            book.ledger.drafts[thread] = typed.isEmpty || typed == back.words ? back.words : back.words + "\n" + typed
            book.ledger.unsent[thread] = back.why.map { (back.unsent ? "That was not sent. " : "") + $0 }
            voice.restored(in: thread)
        }
        .onChange(of: announcement(reply)) { _, text in
            if !text.isEmpty { AccessibilityNotification.Announcement(text).post() }
        }
    }

    /// Reads the conversation again, and lets go of a reply the record now holds.
    private func read() async {
        await book.loadTalk()
        settle()
    }

    /// A reply that has ended waits to be read only until the record shows it here.
    private func settle() {
        let talk = book.ledger.talk
        guard scene == .active, let turn = voice.turn(in: thread, of: talk?.turns.map(\.id) ?? []) else { return }
        if recorded(turn, in: talk) { voice.seen() }
    }

    /// The record shows what a reply came to, so the page shows it from there. A
    /// computer that names no entry for it is taken to have recorded it when the
    /// latest request it holds is these words: until then the answer stays as it came.
    private func recorded(_ turn: Voice.Live, in talk: Talk?) -> Bool {
        guard turn.ended, let talk else { return false }
        if let entry = turn.entry { return talk.turns.contains { $0.id == entry } }
        return talk.latest.asked == turn.words
    }

    /// Puts a request at the top of the page, or as near it as the end of the
    /// conversation allows: an answer longer than the page is read from its
    /// first line, and a short one sits at the foot with what came before it.
    private func place(_ reader: ScrollViewProxy, at id: String, moving: Bool) {
        placed = true
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(60))
            withAnimation(moving && !reduceMotion ? .easeOut(duration: 0.2) : nil) { reader.scrollTo(id, anchor: .top) }
        }
    }

    private func latest(_ reader: ScrollViewProxy) {
        Task { @MainActor in
            // Once what was added has been laid out: before that, the end is where it used to be.
            try? await Task.sleep(for: .milliseconds(60))
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { reader.scrollTo(Self.end, anchor: .bottom) }
        }
    }

    /// What a screen reader is told as a reply goes on: that it was sent, each
    /// thing Claude does, and what it answered.
    private func announcement(_ reply: Voice.Live?) -> String {
        guard let reply else { return "" }
        if reply.ended {
            let said = [reply.said, reply.question].compactMap { $0 }.joined(separator: " ")
            return said.isEmpty ? "" : (reply.failed ? "Claude could not finish. " : "Claude said: ") + spoken(said)
        }
        if reply.lost { return "Your computer can’t be reached. Claude may still be working." }
        return reply.steps.last ?? "Sent. Claude is working."
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
    }

    private func chip(_ title: String, _ image: String, strong: Bool = false) -> some View {
        HStack(spacing: 7) {
            Image(systemName: image).font(.footnote.weight(.semibold))
            Text(title).fontWeight(.semibold).lineLimit(1)
        }
        .font(.subheadline).padding(.horizontal, 14).frame(minHeight: 44)
        .foregroundStyle(strong ? theme.panel : theme.ink)
        .background(strong ? theme.ink : .clear, in: RoundedRectangle(cornerRadius: 11))
        .overlay { if !strong { RoundedRectangle(cornerRadius: 11).stroke(theme.border) } }
        .contentShape(Rectangle())
    }

    // ── Which conversation ──────────────────────────────────────────────────

    /// Stays at the top: what the conversation began with, and how long it is. Back is on the rail.
    private func head(_ talk: Talk?) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                // Back is on the rail, beside this: the line is the conversation's name.
                VStack(alignment: .leading, spacing: 1) {
                    Text(talk?.subject ?? "Conversation").font(.subheadline.weight(.semibold)).foregroundStyle(theme.ink).lineLimit(1)
                    if let length = talk?.length {
                        Text(length).font(.caption).foregroundStyle(theme.muted)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: 650, minHeight: 44, alignment: .leading)
            .padding(.horizontal, wide ? 24 : 20).padding(.top, -lift)
            .frame(maxWidth: .infinity)
            theme.border.frame(height: 1)
        }
        .background(theme.panel)
    }

    // ── A turn ──────────────────────────────────────────────────────────────

    /// What was asked, to the right, as the person's own.
    private func asked(_ text: String, faint: Bool = false, struck: Bool = false) -> some View {
        HStack(spacing: 0) {
            Spacer(minLength: 44)
            Text(text).font(.body).foregroundStyle(struck ? theme.muted : theme.ink).strikethrough(struck, color: theme.muted)
                .textSelection(.enabled)
                .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 14).padding(.vertical, 10)
                .background(theme.active.opacity(faint ? 0.6 : 1), in: RoundedRectangle(cornerRadius: 18))
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("You asked: \(text)")
    }

    /// The day when it is not the day of the turn before, and the time.
    private func when(_ entry: Past, after: Past?) -> String? {
        guard let date = entry.date else { return nil }
        let time = date.formatted(.dateTime.hour().minute())
        if let before = after?.date, Calendar.current.isDate(before, inSameDayAs: date) { return time }
        if Calendar.current.isDateInToday(date) { return "Today, \(time)" }
        if Calendar.current.isDateInYesterday(date) { return "Yesterday, \(time)" }
        let sameYear = Calendar.current.component(.year, from: date) == Calendar.current.component(.year, from: .now)
        return date.formatted(sameYear ? .dateTime.weekday(.abbreviated).day().month(.abbreviated) : .dateTime.day().month(.abbreviated).year()) + ", \(time)"
    }

    private func speaker(_ model: String?) -> some View {
        Text(["Claude", model].compactMap { $0 }.joined(separator: " ").uppercased())
            .font(.caption2.weight(.semibold)).tracking(0.7).foregroundStyle(theme.muted)
            .accessibilityHidden(true)
    }

    /// The words as they are read out: without the marks that set them in bold or as a link.
    private func spoken(_ text: String) -> String { String(Markdown.inline(text).characters) }

    @ViewBuilder private func turn(_ entry: Past, after: Past?, _ ledger: Ledger) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let when = when(entry, after: after) {
                Text(when).font(.caption).monospacedDigit().foregroundStyle(theme.muted)
                    .frame(maxWidth: .infinity, alignment: .trailing).padding(.trailing, 4)
            }
            asked(entry.asked, struck: entry.undone)
            if !entry.images.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        Spacer(minLength: 0)
                        ForEach(entry.images, id: \.self) { Sent(path: $0) }
                    }.frame(maxWidth: .infinity, alignment: .trailing)
                }.scrollIndicators(.hidden)
            }
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    speaker(entry.by)
                    if let ending = entry.ending {
                        Text(ending.uppercased()).font(.caption2.weight(.semibold)).tracking(0.7)
                            .foregroundStyle(entry.outcome == "failed" ? theme.late : theme.muted)
                    }
                }
                if let said = entry.said {
                    Text(Markdown.inline(said)).font(.body).lineSpacing(3)
                        .foregroundStyle(entry.undone ? theme.muted : entry.outcome == "failed" ? theme.late : theme.prose)
                        .textSelection(.enabled).tint(theme.link)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel((entry.outcome == "failed" ? "Claude could not finish: " : "Claude said: ") + spoken(said))
                }
                if let question = entry.question?.trimmed, !question.isEmpty {
                    Text(Markdown.inline(question)).font(.body.weight(.semibold)).lineSpacing(3).foregroundStyle(theme.ink)
                        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel("Claude asked: " + spoken(question))
                }
                if !entry.notes.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(entry.notes.enumerated()), id: \.element.id) { index, touched in
                            if index > 0 { theme.border.frame(height: 1).padding(.leading, 42) }
                            Button {
                                Task { await book.run { try await book.visitPast(touched.path) } }
                            } label: {
                                HStack(spacing: 8) {
                                    Image(systemName: touched.opens ? "doc.text" : "doc.badge.ellipsis").font(.footnote).frame(width: 22)
                                        .foregroundStyle(theme.muted)
                                    Text(touched.title).foregroundStyle(touched.opens && !entry.undone ? theme.link : theme.muted).lineLimit(2)
                                        .multilineTextAlignment(.leading)
                                    Spacer(minLength: 0)
                                    Text(touched.label).font(.caption).foregroundStyle(theme.muted)
                                }
                                .font(.subheadline).padding(.horizontal, 12).frame(minHeight: 44).contentShape(Rectangle())
                            }
                            .disabled(!touched.opens || entry.undone)
                            .accessibilityLabel("\(touched.title), \(touched.label.lowercased())")
                            .accessibilityHint(touched.opens && !entry.undone ? "Opens the note" : "")
                        }
                    }
                    .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).stroke(theme.border) }
                    .padding(.top, 2)
                }
                if let refused = ledger.refusals[entry.id] {
                    Text(refused).font(.footnote).foregroundStyle(theme.late).fixedSize(horizontal: false, vertical: true)
                }
                if entry.canTakeBack { takeBack(entry, ledger) }
            }
        }
        // Room over it for when it is put at the top of the page (`place`).
        .padding(.top, 8).padding(.bottom, 18)
        .id(entry.id)
    }

    /// Pressed once it asks, in its own place; pressed again it does.
    @ViewBuilder private func takeBack(_ entry: Past, _ ledger: Ledger) -> some View {
        let busy = ledger.takingBack == entry.id
        HStack(spacing: 10) {
            if asking == entry.id {
                Button {
                    asking = nil
                    Task { await book.takeBack(entry) }
                } label: { chip("Take it back", "arrow.uturn.backward", strong: true) }
                Button { asking = nil } label: { chip("Keep it", "xmark") }
            } else {
                Button { asking = entry.id } label: {
                    HStack(spacing: 7) {
                        if busy { ProgressView() } else { Image(systemName: "arrow.uturn.backward").font(.footnote.weight(.semibold)) }
                        Text(busy ? "Taking it back" : "Take back").fontWeight(.semibold)
                    }.font(.subheadline).foregroundStyle(theme.accent).frame(minHeight: 44).contentShape(Rectangle())
                }
                .disabled(ledger.takingBack != nil)
                .accessibilityHint("Undoes what this request changed and leaves everything since")
            }
            Spacer(minLength: 0)
        }
    }

    // ── The turn in hand ────────────────────────────────────────────────────

    /// What was just sent, and what Claude is doing with it. Once it has ended
    /// it says what it came to, until the record has been read and shows that.
    private func pending(_ live: Voice.Live) -> some View {
        // The computer names the model it is running on as its first step.
        let doing = live.steps.filter { !$0.hasPrefix("Asking ") }
        let stopping = live.steps == ["Stopping"]
        return VStack(alignment: .leading, spacing: 10) {
            if !live.words.isEmpty { asked(live.words, faint: !live.ended) }
            VStack(alignment: .leading, spacing: 8) {
                // Named as the record will name it: by the model chosen on this phone.
                speaker(voice.assistant().map { $0.prefix(1).uppercased() + $0.dropFirst() })
                if live.ended {
                    if live.said == "Stopped.", live.question == nil {
                        note("Stopped.")
                    } else if let said = live.said, !said.isEmpty {
                        Text(Markdown.inline(said)).font(.body).lineSpacing(3).foregroundStyle(live.failed ? theme.late : theme.prose)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                    if let question = live.question, !question.isEmpty {
                        Text(Markdown.inline(question)).font(.body.weight(.semibold)).lineSpacing(3).foregroundStyle(theme.ink)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                } else if live.lost {
                    Label("Your computer can’t be reached. Claude may still be working on this. What it comes to shows here when the computer is back.",
                          systemImage: "wifi.slash")
                        .font(.subheadline).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
                    // Nothing on the phone waits for it: this only takes it off the page until then.
                    Button {
                        dropped = live.words
                        voice.stopWaiting()
                    } label: { chip("Stop waiting", "xmark") }
                        .accessibilityHint("Stops waiting for it here. Claude is not stopped: if it finishes, the answer is in this conversation when your computer is back.")
                } else {
                    if doing.count > 1 {
                        VStack(alignment: .leading, spacing: 5) {
                            ForEach(Array(doing.dropLast().enumerated()), id: \.offset) { _, step in
                                Label(step, systemImage: "checkmark").font(.footnote).foregroundStyle(theme.muted).lineLimit(1)
                            }
                        }
                    }
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        Text(stopping ? "Stopping" : doing.isEmpty ? "Working on it" : doing[doing.count - 1])
                            .font(.body).foregroundStyle(theme.prose).lineLimit(2)
                        Spacer(minLength: 0)
                        Button { voice.stop() } label: {
                            Text("Stop").font(.subheadline.weight(.semibold)).foregroundStyle(stopping ? theme.muted : theme.accent)
                                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        .disabled(stopping)
                        .accessibilityHint(live.stoppable ? "Stops Claude. What it has already written is kept."
                                           : "Gives this reply up and puts the words back in the box.")
                    }
                    if doing.isEmpty, !stopping {
                        note("This can take a minute. It carries on if you leave this page or the app.")
                    }
                }
            }
        }
        .padding(.bottom, 12)
        .accessibilityElement(children: .contain)
    }

    /// A reply kept on this phone because the computer could not be reached.
    private func kept(_ item: Outbox.Item) -> some View {
        VStack(alignment: .trailing, spacing: 6) {
            asked(item.title, faint: true)
            Label(item.taken || item.unsure ? item.standing : (item.stuck ?? "Kept on this phone. It is sent when your computer can be reached."),
                  systemImage: item.taken ? "ellipsis.bubble" : item.held ? "exclamationmark.circle" : "tray.and.arrow.up")
                .font(.footnote).foregroundStyle(item.held ? theme.late : theme.muted)
                .multilineTextAlignment(.trailing).fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .trailing).padding(.trailing, 4)
            if item.held {
                HStack(spacing: 8) {
                    Button { outbox.discard(item.id) } label: { chip("Discard", "trash") }
                    Button { outbox.retry(item.id) } label: { chip("Send again", "arrow.clockwise", strong: true) }
                }
                .padding(.top, 2)
            }
        }
        .padding(.bottom, 20)
    }
}

// ── Going on ────────────────────────────────────────────────────────────────

/// The place to go on from: the reply box, or why there is none. It is a view
/// of its own so that typing in it redraws the box and not the conversation.
private struct Foot: View {
    let thread: String
    /// The request a reply goes on from. Nil until the conversation has been read.
    let latest: Past?
    let canGoOn: Bool
    let wide: Bool
    /// The reply in hand is this conversation's.
    let mine: Bool
    /// A reply waits on this phone to be sent.
    let kept: Bool
    /// What was being waited for when waiting for it was stopped.
    let dropped: String?
    /// Goes to an answer that arrived below while something further up was being read.
    let below: (() -> Void)?
    var typing: FocusState<Bool>.Binding
    /// A reply is being made, typed, said or with something attached: the page
    /// follows what comes of it.
    let sent: () -> Void
    @Environment(Workspace.self) private var book
    @Environment(Voice.self) private var voice
    @Environment(\.cortex) private var theme

    /// What is being typed to go on with. It is kept through a look at a note and back.
    private var words: Binding<String> {
        Binding(get: { book.ledger.drafts[thread] ?? "" }, set: { typed in
            book.ledger.drafts[thread] = typed
            // Why the words were not sent goes with them when they are cleared away.
            if typed.trimmed.isEmpty { book.ledger.unsent[thread] = nil }
        })
    }

    var body: some View {
        VStack(spacing: 0) {
            theme.border.frame(height: 1)
            if !canGoOn {
                note("The Cortex on your computer is older than this one and cannot go on with a conversation. Update it to reply here.")
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 12)
            } else if voice.assistant() == nil {
                note("The assistant is switched off on this phone. Turn it on under More options to reply.")
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 20).padding(.vertical, 12)
            } else if let latest {
                VStack(alignment: .leading, spacing: 0) {
                    if let below {
                        Button(action: below) {
                            Label("New answer below", systemImage: "arrow.down").font(.footnote.weight(.semibold)).foregroundStyle(theme.accent)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.horizontal, 8).contentShape(Rectangle())
                        }
                    }
                    // Why the words in the box were not sent. Kept with them through a look at a note and back.
                    if let refusal = book.ledger.unsent[thread] {
                        Text(refusal).font(.footnote).foregroundStyle(theme.late)
                            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8).padding(.top, 10)
                    } else if voice.engaged, !mine {
                        // Said where it can be seen with words in the box: the box's own line is hidden then.
                        line("Claude is busy with another request. This can be sent when that is done.", "hourglass")
                    } else if let dropped, !dropped.isEmpty {
                        line("Not waiting for “\(dropped)” any more. If Claude finishes it, the answer shows here when your computer is back.", "wifi.slash")
                    } else if book.offline, !kept {
                        // A reply that is already waiting says this itself.
                        line("Your computer can’t be reached. A reply is kept on this phone and sent when it can be.", "wifi.slash")
                    }
                    box(latest)
                }
                .frame(maxWidth: 650)
                .padding(.horizontal, wide ? 18 : 12)
                .frame(maxWidth: .infinity)
            }
        }
        .background(theme.panel)
        .buttonStyle(.plain)
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.subheadline).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
    }

    private func line(_ text: String, _ image: String) -> some View {
        Label(text, systemImage: image).font(.footnote).foregroundStyle(theme.muted)
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, 8).padding(.top, 10)
    }

    private func box(_ latest: Past) -> some View {
        let empty = words.wrappedValue.trimmed.isEmpty
        // One request at a time: nothing is taken while Claude has another, here or elsewhere.
        let held = !voice.free
        // A question is answered until a reply to it is on its way.
        let answering = latest.asks != nil && !mine && !kept
        return HStack(alignment: .bottom, spacing: 6) {
            round("paperclip", "Add a photo or a file", off: held) {
                typing.wrappedValue = false
                sent()
                // What was typed goes to the card with it, and comes back if the card is put away.
                voice.goOn(with: latest.id, asked: latest.asked, in: thread, draft: words.wrappedValue)
                if voice.following?.thread == thread { words.wrappedValue = "" }
            }
            TextField(mine && held ? "Claude is working" : voice.engaged ? "Claude is busy" : answering ? "Answer Claude" : "Reply to Claude",
                      text: words, axis: .vertical)
                .lineLimit(1...5).focused(typing)
                .padding(.horizontal, 14).padding(.vertical, 11)
                .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 22))
                .overlay {
                    RoundedRectangle(cornerRadius: 22).stroke(typing.wrappedValue ? theme.accent : theme.border, lineWidth: typing.wrappedValue ? 1.5 : 1)
                }
                .accessibilityHint("Goes on with this conversation")
            if empty {
                round("mic", "Say it", off: held) {
                    typing.wrappedValue = false
                    sent()
                    Task { await voice.sayOn(with: latest.id, asked: latest.asked, in: thread) }
                }
            } else {
                Button { send(latest) } label: {
                    Image(systemName: "arrow.up").font(.body.weight(.bold)).foregroundStyle(held ? theme.muted : theme.onAccent)
                        .frame(width: 36, height: 36).background(held ? theme.ink.opacity(0.08) : theme.accent, in: Circle())
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .disabled(held)
                .accessibilityLabel("Send")
                .accessibilityHint(held ? "Waits until Claude has finished what it is doing" : "Claude goes on from here with what you typed")
            }
        }
        .padding(.vertical, 8)
    }

    private func round(_ image: String, _ label: String, off: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: image).font(.body.weight(.medium)).foregroundStyle(theme.muted.opacity(off ? 0.4 : 1))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .disabled(off)
        .accessibilityLabel(label)
    }

    /// The words leave the box only when they have been taken.
    private func send(_ latest: Past) {
        guard voice.send(words.wrappedValue, to: latest.id, asked: latest.asked, in: thread) else { return }
        words.wrappedValue = ""
        sent()
        // The room goes to what Claude is doing with it.
        typing.wrappedValue = false
    }
}

/// A picture that was sent with a request, small, fetched when it comes into view.
private struct Sent: View {
    let path: String
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @State private var picture: UIImage?
    @State private var missing = false
    /// It has come into view: a long conversation does not fetch every picture as it opens.
    @State private var seen = false

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFill()
            } else if missing {
                Image(systemName: "photo").foregroundStyle(theme.muted)
            } else {
                ProgressView()
            }
        }
        .frame(width: 96, height: 96)
        .background(theme.active.opacity(0.5))
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .accessibilityLabel(missing ? "A picture that is on your computer" : "A picture sent with it")
        .onScrollVisibilityChange(threshold: 0.01) { visible in if visible { seen = true } }
        .task(id: seen ? path : nil) {
            guard seen else { return }
            guard picture == nil else { return }
            if let data = await book.asset(path), let image = UIImage(data: data) {
                picture = await image.byPreparingThumbnail(ofSize: CGSize(width: 288, height: 288)) ?? image
            } else { missing = true }
        }
    }
}
