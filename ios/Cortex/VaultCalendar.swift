import SwiftUI

/// The calendar of the whole vault: a month with marks on each day for what
/// belongs to it, and the picked day's things under the month, or beside it
/// where the page has room for both. What is on a day is worked out by the
/// computer (see Datebook.swift); this draws it.
struct VaultCalendar: View {
    let wide: Bool
    var lift: CGFloat = 0
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @Environment(\.dynamicTypeSize) private var type
    @State private var width: CGFloat = 0
    /// The mark beside a group's name grows with its text.
    @ScaledMetric(relativeTo: .footnote) private var mark: CGFloat = 7
    /// The rows of a collection that names its rows for their days, to say what such a row holds.
    @State private var tables: [String: Held] = [:]
    /// The groups switched off with the chips under the month, kept between launches.
    @AppStorage(HiddenGroups.key) private var kept = Data()
    /// The groups of the picked day shown whole. A long group shows its first few until asked.
    @State private var opened: Set<String> = []

    private struct Held {
        var table: ViewTable
        var order: [String]
        var revision: Int
    }

    private struct Asked: Equatable {
        var month: String
        var revision: Int
        var vault: String
    }

    private struct Wanted: Equatable {
        var collections: [String]
        var revision: Int
    }

    var body: some View {
        let today = Journal.day()
        let month = book.calendarMonth, day = book.calendarDay
        let palette = Datebook.palette(book.entries.map(\.path))
        // Everything read, and what of it is showing: the month's marks and the
        // day's list are drawn from the second, the chips count the first.
        let hidden = HiddenGroups(kept).of(book.name)
        let shown = book.datebook.without(hidden)
        // Side by side only where the month and a day's list can each be read.
        let beside = (width > 0 ? width >= 560 : wide) && !type.isAccessibilitySize
        Group {
            if beside {
                HStack(alignment: .top, spacing: 0) {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            head(month, today: today)
                            grid(month, day: day, today: today, shown: shown, palette: palette)
                            chips(month, hidden: hidden, palette: palette)
                        }
                        .padding(.leading, 24).padding(.trailing, 16).padding(.top, -lift).padding(.bottom, 24)
                    }
                    .frame(width: min(340, max(280, width * 0.52)))
                    Kept(top: "summary") {
                        VStack(alignment: .leading, spacing: 0) {
                            things(on: day, today: today, shown: shown, hidden: hidden, palette: palette, beside: true)
                        }
                        .scrollTargetLayout()
                        .padding(.leading, 16).padding(.trailing, 24).padding(.top, -lift).padding(.bottom, 24)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            } else {
                Kept(top: "head") {
                    VStack(alignment: .leading, spacing: 0) {
                        head(month, today: today).id("head")
                        grid(month, day: day, today: today, shown: shown, palette: palette).id("month")
                        chips(month, hidden: hidden, palette: palette).id("groups")
                        things(on: day, today: today, shown: shown, hidden: hidden, palette: palette, beside: false)
                    }
                    .scrollTargetLayout()
                    .frame(maxWidth: 650, alignment: .leading)
                    .padding(.horizontal, wide ? 24 : 20).padding(.top, -lift).padding(.bottom, 24)
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .refreshable { await book.refreshCalendar() }
        .edgeFade(theme.panel)
        .background(theme.panel)
        .buttonStyle(.plain)
        // The month was turned, or the notes were read again.
        .task(id: Asked(month: month, revision: book.revision, vault: book.name)) { await book.loadCalendar() }
        .task(id: Wanted(collections: logs(on: day), revision: book.revision)) { await describe(logs(on: day)) }
        // Another day starts with its long groups folded again.
        .onChange(of: day) { opened = [] }
    }

    // MARK: The month

    /// What is showing, and at the trailing end what moves it, as in a collection's own calendar.
    private func head(_ month: String, today: String) -> some View {
        let away = book.calendarDay != today || month != Datebook.month(today)
        let moves = HStack(spacing: 0) {
            if away {
                Button { book.pick(today) } label: {
                    Text("Today").fontWeight(.semibold).lineLimit(1).padding(.horizontal, 8).frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityHint("Goes back to today")
            }
            Button { book.turnMonth(by: -1) } label: {
                Image(systemName: "chevron.left").fontWeight(.semibold).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Previous month")
            Button { book.turnMonth(by: 1) } label: {
                Image(systemName: "chevron.right").fontWeight(.semibold).frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("Next month")
        }
        .foregroundStyle(theme.accent)
        return VStack(alignment: .leading, spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    Text("Calendar").lineLimit(1).fixedSize()
                    if book.calendarReading > 0 && !book.datebook.knows(month) { ProgressView().controlSize(.small) }
                    Spacer(minLength: 8)
                    moves
                }
                HStack(spacing: 0) {
                    Spacer(minLength: 0)
                    moves
                }
            }
            // The arrow's glyph, not its touch area, lines up with the days under it.
            .font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44).padding(.trailing, -14)
            Text(Datebook.title(month)).font(theme.font(34, .largeTitle, bold: true)).accessibilityAddTraits(.isHeader)
        }
        .padding(.bottom, 12)
    }

    private func grid(_ month: String, day: String, today: String, shown: Datebook, palette: [String: Int]) -> some View {
        MonthGrid(month: month, picked: day, today: today, datebook: shown,
                  color: { color($0, palette) }, pick: { book.pick($0) }, turn: { book.turnMonth(by: $0) })
            // A month is seven columns whatever the text size: its numbers grow only as far as a column holds.
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }

    /// The month in figures, which is also what each colour of mark stands
    /// for: a chip for each group with something in the month. Pressed, a chip
    /// takes its group out of the month and out of the days' lists, and
    /// pressed again brings it back. A hidden group keeps its chip and its count.
    @ViewBuilder private func chips(_ month: String, hidden: Set<String>, palette: [String: Int]) -> some View {
        let groups = book.datebook.tally(month)
        if !groups.isEmpty {
            Flow(spacing: 8, line: 0) {
                ForEach(groups) { group in
                    let on = !hidden.contains(group.key)
                    Button { toggle(group.key) } label: {
                        HStack(spacing: 6) {
                            Dot(tone: on ? group.tone : .task, color: color(group.tone, palette), size: mark)
                            Text(group.name).strikethrough(!on).lineLimit(1).foregroundStyle(on ? theme.prose : theme.muted)
                            Text("\(group.count)").monospacedDigit().foregroundStyle(theme.muted)
                        }
                        .font(.footnote).padding(.horizontal, 11).frame(minHeight: 34)
                        .background(on ? theme.active : .clear, in: Capsule())
                        .overlay { if !on { Capsule().strokeBorder(theme.border, style: StrokeStyle(lineWidth: 1, dash: [4, 3])) } }
                        // The chip is as tall as a finger needs; what is drawn is a little less.
                        .padding(.vertical, 5).contentShape(Rectangle())
                    }
                    .accessibilityLabel("\(group.name), \(Datebook.things(group.count)) in \(Datebook.title(month))")
                    .accessibilityValue(on ? "Shown" : "Hidden")
                    .accessibilityHint(on ? "Hides this group in the calendar" : "Shows this group in the calendar")
                    .accessibilityAddTraits(.isToggle)
                }
            }
            .padding(.top, 10)
            .accessibilityElement(children: .contain).accessibilityLabel("Show or hide a group")
        }
    }

    private func toggle(_ group: String) {
        var groups = HiddenGroups(kept)
        groups.toggle(group, in: book.name)
        kept = groups.data
    }

    private func showEveryGroup() {
        var groups = HiddenGroups(kept)
        groups.clear(book.name)
        kept = groups.data
    }

    private func color(_ tone: Datebook.Tone, _ palette: [String: Int]) -> Color {
        switch tone {
        case .journal: theme.accent
        // Past the first hue, which is the blue an accent most often is.
        case .collection(let name): theme.series((palette[name] ?? 0) + 1)
        case .note: theme.muted
        case .task: theme.ink
        }
    }

    // MARK: The day

    @ViewBuilder private func things(on day: String, today: String, shown datebook: Datebook, hidden: Set<String>,
                                     palette: [String: Int], beside: Bool) -> some View {
        let path = book.journalPath(day)
        let lead = datebook.note(on: day, journal: path)
        let sections = datebook.sections(on: day, journal: path)
        // Today's note keeps its card with the journal hidden: the card is the way to the note.
        let carded = day == today && lead == nil && book.datebook.note(on: day, journal: path) != nil
        // What is on the day and not showing, which the list says so that a hidden thing is not taken for a missing one.
        let unseen = book.datebook.count(on: day, in: hidden) - (carded ? 1 : 0)
        let count = datebook.items(on: day).count
        let known = datebook.knows(Datebook.month(day))
        let date = Day.date(day)
        let summary = [day == today ? "Today" : nil, count > 0 ? Datebook.things(count) : nil].compactMap { $0 }.joined(separator: " · ")
        if beside {
            // Beside the month, the day is headed as the month is.
            Text(summary.isEmpty ? " " : summary).font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44).id("summary")
            Text(date.map { $0.formatted(.dateTime.weekday(.wide).day()) } ?? day)
                .font(theme.font(34, .largeTitle, bold: true)).lineLimit(1).minimumScaleFactor(0.7)
                .accessibilityLabel(date.map { Day.long($0) } ?? day).accessibilityAddTraits(.isHeader)
                .padding(.bottom, 12).id("day")
        } else {
            let name = Text(date.map { Day.long($0) } ?? day).font(.headline).accessibilityAddTraits(.isHeader)
            let said = Text(summary).font(.subheadline).foregroundStyle(theme.muted)
            // On one line where both fit; at the largest text sizes, one under the other.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    name.lineLimit(1)
                    Spacer(minLength: 8)
                    said.lineLimit(1)
                }
                VStack(alignment: .leading, spacing: 2) {
                    name
                    if !summary.isEmpty { said }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.top, 20).padding(.bottom, 8).id("day")
        }
        if let problem = book.calendarProblem { trouble(problem).id("trouble") }
        // Today's note leads today whether or not it has been started.
        if day == today {
            let started = book.entries.contains { $0.path == path }
            Button {
                Task { await book.run { try await book.today(fromCalendar: true) } }
            } label: {
                card(started ? "text.book.closed" : "plus", started ? "Today’s note" : "Start today’s note",
                     started ? why(lead, or: "Journal") : "Nothing is written in it yet")
            }
            .accessibilityHint(started ? "Opens the note" : "Starts the note and opens it")
            // A note is not started in the copy, and one that is not in it is not opened.
            .disabled(book.offline && !(started && book.readable(path)))
            .id("note")
        } else if let lead {
            Button { open(lead) } label: { card("text.book.closed", "Journal note", why(lead, or: "Written that day")) }
                .accessibilityHint("Opens the note")
                .id("note")
        }
        if !known {
            if book.calendarProblem == nil {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Reading the calendar").font(.subheadline).foregroundStyle(theme.muted)
                }
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading).id("reading")
            }
        } else if sections.isEmpty && lead == nil && unseen == 0 {
            Text(book.datebook.isEmpty(Datebook.month(day)) ? "Nothing is dated in \(Datebook.title(Datebook.month(day)))." : "Nothing on this day.")
                .font(.subheadline).foregroundStyle(theme.muted).padding(.vertical, 14).id("nothing")
        }
        ForEach(sections) { section in
            HStack(spacing: 7) {
                Dot(tone: section.tone, color: color(section.tone, palette), size: mark)
                Text(section.name).font(.footnote.weight(.semibold))
                if section.count > 1 { Text("\(section.count)").font(.footnote).foregroundStyle(theme.muted) }
            }
            .padding(.top, 18).padding(.bottom, 2)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(section.name), \(Datebook.things(section.count))").accessibilityAddTraits(.isHeader)
            .id("group " + section.id)
            let whole = opened.contains(section.id)
            let showing = Datebook.showing(section.items.count, opened: whole)
            ForEach(section.items.prefix(showing)) { row($0, on: day, today: today) }
            // Only a group long enough to fold has the line that folds it.
            if Datebook.showing(section.items.count, opened: false) < section.items.count {
                let more = section.items.count - showing
                Button {
                    if whole { opened.remove(section.id) } else { opened.insert(section.id) }
                } label: {
                    HStack(spacing: 6) {
                        Text(whole ? "Show fewer" : "Show \(more) more")
                        Image(systemName: whole ? "chevron.up" : "chevron.down").font(.caption.weight(.semibold)).accessibilityHidden(true)
                    }
                    .font(.subheadline.weight(.semibold)).foregroundStyle(theme.accent)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
                }
                .accessibilityLabel(whole ? "Show fewer in \(section.name)" : "Show \(more) more in \(section.name)")
                .id("more " + section.id)
            }
        }
        if known && unseen > 0 {
            let alone = sections.isEmpty && lead == nil && day != today
            VStack(alignment: .leading, spacing: 0) {
                Text(Datebook.hiddenLine(unseen, alone: alone)).font(alone ? .subheadline : .footnote).foregroundStyle(theme.muted)
                Button { showEveryGroup() } label: {
                    Text("Show every group").font(.subheadline.weight(.semibold)).foregroundStyle(theme.accent)
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
            }
            .padding(.top, 14).id("unseen")
        }
    }

