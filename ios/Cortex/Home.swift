import SwiftUI

/// The page a vault opens on: what there is to do, as one list, then the
/// notes last opened and the last conversation with Claude. The tasks are the
/// dated checkboxes and task notes the computer finds in the vault; nothing
/// here is kept apart from the notes.
struct Home: View {
    let wide: Bool
    var lift: CGFloat = 0
    @Environment(Workspace.self) var book
    @Environment(Voice.self) private var voice
    @Environment(\.cortex) var theme
    @State private var adding = false
    @State private var returning = false
    /// The task whose calendar is open under it, to move it to another day.
    @State private var moving: String?

    var body: some View {
        @Bindable var book = book
        // Like a note, Home is the whole pane and scrolls through the bands
        // the system keeps clear at the top and the foot of the display.
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if book.allTasks { everything } else { today }
            }
            .frame(maxWidth: 650, alignment: .leading)
            .padding(.horizontal, wide ? 24 : 20).padding(.top, -lift).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .refreshable {
            if book.server == nil { await book.loadAgenda() }
            else { await book.sync() }
        }
        .edgeFade(theme.panel)
        .background(theme.panel)
        .buttonStyle(.plain)
        // The notes were read again, here or after a change on the computer.
        .task(id: book.revision) {
            await book.loadAgenda()
            // The latest conversation with Claude has a row here.
            if book.server != nil, !book.offline { await book.loadHistory() }
        }
        .sheet(isPresented: $adding) { NewTask() }
        .alert(question, isPresented: Binding(get: { book.consent != nil }, set: { if !$0 { book.consent = nil } }),
               presenting: book.consent) { asked in
            Button("Save and continue") {
                Task {
                    await book.run {
                        switch asked.step {
                        case .done(let item): try await book.finish(item, checkpoint: true)
                        case .undo(let revision): try await book.takeBack(revision: revision)
                        }
                    }
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: { asked in
            Text("The version will include everyone’s edits to this note under your name.\n\n" + asked.path)
        }
    }

    private var question: String {
        if case .undo = book.consent?.step { return "Save a version of this note before reopening the task?" }
        return "Save a version of this note and mark the task done?"
    }

    // MARK: Home

    @ViewBuilder private var today: some View {
        let agenda = book.agenda
        heading(Date.now.formatted(.dateTime.weekday(.wide).month(.wide).day()),
                Agenda.greeting(hour: Calendar.current.component(.hour, from: .now)))
        CopyLine().padding(.bottom, 6)
        todo(agenda)
        if let agenda { postponed(agenda) }
        let notes = book.recentNotes(omit: nil)
        if !notes.isEmpty {
            Text("Recent notes").font(.headline).foregroundStyle(theme.muted)
                .padding(.top, 26).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
            ForEach(notes) { note($0) }
        }
        // The last conversation with Claude is the last thing on the page.
        if let talk = Talk.gather(book.ledger.entries).first { withClaude(talk) }
    }

    private func heading(_ above: String, _ title: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(above).font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44)
            Text(title).font(theme.font(34, .largeTitle, bold: true)).accessibilityAddTraits(.isHeader)
        }.padding(.bottom, 14)
    }

