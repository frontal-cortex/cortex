import SwiftUI

/// A row's properties under its title, each with the control that fits what
/// it holds. A tick, a star, a choice or a day is saved as it is made; typed
/// text, a day with an hour and a run of days wait for Save. What the vault
/// already has a name for is chosen, not typed: a day on a calendar, and a
/// value the other rows hold from a row of them. Every change is written through the note, as an edit
/// to its text is.
struct RowProperties: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    let note: Note
    @State private var columns: [ViewColumn] = []
    @State private var cells: [String: Value] = [:]
    /// What the other rows hold for each property written as words.
    @State private var seen: [String: [String]] = [:]
    @State private var open = false
    @State private var problem: String?

    private var row: (source: String, id: String)? { Row.of(note.path) }

    var body: some View {
        let properties = Property.list(note.frontmatter, columns: columns, cells: cells)
        VStack(alignment: .leading, spacing: 0) {
            // A row is its properties; on any other note they wait behind a line.
            if row == nil, !properties.isEmpty {
                Button { open.toggle() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption2)
                        Text("\(properties.count) \(properties.count == 1 ? "property" : "properties")").font(.footnote)
                    }
                    .foregroundStyle(theme.muted).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            if row != nil || open {
                ForEach(properties) { property in
                    PropertyRow(property: property, seen: seen[property.key] ?? []) { value in
                        Task { problem = await book.attempt { try await book.set(property.key, to: value, on: note) } }
                    }
                    .overlay(alignment: .bottom) { theme.border.opacity(0.6).frame(height: 1) }
                    .disabled(book.offline)
                }
            }
            if let problem { Text(problem).font(.footnote).foregroundStyle(theme.late).padding(.top, 6) }
        }
        .task(id: book.revision) { await load() }
    }

    /// What the collection says each property is, and this row's values as
    /// the computer works them out: a formula has no value in the note.
    private func load() async {
        guard let row, book.hasDesktop,
              let table: ViewTable = try? await book.query("run_view", ["spec": "source: \(row.source)\ntype: table\n"]) else { return }
        // The computer lists a table's columns by name; a row reads in the order its collection declares them.
        let order = await book.schema(Spec.collection(row.source) ?? "").map(\.name)
        columns = table.columns.sorted { (order.firstIndex(of: $0.key) ?? order.count) < (order.firstIndex(of: $1.key) ?? order.count) }
        cells = table.rows.first { $0.id == row.id }?.cells ?? [:]
        seen = Dictionary(uniqueKeysWithValues: columns.filter { ["text", "list"].contains($0.ty) && ($0.schema?.options ?? []).isEmpty }
            .map { ($0.key, Property.seen($0.key, in: table.rows)) })
    }
}

private struct PropertyRow: View {
    @Environment(\.cortex) private var theme
    let property: Property
    /// Values the other rows hold here, to choose from when no options are declared.
    var seen: [String] = []
    let save: (Value) -> Void
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @State private var draft = ""
    @State private var picking = false
    @State private var refused = false
    /// A day with an hour, and a run of days, as they stand on the calendar before Save.
    @State private var moment = Date.now
    @State private var start = Journal.day()
    @State private var end: String?
    @State private var ending = false
    @FocusState private var typing: Bool