    private func row(_ item: DayItem, on day: String, today: String) -> some View {
        // An open task on a day gone by is late.
        let late = item.kind == "task" && day < today
        let gist = gist(item)
        return VStack(spacing: 0) {
            Button { open(item) } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(Datebook.name(item, on: day)).lineLimit(3).multilineTextAlignment(.leading)
                    if let gist { Text(gist).font(.footnote).foregroundStyle(theme.prose).lineLimit(2).multilineTextAlignment(.leading) }
                    Text(Datebook.reason(item) + (late ? " · overdue" : "")).font(.footnote)
                        .foregroundStyle(late ? theme.late : theme.muted).multilineTextAlignment(.leading)
                }
                .padding(.vertical, 9).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
            }
            .accessibilityLabel(Datebook.spoken(item, on: day) + (gist.map { ", " + $0 } ?? "") + (late ? ", overdue" : ""))
            .accessibilityHint(item.kind == "row" ? "Opens the row" : "Opens the note")
            theme.border.frame(height: 1)
        }
    }

    /// The day's note, set apart from what else is on the day.
    private func card(_ icon: String, _ title: String, _ detail: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).font(.subheadline.weight(.semibold)).foregroundStyle(theme.accent)
                .frame(width: 34, height: 34)
                .background(theme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 9))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).fontWeight(.semibold).multilineTextAlignment(.leading)
                Text(detail).font(.footnote).foregroundStyle(theme.muted).multilineTextAlignment(.leading)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(theme.muted).accessibilityHidden(true)
        }
        .padding(12).frame(maxWidth: .infinity, minHeight: 58, alignment: .leading)
        .background(theme.accent.opacity(0.11), in: RoundedRectangle(cornerRadius: 14))
        .contentShape(Rectangle())
    }

    /// Why the day's note is on the day, past its being the day's note.
    private func why(_ lead: DayItem?, or plain: String) -> String {
        guard var lead else { return plain }
        lead.labels.removeAll { ["Journal", "Created", "Logged"].contains($0) }
        let reason = Datebook.reason(lead)
        return reason.isEmpty ? plain : reason
    }

    /// What went wrong, where the day's things would be, and the way to ask again.
    private func trouble(_ problem: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("The calendar couldn’t be read. " + problem).font(.subheadline).foregroundStyle(theme.muted)
            Button { Task { await book.refreshCalendar() } } label: {
                HStack(spacing: 5) {
                    Text("Try again")
                    if book.calendarReading > 0 || book.busy { ProgressView().controlSize(.small) }
                    else { Image(systemName: "chevron.right").font(.caption2) }
                }
                .font(.subheadline.weight(.semibold)).foregroundStyle(theme.accent).frame(minHeight: 44).contentShape(Rectangle())
            }
        }
        .padding(.bottom, 6)
    }

    private func open(_ item: DayItem) {
        Task { await book.run { try await book.visit(item) } }
    }

    // MARK: Rows named for their day

    /// The collections with a row on this day that is named for a day: a
    /// log's rows, which say what they hold only in their values.
    private func logs(on day: String) -> [String] {
        let hidden = HiddenGroups(kept).of(book.name)
        return Set(book.datebook.without(hidden).items(on: day).filter { $0.kind == "row" && Datebook.namedForDay($0) }.compactMap(\.collection)).sorted()
    }

    private func gist(_ item: DayItem) -> String? {
        guard item.kind == "row", Datebook.namedForDay(item), let collection = item.collection,
              let held = tables[collection], let id = Row.of(item.path)?.id else { return nil }
        return Datebook.gist(held.table, row: id, order: held.order)
    }

    private func describe(_ collections: [String]) async {
        guard book.hasDesktop else { return }
        let revision = book.revision
        for collection in collections where tables[collection]?.revision != revision {
            guard let table: ViewTable = try? await book.query("run_view", ["spec": "source: collections/\(collection)\ntype: table\n"]) else { continue }
            let order = await book.schema(collection).map(\.name)
            if Task.isCancelled { return }
            tables[collection] = Held(table: table, order: order, revision: revision)
        }
    }
}

