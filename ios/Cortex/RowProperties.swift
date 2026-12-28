import SwiftUI

/// A row's properties under its title, each with the control that fits what
/// it holds. A tick, a star, a choice or a day is saved as it is made; typed
/// text waits for Save. Every change is written through the note, as an edit
/// to its text is.
struct RowProperties: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    let note: Note
    @State private var columns: [ViewColumn] = []
    @State private var cells: [String: Value] = [:]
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
                    PropertyRow(property: property) { value in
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
    }
}

private struct PropertyRow: View {
    @Environment(\.cortex) private var theme
    let property: Property
    let save: (Value) -> Void
    @ScaledMetric(relativeTo: .footnote) private var scale: CGFloat = 1
    @State private var draft = ""
    @State private var picking = false
    @State private var refused = false
    @FocusState private var typing: Bool

    private var text: String { property.value.input }
    /// The column this property would be in a table, to read its value the same way.
    private var column: ViewColumn {
        let kinds = ["number": "number", "checkbox": "bool", "date": "date", "date_range": "date_range", "multi_select": "list"]
        return ViewColumn(key: property.key, ty: kinds[property.type] ?? "text", schema: property.def)
    }
    private var timed: Bool { text.count > 10 }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 10) {
                Text(Names.display(property.key)).font(.footnote).foregroundStyle(theme.muted).lineLimit(2)
                    .frame(width: 104 * scale, alignment: .leading)
                control.font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
            }
            .frame(minHeight: 44)
            if picking {
                DatePicker(Names.display(property.key), selection: Binding(get: { Day.date(text) ?? .now }, set: { date in
                    picking = false
                    save(.text(Day.text(date)))
                }), displayedComponents: .date)
                .datePickerStyle(.graphical).tint(theme.accent)
                if !property.empty {
                    Button("Clear the date") {
                        picking = false
                        save(.null)
                    }
                    .font(.footnote).foregroundStyle(theme.link).frame(minHeight: 44)
                }
            }
            if refused { Text("Write a number, like 84.5.").font(.footnote).foregroundStyle(theme.late) }
        }
        .onAppear { draft = text }
        .onChange(of: property.value) { _, value in
            draft = value.input
            refused = false
        }
    }

    @ViewBuilder private var control: some View {
        if property.computed || ["date_range", "relation", "files"].contains(property.type) {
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
        } else if property.type == "date", !timed {
            Button { picking.toggle() } label: {
                HStack(spacing: 6) {
                    Text(property.empty ? "Add a date" : Day.friendly(text)).foregroundStyle(property.empty ? theme.muted : theme.prose)
                    Image(systemName: picking ? "chevron.up" : "chevron.down").font(.caption2).foregroundStyle(theme.muted)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            HStack(spacing: 6) {
                TextField(property.type == "number" ? "Add a number" : "Empty", text: $draft)
                    .keyboardType(property.type == "number" ? .numbersAndPunctuation : .default)
                    .submitLabel(.done).focused($typing).onSubmit(commit)
                if let unit = property.def?.unit, !unit.isEmpty { Text(unit).foregroundStyle(theme.muted) }
                if draft.trimmed != text.trimmed {
                    Button("Save", action: commit).font(.footnote.weight(.semibold)).foregroundStyle(theme.link)
                        .frame(minHeight: 44).padding(.horizontal, 4)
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