    /// What there is to do, as one list: every task a line like the next, to
    /// tick, open or put off. Adding one is the list's last line.
    @ViewBuilder private func todo(_ agenda: Agenda?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("To do").font(.headline).accessibilityAddTraits(.isHeader)
            if agenda == nil && book.agendaProblem == nil { ProgressView().controlSize(.small) }
            Spacer(minLength: 8)
            if let agenda, !agenda.isEmpty || !agenda.postponed.isEmpty {
                Button { book.allTasks = true } label: {
                    HStack(spacing: 4) {
                        Text("All tasks")
                        Image(systemName: "chevron.right").font(.caption2)
                    }.font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44).contentShape(Rectangle())
                }
            }
        }
        .frame(minHeight: 44)
        if let done = book.undo, !book.offline { finished(done).padding(.bottom, 4) }
        if let problem = book.agendaProblem {
            VStack(alignment: .leading, spacing: 6) {
                Text("Your tasks couldn’t be read. " + problem).font(.subheadline).foregroundStyle(theme.muted)
                link("Try again") { Task { await book.loadAgenda() } }
            }
        }
        if let agenda {
            if agenda.inbox.isEmpty {
                Text(!agenda.postponed.isEmpty ? "Nothing else for today." : agenda.isEmpty ? "You’re all caught up." : "Nothing with a deadline.")
                    .font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44)
            }
            ForEach(agenda.inbox) { row($0, in: agenda) }
            if agenda.left > 0 { link("\(agenda.left) more due") { book.allTasks = true } }
        }
        // Nothing is added while only the copy is on show.
        if !book.offline { link("Add a task", leading: "plus") { adding = true } }
    }

    private func canFinish(_ item: Commitment) -> Bool { item.actionable == true && book.canFinish }

    private func open(_ item: Commitment?, _ resume: Entry?) {
        Task {
            await book.run {
                if let item { try await book.visit(item) }
                else if let resume { try await book.open(resume.path, fromHome: true) }
            }
        }
    }

    private func finish(_ item: Commitment) {
        Task { await book.run { try await book.finish(item) } }
    }

    // MARK: Tasks

    private func row(_ item: Commitment, in agenda: Agenda) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 2) {
                if canFinish(item) {
                    Button { finish(item) } label: {
                        Image(systemName: "circle").font(.title3).foregroundStyle(theme.muted)
                            .frame(width: 40, height: 44).contentShape(Rectangle())
                    }.accessibilityLabel("Mark done: " + item.title)
                }
                Button { open(item, nil) } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(item.title).lineLimit(3).multilineTextAlignment(.leading)
                        let label = (item.key == agenda.focus ? ["Focus"] : []) + [agenda.label(item)].filter { !$0.isEmpty }
                        if !label.isEmpty {
                            Text(label.joined(separator: " · ")).font(.footnote)
                                .foregroundStyle(agenda.late(item) ? theme.late : theme.muted)
                        }
                    }
                    .padding(.vertical, 9).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                options(item, in: agenda)
            }
            // The tick's glyph, not its touch area, lines up with the headings.
            .padding(.leading, canFinish(item) ? -8 : 0).padding(.trailing, -10)
            if moving == item.id { mover(item) }
            theme.border.frame(height: 1)
        }
    }

    private func options(_ item: Commitment, in agenda: Agenda) -> some View {
        Menu {
            Button("Open note", systemImage: "doc.text") { open(item, nil) }
            Button(item.key == agenda.focus ? "Unpin" : "Make my focus", systemImage: item.key == agenda.focus ? "pin.slash" : "pin") {
                book.pin(item)
            }
            Button("Not today", systemImage: "moon.zzz") { book.postpone(item) }
            Button("Move to another day", systemImage: "calendar") { moving = item.id }.disabled(book.offline)
        } label: {
            Image(systemName: "ellipsis").foregroundStyle(theme.muted).accessibilityHidden(true)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("Options for " + item.title)
    }

    /// The calendar a task is moved on, under the task: its day is written
    /// where the task is, in its note.
    private func mover(_ item: Commitment) -> some View {
        DuePicker(day: item.date, pick: { day in
            moving = nil
            Task { await book.run { try await book.move(item, to: day) } }
        }, close: { moving = nil })
    }

    private func finished(_ done: Completion) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "checkmark.circle.fill").foregroundStyle(theme.accent)
            Text("Done: " + done.title).lineLimit(1).foregroundStyle(theme.muted)
            Spacer(minLength: 4)
            Button("Undo") { Task { await book.run { try await book.takeBack() } } }
                .fontWeight(.semibold).foregroundStyle(theme.accent).frame(minWidth: 44, minHeight: 44)
            Button { book.forgetUndo() } label: {
                Image(systemName: "xmark").font(.footnote).foregroundStyle(theme.muted)
                    .frame(width: 36, height: 44).contentShape(Rectangle())
            }.accessibilityLabel("Dismiss")
        }
        .font(.subheadline).padding(.leading, 12)
        .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 12))
        .padding(.top, 12)
    }

    @ViewBuilder private func postponed(_ agenda: Agenda) -> some View {
        let count = agenda.postponed.count
        if count > 0 {
            Button { returning.toggle() } label: {
                HStack(spacing: 6) {
                    Image(systemName: returning ? "chevron.down" : "chevron.right").font(.caption2).frame(width: 12)
                    Text("\(count) \(count == 1 ? "task" : "tasks") back tomorrow")
                    Spacer(minLength: 0)
                }.font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44).contentShape(Rectangle())
            }
            .padding(.top, 6)
            .accessibilityValue(returning ? "Expanded" : "Collapsed")
            if returning {
                ForEach(agenda.postponed) { item in
                    HStack(spacing: 8) {
                        Button { open(item, nil) } label: {
                            Text(item.title).lineLimit(2).multilineTextAlignment(.leading)
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                        }
                        Button("Bring back") { book.bringBack(item) }
                            .font(.subheadline.weight(.semibold)).foregroundStyle(theme.accent).frame(minHeight: 44)
                    }.padding(.leading, 18)
                }
            }
        }
    }

    // MARK: All tasks

    @ViewBuilder private var everything: some View {
        // Back is with the other controls in the toolbar, and adding is at the trailing end.
        Text("Home").font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44)
        HStack(alignment: .firstTextBaseline) {
            Text("All tasks").font(theme.font(34, .largeTitle, bold: true)).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            link("Add a task", leading: "plus") { adding = true }
        }.padding(.bottom, 6)
        if let done = book.undo, !book.offline { finished(done) }
        if let agenda = book.agenda {
            section("Due today", agenda.dueToday, in: agenda)
            section("Overdue", agenda.overdue, in: agenda)
            section("Coming up", agenda.comingUp, in: agenda)
            section("No deadline", agenda.undated, in: agenda)
            if agenda.isEmpty && agenda.postponed.isEmpty {
                Text("No open tasks.").foregroundStyle(theme.muted).padding(.top, 14)
            }
            postponed(agenda)
        } else if let problem = book.agendaProblem {
            Text("Your tasks couldn’t be read. " + problem).font(.subheadline).foregroundStyle(theme.muted).padding(.top, 14)
            link("Try again") { Task { await book.loadAgenda() } }
        } else {
            ProgressView().padding(.top, 20)
        }
    }

    @ViewBuilder private func section(_ title: String, _ items: [Commitment], in agenda: Agenda) -> some View {
        if !items.isEmpty {
            Text(title).font(.headline).padding(.top, 20).padding(.bottom, 2).accessibilityAddTraits(.isHeader)
            ForEach(items) { row($0, in: agenda) }
        }
    }

    // MARK: Claude

    /// The conversation last spoken in, to read again or go on with, and the way to the rest.
    @ViewBuilder private func withClaude(_ talk: Talk) -> some View {
        let latest = talk.latest
        let asked = latest.asks.map(Past.plain)
        // Words to go on with it that Claude never answered wait in its box: said here, where
        // the phone goes when its computer is started again under a reply.
        let waiting = voice.returned[talk.id] != nil || book.ledger.unsent[talk.id] != nil
        HStack(alignment: .firstTextBaseline) {
            Text("With Claude").font(.headline).foregroundStyle(theme.muted).accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            Button { book.showHistory() } label: {
                HStack(spacing: 4) {
                    Text("All conversations")
                    Image(systemName: "chevron.right").font(.caption2)
                }.font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44).contentShape(Rectangle())
            }
        }.padding(.top, 20)
        Button { book.showTalk(talk.id, fromHome: true) } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: asked == nil ? "text.bubble" : "questionmark.bubble").font(.footnote).foregroundStyle(theme.accent)
                    .frame(width: 34, height: 34)
                    .background(theme.accent.opacity(0.11), in: RoundedRectangle(cornerRadius: 9))
                VStack(alignment: .leading, spacing: 3) {
                    Text(talk.subject).lineLimit(2).multilineTextAlignment(.leading)
                    if let said = latest.preview {
                        // A question it is waiting on is said as one.
                        Text(said).font(.subheadline).foregroundStyle(asked == nil ? theme.muted : theme.ink).lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                    if waiting {
                        Label("Your reply was not answered. It is in the box to send again.", systemImage: "exclamationmark.circle")
                            .font(.footnote).foregroundStyle(theme.late).multilineTextAlignment(.leading)
                    }
                    Text(([asked == nil ? nil : "Claude asked", talk.length, latest.date?.formatted(.relative(presentation: .named))] as [String?])
                        .compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(theme.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
            }.padding(.vertical, 6).frame(minHeight: 48).contentShape(Rectangle())
        }
        .accessibilityHint("Opens the conversation, to read all of it or go on with it")
    }

    // MARK: Notes

    private func note(_ entry: Entry) -> some View {
        Button {
            Task { await book.run { try await book.open(entry.path, fromHome: true) } }
        } label: {
            HStack(spacing: 12) {
                Group {
                    if let icon = entry.icon, icon.count == 1 { Text(icon) }
                    else { Image(systemName: "doc").font(.footnote).foregroundStyle(theme.accent) }
                }
                .frame(width: 34, height: 34)
                .background(theme.accent.opacity(0.11), in: RoundedRectangle(cornerRadius: 9))
                VStack(alignment: .leading, spacing: 2) {
                    Text(name(entry)).lineLimit(2).multilineTextAlignment(.leading)
                    Text(entry.folder + " · " + Date(timeIntervalSince1970: entry.modified).formatted(.relative(presentation: .named)))
                        .font(.footnote).foregroundStyle(theme.muted).lineLimit(1)
                }
                Spacer(minLength: 0)
            }.padding(.vertical, 6).frame(minHeight: 48).contentShape(Rectangle())
        }
        // Only the copy is on show, and this note is not in it.
        .opacity(book.readable(entry.path) ? 1 : 0.45)
    }

    /// A day's note is called by its day, written out.
    private func name(_ entry: Entry) -> String {
        guard entry.path.hasPrefix("notes/journal/"),
              let day = try? Date.ISO8601FormatStyle(timeZone: .current).year().month().day().parse(entry.title),
              entry.title.count == 10 else { return entry.title }
        return entry.path == book.todayPath ? "Today" : day.addingTimeInterval(12 * 3600).formatted(.dateTime.weekday(.wide).month(.wide).day())
    }

    // MARK: Buttons

    private func link(_ title: String, leading: String? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let leading { Image(systemName: leading).font(.footnote) }
                Text(title)
                if leading == nil { Image(systemName: "chevron.right").font(.caption2) }
            }.font(.subheadline.weight(.semibold)).foregroundStyle(theme.accent).frame(minHeight: 44).contentShape(Rectangle())
        }
    }
}