/// The scrolling list of a day. It says what is at its top, so a long day is
/// where it was left after one of its things has been read, and the toolbar's
/// button, pressed with the calendar already up, starts it at its top again.
private struct Kept<Content: View>: View {
    @Environment(Workspace.self) private var book
    let top: String
    @ViewBuilder let content: Content
    @State private var position: String?

    var body: some View {
        ScrollViewReader { reader in
            ScrollView { content }
                .scrollPosition(id: $position, anchor: .top)
                .onChange(of: position) { _, value in
                    if let value { book.calendarAnchor = value }
                }
                .onChange(of: book.calendarAnchor) { _, kept in
                    if kept == nil { reader.scrollTo(top, anchor: .top) }
                }
                .onAppear {
                    if let kept = book.calendarAnchor { reader.scrollTo(kept, anchor: .top) }
                }
        }
    }
}

/// A mark for one thing: filled, or a ring for a task still open.
private struct Dot: View {
    let tone: Datebook.Tone
    let color: Color
    var size: CGFloat = 5

    var body: some View {
        Group {
            if tone == .task { Circle().strokeBorder(color, lineWidth: max(1.2, size * 0.24)) } else { Circle().fill(color) }
        }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

/// A month of days, Monday first. Under each number, a dot for each thing on
/// the day: a quiet day has one, a busy one a full row, and the colours say
/// what kinds of thing they are.
private struct MonthGrid: View {
    @Environment(\.cortex) private var theme
    let month: String
    let picked: String
    let today: String
    let datebook: Datebook
    let color: (Datebook.Tone) -> Color
    let pick: (String) -> Void
    let turn: (Int) -> Void
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1

    var body: some View {
        let weeks = Datebook.weeks(of: month)
        // Seven equal columns of whatever width there is. Nothing here is a
        // fixed width, so the month narrows with its pane when the phone closes.
        let disc = 32 * scale, dot = 5 * min(scale, 1.5)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                ForEach(weeks.first ?? [], id: \.self) { day in
                    ViewThatFits(in: .horizontal) {
                        Text(Habits.weekday(day, short: false))
                        Text(Habits.weekday(day, short: true))
                    }
                    .font(.caption2.weight(.medium)).foregroundStyle(theme.muted).lineLimit(1).frame(maxWidth: .infinity)
                }
            }
            .padding(.bottom, 4).accessibilityHidden(true)
            ForEach(weeks, id: \.self) { week in
                HStack(spacing: 0) {
                    ForEach(week, id: \.self) { day in self.day(day, disc: disc, dot: dot) }
                }
            }
        }
        .contentShape(Rectangle())
        // A month is also turned by a swipe across it.
        .simultaneousGesture(DragGesture(minimumDistance: 30).onEnded { drag in
            let across = drag.translation.width
            if abs(across) > 60, abs(across) > abs(drag.translation.height) * 2 { turn(across < 0 ? 1 : -1) }
        })
    }