    private var text: String { property.value.input }
    /// The column this property would be in a table, to read its value the same way.
    private var column: ViewColumn {
        let kinds = ["number": "number", "checkbox": "bool", "date": "date", "date_range": "date_range", "multi_select": "list"]
        return ViewColumn(key: property.key, ty: kinds[property.type] ?? "text", schema: property.def)
    }
    private var timed: Bool { text.count > 10 }
    private var span: Bool { property.type == "date_range" }
    /// A run of days the calendar can hold: whole days, or nothing yet.
    private var spans: Bool {
        guard span, !property.computed else { return false }
        guard let held = property.value.range else { return property.empty }
        return Day.exact(held.start) && (held.end.map(Day.exact) ?? true)
    }
    private var held: [String] { property.value.list ?? (property.empty ? [] : [text.trimmed]) }
    /// What the other rows hold here, offered under the field while it is
    /// empty or being written in. Typing a value no row has yet stays possible.
    private var offered: [String] {
        guard ["text", "select", "status", "person", "multi_select"].contains(property.type), property.options.isEmpty,
              !Property.dated(property.key), typing || property.empty else { return [] }
        return seen.filter { !held.contains($0) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 10) {
                Text(Names.display(property.key)).font(.footnote).foregroundStyle(theme.muted).lineLimit(2)
                    .frame(width: 104 * scale, alignment: .leading)
                control.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(minHeight: 44)
            if picking, span {
                // One calendar for both ends: the start is chosen, then the end.
                Picker("Which day", selection: $ending) {
                    Text("Starts " + Day.friendly(start)).tag(false)
                    Text(end.map { "Ends " + Day.friendly($0) } ?? "Ends").tag(true)
                }
                .pickerStyle(.segmented)
                DatePicker(ending ? "Ends" : "Starts", selection: Binding(get: { Day.date(ending ? end ?? start : start) ?? .now }, set: { date in
                    let day = Day.text(date)
                    if ending {
                        // An end before the start is the start: the run turns round.
                        if day < start { end = start; start = day } else { end = day }
                    } else {
                        start = day
                        if let last = end, last < day { end = nil }
                        ending = true
                    }
                }), displayedComponents: .date)
                .datePickerStyle(.graphical).tint(theme.accent).frame(maxWidth: 400)
                closing {
                    if end != nil { Button("One day") { end = nil } }
                }
            } else if picking, timed {
                DatePicker(Names.display(property.key), selection: $moment, displayedComponents: [.date, .hourAndMinute])
                    .datePickerStyle(.graphical).tint(theme.accent).frame(maxWidth: 400)
                closing {}
            } else if picking {
                DuePicker(day: Day.of(property.value), label: Names.display(property.key), pick: { day in
                    picking = false
                    save(day.map(Value.text) ?? .null)
                }, close: { picking = false })
            }
            if !offered.isEmpty {
                Flow(spacing: 6) {
                    ForEach(offered, id: \.self) { name in
                        Button {
                            typing = false
                            // A list is added to; anything else holds the one value.
                            save(property.value.list == nil && property.type != "multi_select" ? .text(name) : .list((held + [name]).map(Value.text)))
                        } label: {
                            Text(name).font(.footnote).lineLimit(1).foregroundStyle(theme.muted)
                                .padding(.horizontal, 9).frame(minHeight: 30)
                                .overlay { RoundedRectangle(cornerRadius: 6).stroke(theme.border) }
                                .frame(minHeight: 40).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityHint("Used by other rows")
                    }
                }
                .padding(.leading, 104 * scale + 10)
            }
            if refused { Text("Write a number, like 84.5.").font(.footnote).foregroundStyle(theme.late) }
        }
        .onAppear { draft = text }
        .onChange(of: property.value) { _, value in
            draft = value.input
            refused = false
        }
    }

    /// Clear and Save under a calendar whose choice is not finished in one tap.
    private func closing<More: View>(@ViewBuilder _ more: () -> More) -> some View {
        HStack(spacing: 18) {
            if !property.empty {
                Button(span ? "Clear the dates" : "Clear the date") {
                    picking = false
                    save(.null)
                }
            }
            more()
            Spacer(minLength: 0)
            Button { picking = false } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                .accessibilityLabel("Close the calendar")
            Button("Save") {
                picking = false
                let value = span ? Day.span(start, end) : .text(Day.stamp(moment, like: text))
                if value != property.value { save(value) }
            }
            .fontWeight(.semibold)
        }
        .font(.subheadline).foregroundStyle(theme.link).frame(minHeight: 44)
    }

    /// Opens the calendar on what the property holds now.
    private func pick() {
        picking.toggle()
        guard picking else { return }
        typing = false
        moment = Day.date(text) ?? .now
        let held = property.value.range
        start = held?.start ?? Journal.day()
        end = held?.end
        ending = false
    }

    /// What a property holding a day shows, to be pressed for its calendar.
    private func day(_ shown: String?, empty: String) -> some View {
        Button(action: pick) {
            HStack(spacing: 6) {
                Text(shown ?? empty).foregroundStyle(shown == nil ? theme.muted : theme.prose)
                Image(systemName: picking ? "chevron.up" : "chevron.down").font(.caption2).foregroundStyle(theme.muted)
            }
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var control: some View {
        if spans {
            day(Day.friendly(property.value), empty: "Add dates")
        } else if property.computed || ["date_range", "relation", "files"].contains(property.type) {
            // Worked out by the computer, or kept in a form the phone does not edit.
            Cell(column: column, value: property.value).foregroundStyle(theme.muted)
        } else if property.type == "checkbox" {
            let on = property.value == .flag(true)
            Button { save(.flag(!on)) } label: {
                Image(systemName: on ? "checkmark.square.fill" : "square").font(.title3)
                    .foregroundStyle(on ? theme.accent : theme.muted).frame(width: 44, height: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityLabel(Names.display(property.key)).accessibilityValue(on ? "Yes" : "No")
        } else if property.type == "number", property.def?.format == "stars" {
            let now = Int((property.value.number ?? 0).rounded())
            HStack(spacing: 0) {
                ForEach(1...max(1, Int(property.def?.max ?? 5)), id: \.self) { star in
                    // The star already reached takes the rating back off.
                    Button { save(star == now ? .null : .number(Decimal(star))) } label: {
                        Image(systemName: star <= now ? "star.fill" : "star").foregroundStyle(star <= now ? theme.accent : theme.muted)
                            .frame(width: 34, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityLabel("\(star) \(star == 1 ? "star" : "stars")")
                    .accessibilityAddTraits(star == now ? .isSelected : [])
                }
            }
        } else if !property.options.isEmpty, ["select", "status", "person", "multi_select"].contains(property.type) {
            choices
        } else if property.type == "date", !timed || Day.isTimed(text) {
            day(property.empty ? nil : Day.friendly(text), empty: "Add a date")
        } else {
            HStack(spacing: 6) {
                TextField(property.type == "number" ? "Add a number" : "Empty", text: $draft)
                    .keyboardType(property.type == "number" ? .numbersAndPunctuation : .default)
                    .submitLabel(.done).focused($typing).onSubmit(commit)
                if let unit = property.def?.unit, !unit.isEmpty { Text(unit).foregroundStyle(theme.muted) }
                if draft.trimmed != text.trimmed {
                    Button("Save", action: commit).font(.footnote.weight(.semibold)).foregroundStyle(theme.link)
                        .frame(minHeight: 44).padding(.horizontal, 4)
                } else if property.type == "text", Property.dated(property.key) {
                    // Named for a day and holding words: the calendar is still one press away.
                    Button(action: pick) { Image(systemName: "calendar").foregroundStyle(theme.link).frame(width: 44, height: 44) }
                        .buttonStyle(.plain).accessibilityLabel("Choose a day")
                }
            }
        }
    }

    /// A select's options as pills to press. One of many is chosen, or taken
    /// back by pressing it again; a list is added to and taken from.
    private var choices: some View {
        let many = property.type == "multi_select"
        let held = property.value.list ?? (property.empty ? [] : [text])
        let names = property.options.map(\.name) + held.filter { name in !property.options.contains { $0.name == name } }
        return Flow(spacing: 6) {
            ForEach(names, id: \.self) { name in
                let on = held.contains(name)
                let tint = theme.pill(property.options.first { $0.name == name }?.color ?? Figures.autoColor(name))
                Button {
                    if many { save(.list((on ? held.filter { $0 != name } : held + [name]).map(Value.text))) }
                    else { save(on ? .null : .text(name)) }
                } label: {
                    HStack(spacing: 4) {
                        if on { Image(systemName: "checkmark").font(.caption2.weight(.bold)) }
                        Text(name).font(.footnote).lineLimit(1)
                    }
                    .foregroundStyle(on ? tint.ink : theme.muted).padding(.horizontal, 9).frame(minHeight: 30)
                    .background(on ? tint.fill : .clear, in: RoundedRectangle(cornerRadius: 6))
                    .overlay { RoundedRectangle(cornerRadius: 6).stroke(on ? .clear : theme.border) }
                    .frame(minHeight: 40).contentShape(Rectangle())
                }
                .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(.vertical, 2)
    }

    private func commit() {
        guard let value = property.typed(draft) else {
            refused = true
            return
        }
        refused = false
        typing = false
        if value != property.value { save(value) }
    }
}