/// A task and the day it is due, written into today's note.
private struct NewTask: View {
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme
    @Environment(\.dismiss) var dismiss
    @State private var text = ""
    @State private var due = Journal.day()
    /// The calendar is open in the form, where the keyboard was.
    @State private var picking = false
    @State private var detent = PresentationDetent.medium
    @State private var failure: String?
    @State private var working = false
    @FocusState private var typing: Bool

    var body: some View {
        NavigationStack {
        // With its calendar open the form is taller than the outer screen.
        ScrollView {
        VStack(alignment: .leading, spacing: 14) {
            Text("Add a task").font(theme.font(28, .title, bold: true)).accessibilityAddTraits(.isHeader)
            TextField("What needs doing?", text: $text)
                .focused($typing).submitLabel(.done).onSubmit(add)
                .padding().background(theme.sidebar, in: RoundedRectangle(cornerRadius: 14))
            // The day is chosen in the form itself: nothing comes up over it.
            Text("Due").font(.footnote).foregroundStyle(theme.muted).padding(.bottom, -8)
            VStack(spacing: 0) {
                HStack(spacing: 6) {
                    ForEach([Journal.day(), Day.add(Journal.day(), 1)], id: \.self) { day in
                        Button(Due.label(day)) { due = day; picking = false }
                            .font(.subheadline.weight(due == day ? .semibold : .regular)).lineLimit(1).fixedSize()
                            .foregroundStyle(due == day ? theme.onAccent : theme.ink)
                            .padding(.horizontal, 12).frame(minHeight: 34)
                            .background(due == day ? theme.accent : theme.active, in: Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                            .accessibilityAddTraits(due == day ? .isSelected : [])
                    }
                    let other = Day.number(due).flatMap { at in Day.number(Journal.day()).map { at - $0 > 1 } } ?? false
                    Button {
                        picking.toggle()
                        if picking { typing = false; detent = .large }
                    } label: {
                        Label(other ? Day.friendly(due) : "Pick a day", systemImage: "calendar")
                            .font(.subheadline.weight(other ? .semibold : .regular)).lineLimit(1).fixedSize()
                            .foregroundStyle(other ? theme.onAccent : theme.ink)
                            .padding(.horizontal, 12).frame(minHeight: 34)
                            .background(other ? theme.accent : theme.active, in: Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(other ? "Due " + Day.friendly(due) : "Pick a day").accessibilityHint("Opens the calendar")
                    Spacer(minLength: 0)
                }
                .buttonStyle(.plain)
                if picking {
                    DuePicker(day: due, clearable: false, from: Calendar.current.startOfDay(for: .now), quick: false,
                              pick: { if let day = $0 { due = day }; picking = false }, close: { picking = false })
                }
            }
            .padding(.horizontal, 12).frame(minHeight: 52)
            .background(theme.sidebar, in: RoundedRectangle(cornerRadius: 14))
            if let failure { Text(failure).font(.subheadline).foregroundStyle(theme.late) }
            Text(book.server == nil ? "It goes into today’s note in the sample vault."
                 : "It goes into today’s note on your computer.")
                .font(.footnote).foregroundStyle(theme.muted)
        }
        .padding(.horizontal, 20).padding(.bottom, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        }
        .foregroundStyle(theme.ink)
        .background(theme.panel.ignoresSafeArea())
        .toolbar {
            // Both on the trailing side, as in a note being written.
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Cancel", systemImage: "xmark") { dismiss() }.disabled(working)
                Button("Add", systemImage: "checkmark") { add() }.disabled(text.trimmed.isEmpty || working)
            }
        }
        }
        .tint(theme.accent)
        .presentationDetents([.medium, .large], selection: $detent)
        .onAppear { typing = true }
    }

    private func add() {
        guard !text.trimmed.isEmpty, !working else { return }
        working = true
        Task {
            do {
                try await book.addTask(text, due: due)
                dismiss()
            } catch { failure = error.localizedDescription }
            working = false
        }
    }
}