    private func day(_ day: String, disc: CGFloat, dot: CGFloat) -> some View {
        let marks = datebook.marks(on: day), count = datebook.items(on: day).count
        let inside = Datebook.month(day) == month, isPicked = day == picked, isToday = day == today
        return Button { pick(day) } label: {
            VStack(spacing: 3) {
                Text(String(Int(day.suffix(2)) ?? 0)).font(.subheadline).monospacedDigit()
                    .fontWeight(isToday || isPicked ? .semibold : .regular).lineLimit(1).minimumScaleFactor(0.6)
                    .foregroundStyle(isPicked ? theme.onAccent : isToday ? theme.accent : inside ? theme.prose : theme.muted.opacity(0.55))
                    .padding(.horizontal, 3).frame(maxWidth: .infinity).frame(height: disc)
                    // A circle as wide as the column allows, and no taller than the number's line.
                    .background {
                        if isPicked { Circle().fill(theme.accent) }
                        else if isToday { Circle().strokeBorder(theme.accent, lineWidth: 1.5) }
                    }
                HStack(spacing: dot / 2) {
                    ForEach(Array(marks.dots.enumerated()), id: \.offset) { _, tone in Dot(tone: tone, color: color(tone), size: dot) }
                    if marks.more > 0 {
                        Image(systemName: "plus").font(.system(size: dot * 1.3, weight: .bold)).foregroundStyle(theme.muted)
                    }
                }
                .frame(height: dot + 2).opacity(inside ? 1 : 0.4)
            }
            .frame(maxWidth: .infinity).frame(height: max(46, disc + dot + 11)).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Datebook.spoken(day, count: datebook.knows(Datebook.month(day)) ? count : nil, today: today))
        .accessibilityAddTraits(isPicked ? .isSelected : [])
    }
}
