import SwiftUI

// A collection's views as a page shows them. The computer answers each one
// (see Database.swift); these draw the answer for a narrow page: a table
// that scrolls sideways beside its first column, a board that scrolls by
// lane, cards in place of anything too wide to read.

extension EnvironmentValues {
    /// The note a block sits on: a view's `@this`, a button's `{{this}}`.
    @Entry var page: Note?
}

/// Hands its content the width it has. A view inside a scrolling page is
/// offered no width it can ask for.
struct Measured<Content: View>: View {
    @State private var width: CGFloat = 0
    @ViewBuilder let content: (CGFloat) -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Color.clear.frame(maxWidth: .infinity).frame(height: 0)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            if width > 0 { content(width) }
        }
    }
}

/// Chips in rows, a new row where the next one does not fit.
struct Flow: Layout {
    var spacing: CGFloat = 6
    /// The space between one row and the next, when it is not the space between chips.
    var line: CGFloat?

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        place(subviews, in: proposal.width ?? .infinity).size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (subview, point) in zip(subviews, place(subviews, in: bounds.width).points) {
            subview.place(at: CGPoint(x: bounds.minX + point.x, y: bounds.minY + point.y),
                          proposal: ProposedViewSize(width: bounds.width, height: nil))
        }
    }

    private func place(_ subviews: Subviews, in width: CGFloat) -> (size: CGSize, points: [CGPoint]) {
        var points: [CGPoint] = []
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for subview in subviews {
            let size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            // Half a point of give: placed in exactly the width it asked for, a row must not wrap on rounding.
            if x > 0, x + size.width > width + 0.5 {
                x = 0
                y += row + (line ?? spacing)
                row = 0
            }
            points.append(CGPoint(x: x, y: y))
            x += size.width + spacing
            row = max(row, size.height)
            widest = max(widest, x - spacing)
        }
        return (CGSize(width: widest, height: y + row), points)
    }
}

/// A line in place of a view: what is not shown, and why.
struct Quiet: View {
    @Environment(\.cortex) private var theme
    var icon = "tablecells"
    let title: String
    var hint: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: icon).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let hint { Text(hint).font(.footnote) }
            }
        }
        .font(.subheadline).foregroundStyle(theme.muted)
        .frame(maxWidth: .infinity, alignment: .leading).padding(12)
        .background(theme.active.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .combine)
    }
}

struct Pill: View {
    @Environment(\.cortex) private var theme
    let text: String
    var color: String?

    var body: some View {
        let tint = theme.pill(color)
        Text(text).font(.footnote).lineLimit(1).foregroundStyle(tint.ink)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(tint.fill, in: RoundedRectangle(cornerRadius: 5))
    }
}

/// One value of a row as its column draws it: pills, a tick, stars, a bar, or text.
struct Cell: View {
    @Environment(\.cortex) private var theme
    let column: ViewColumn
    let value: Value
    var decimals = 0
    /// Days past a due date on a row that is not finished.
    var late = 0

    /// The names a select, a relation or a list holds. A relation is written as links.
    private var names: [String] {
        (value.list ?? [value.input]).map { $0.replacingOccurrences(of: "[[", with: "").replacingOccurrences(of: "]]", with: "") }
            .filter { !$0.trimmed.isEmpty }
    }

    var body: some View {
        if column.isBool {
            let on = value == .flag(true) || value.input == "true"
            Image(systemName: on ? "checkmark.square.fill" : "square")
                .foregroundStyle(on ? theme.accent : theme.muted).accessibilityLabel(on ? "Yes" : "No")
        } else if value.isBlank {
            Text("—").foregroundStyle(theme.muted.opacity(0.7)).accessibilityLabel("Empty")
        } else if column.isSelect || value.list != nil {
            HStack(spacing: 4) {
                ForEach(names, id: \.self) { Pill(text: $0, color: column.isSelect ? column.color(of: $0) : "gray") }
            }
        } else if let number = value.number, let format = column.schema?.format, ["stars", "progress", "ring"].contains(format) {
            if format == "stars" { Stars(count: number, most: column.schema?.max ?? 5) }
            else { Extent(share: Figures.share(number, column.schema), ring: format == "ring", text: Figures.format(number, column.schema)) }
        } else {
            let tone = column.isNumeric ? Figures.tone(value.number) : nil
            Text(Figures.text(column, value, decimals: decimals) + (late > 0 ? " · " + Cards.late(late) : ""))
                .lineLimit(1).monospacedDigit()
                .foregroundStyle(late > 0 || tone == .negative ? theme.late : tone == .zero ? theme.muted : theme.prose)
        }
    }
}

struct Stars: View {
    @Environment(\.cortex) private var theme
    let count: Double
    let most: Double

    var body: some View {
        HStack(spacing: 1) {
            ForEach(0..<max(1, Int(most)), id: \.self) { index in
                Image(systemName: Double(index) < count.rounded() ? "star.fill" : "star")
                    .foregroundStyle(Double(index) < count.rounded() ? theme.accent : theme.muted.opacity(0.5))
            }
        }
        .font(.caption2).accessibilityElement().accessibilityLabel("\(Figures.written(count)) of \(Figures.written(most)) stars")
    }
}

/// How far along its range a number is, as a bar or a ring, beside the number.
struct Extent: View {
    @Environment(\.cortex) private var theme
    let share: Double
    var ring = false
    let text: String

    var body: some View {
        HStack(spacing: 6) {
            if ring {
                Circle().stroke(theme.active, lineWidth: 3)
                    .overlay { Circle().trim(from: 0, to: share).stroke(theme.accent, style: StrokeStyle(lineWidth: 3, lineCap: .round)).rotationEffect(.degrees(-90)) }
                    .frame(width: 16, height: 16)
            } else {
                Capsule().fill(theme.active).frame(width: 44, height: 5)
                    .overlay(alignment: .leading) { Capsule().fill(theme.accent).frame(width: 44 * share, height: 5) }
            }
            Text(text).lineLimit(1).monospacedDigit()
        }
        .accessibilityElement().accessibilityLabel(text)
    }
}

// MARK: One view

/// One view of a collection: asks the computer for it and draws the answer.
struct ViewBlock: View {
    let kind: String
    /// The view's text: its source, its type and whatever narrows or arranges it.
    let spec: String
    /// Offers a new row. Off where the page has its own button for that.
    var adds = true
    /// Words the rows shown must hold.
    var search = ""
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @Environment(\.page) private var page
    @State private var answer: Answer?
    @State private var problem: String?

    /// The kinds that show rows, which a search can narrow.
    static let rows: Set = ["table", "board", "list", "gallery", "calendar", "timeline"]
    static let icons = ["table": "tablecells", "board": "rectangle.split.3x1", "list": "list.bullet", "gallery": "square.grid.2x2",
                        "calendar": "calendar", "timeline": "chart.bar.xaxis.ascending", "chart": "chart.bar", "stats": "number",
                        "tracker": "checkmark.circle"]
    private var icon: String { Self.icons[kind] ?? "tablecells" }

    private enum Answer {
        case table(ViewTable)
        case chart(ChartResult, x: [SelectOption], series: [SelectOption])
        case stats(StatsResult, [Tiles.Entry], units: [String: String])
        case failed(String)
    }

    private struct Asked: Equatable {
        var spec: String
        var revision: Int
    }

    private var source: String { Spec.source(spec) }
    private var collection: String? { Spec.collection(source) }
    /// `@this` in a filter is the page the view sits on.
    private var asked: String { Spec.here(spec, path: page?.path ?? "") }

    var body: some View {
        Group {
            if Self.icons[kind] == nil {
                Quiet(title: "A \(kind) view", hint: "The phone does not know this kind of view.")
            } else if !book.hasDesktop {
                Quiet(icon: icon, title: book.needsDesktop("Connect a desktop to see this \(kind)"))
            } else if kind == "tracker" {
                Measured { TrackerView(spec: asked, width: $0) }
            } else if unplotted {
                Quiet(icon: icon, title: "Pick what to plot", hint: "Name the X and Y fields in the chart’s settings on the desktop.")
            } else if let answer {
                Measured { width in
                    VStack(alignment: .leading, spacing: 4) {
                        content(answer, width: width)
                        if let problem { Text(problem).font(.footnote).foregroundStyle(theme.late) }
                    }
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Loading the \(kind)").font(.subheadline).foregroundStyle(theme.muted)
                }
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            }
        }
        .padding(.vertical, 6)
        .task(id: Asked(spec: asked, revision: book.revision)) { await load() }
    }

    /// A chart that does not yet say what it plots.
    private var unplotted: Bool { kind == "chart" && (Spec.peek(spec, "x") == nil || Spec.peek(spec, "y") == nil) }

    private func load() async {
        guard book.hasDesktop, Self.icons[kind] != nil, kind != "tracker", !unplotted else { return }
        do {
            switch kind {
            case "chart":
                let chart: ChartResult = try await book.query("run_chart", ["spec": asked])
                let schema = await collection.asyncMap { await book.schema($0) } ?? []
                func options(_ key: String) -> [SelectOption] {
                    schema.first { $0.name == Spec.plain(spec, key) }?.options ?? []
                }
                answer = .chart(chart, x: options("x"), series: options("series"))
            case "stats":
                async let entries: [Tiles.Entry] = book.query("read_stats_entries", ["spec": asked])
                let stats: StatsResult = try await book.query("run_stats", ["spec": asked])
                let tiles = (try? await entries) ?? []
                var schemas: [String: [PropertyDef]] = [:]
                for source in Set(tiles.compactMap { $0["source"] } + [source]) {
                    if let collection = Spec.collection(source) { schemas[source] = await book.schema(collection) }
                }
                let formats = Dictionary(stats.stats.map { ($0.label, $0.format) }, uniquingKeysWith: { first, _ in first })
                let units = Tiles.units(tiles, source: source, schema: { source, field in
                    schemas[source]?.first { $0.name == field }?.unit
                }, format: { formats[$0] ?? nil })
                answer = .stats(stats, tiles, units: units)
            default:
                answer = .table(try await book.query("run_view", ["spec": asked]))
            }
        } catch is CancellationError {
        } catch {
            // What is on the page stays when a later reading fails.
            if Task.isCancelled { return }
            if case .failed = answer { answer = .failed(error.localizedDescription) }
            else if answer == nil { answer = .failed(error.localizedDescription) }
        }
    }

    private var opens: ((ViewRow) -> Void)? {
        guard collection != nil else { return nil }
        return { row in
            guard let path = Row.path(source, row.id) else { return }
            Task { await book.run { try await book.open(path, linked: true) } }
        }
    }

    /// A new row carries what the view's filter means, so it shows up in the view it was added from.
    private func add(_ extra: [String: String] = [:]) {
        guard let collection else { return }
        let fields = Spec.seed(spec, here: page?.title ?? "").merging(extra) { _, given in given }
        Task { problem = await book.attempt { try await book.addRow(to: collection, fields: fields, open: true) } }
    }

    private var adder: (([String: String]) -> Void)? { adds && collection != nil ? { add($0) } : nil }

    @ViewBuilder private func content(_ answer: Answer, width: CGFloat) -> some View {
        switch answer {
        case .failed(let why):
            Quiet(icon: icon, title: "This \(kind) can’t be shown", hint: why)
        case .chart(let chart, let x, let series):
            ChartView(chart: chart, x: x, series: series, width: width)
        case .stats(let stats, let entries, let units):
            StatsView(stats: stats.stats, entries: entries, units: units, width: width)
        case .table(let whole):
            let table = whole.searching(search)
            let narrowed = Names.narrows(Spec.peek(spec, "filter"), host: page?.title ?? "")
            if table.rows.isEmpty && !whole.rows.isEmpty {
                Quiet(icon: "magnifyingglass", title: "No rows hold “\(search.trimmed)”")
            } else if table.rows.isEmpty && kind != "calendar" {
                Quiet(icon: icon, title: Names.empty(collection, filtered: narrowed))
            } else {
                switch kind {
                case "board": BoardView(table: table, spec: spec, width: width, open: opens, add: adder)
                case "list": ListView(table: table, spec: spec, open: opens)
                case "gallery": GalleryView(table: table, spec: spec, width: width, open: opens)
                case "calendar": CalendarView(table: table, spec: spec, width: width, open: opens, add: adder)
                case "timeline": ScheduleView(table: table, spec: spec, width: width, open: opens)
                default: TableView(table: table, spec: spec, width: width, open: opens)
                }
            }
            // A board adds to a lane and a calendar to a day.
            if let adder, !["board", "calendar"].contains(kind) || table.rows.isEmpty && kind == "board" {
                NewRow(label: Names.new(collection)) { adder([:]) }
            }
        }
    }
}

private extension Optional {
    func asyncMap<T>(_ transform: (Wrapped) async -> T) async -> T? {
        guard let self else { return nil }
        return await transform(self)
    }
}

struct NewRow: View {
    @Environment(\.cortex) private var theme
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Label(label, systemImage: "plus").font(.subheadline).foregroundStyle(theme.link)
                .frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain)
    }
}

/// The count under a view, and the way to the rows it has not drawn yet.
struct Tally: View {
    @Environment(\.cortex) private var theme
    let rows: Int
    var groups = 0
    @Binding var most: Int

    var body: some View {
        HStack {
            Text("\(rows) \(rows == 1 ? "row" : "rows")" + (groups > 0 ? " · \(groups) \(groups == 1 ? "group" : "groups")" : ""))
                .font(.caption).foregroundStyle(theme.muted)
            Spacer()
            if rows > most {
                Button("Show \(min(50, rows - most)) more") { most += 50 }
                    .font(.footnote).foregroundStyle(theme.link).frame(minHeight: 44)
            }
        }
    }
}

// MARK: Table

/// Rows under headings. The first column stays in place while the others
/// scroll sideways, so a row is never read without its name.
struct TableView: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let spec: String
    let width: CGFloat
    let open: ((ViewRow) -> Void)?
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1
    @State private var most = 50
    @State private var folded = Set<String>()

    private struct Line: Identifiable {
        var id: String
        var section: ViewTable.Section?
        var row: ViewRow?
    }

    private var columns: [ViewColumn] { table.columns.filter { $0.key != "$body" } }
    private var group: String? { Spec.plain(spec, "group") }
    private var height: CGFloat { 40 * scale }

    /// Headings and rows in reading order, up to the rows drawn so far.
    private var lines: [Line] {
        guard let group else { return table.rows.prefix(most).map { Line(id: $0.id, row: $0) } }
        var result: [Line] = [], left = most
        for section in table.sections(by: group) where left > 0 {
            result.append(Line(id: "group " + section.key, section: section))
            guard !folded.contains(section.key) else { continue }
            result += section.rows.prefix(left).map { Line(id: section.key + " " + $0.id, row: $0) }
            left -= section.rows.count
        }
        return result
    }

    private func width(of column: ViewColumn, decimals: Int) -> CGFloat {
        // Nothing is measured: a character of this text is about nine points wide.
        let letter: CGFloat = 9, name = CGFloat(Names.display(column.key).count) * letter + 22
        if column.schema?.format == "stars" { return max(CGFloat(column.schema?.max ?? 5) * 13 + 22, name) * scale }
        if column.isBool { return max(56, name) * scale }
        let longest = table.rows.prefix(most).map { Figures.text(column, $0.cells[column.key], decimals: decimals).count }.max() ?? 0
        let extra = column.isSelect ? 2 : ["progress", "ring"].contains(column.schema?.format ?? "") ? 8 : 0
        return min(max(CGFloat(longest + extra) * letter + 22, name, 64), 230) * scale
    }

    var body: some View {
        let columns = columns, decimals = table.decimals, lines = lines
        let widths = columns.map { width(of: $0, decimals: decimals[$0.key] ?? 0) }
        let status = Cards.statusKey(columns), today = Day.text(.now)
        let pinned = columns.count == 1 ? width : min(widths.first ?? width, width * 0.46)
        let totals = table.summary.map { !$0.isEmpty } ?? false

        func cell(_ index: Int, _ row: ViewRow) -> some View {
            let column = columns[index]
            return Cell(column: column, value: row.cells[column.key] ?? .null, decimals: decimals[column.key] ?? 0,
                        late: Cards.late(column, row, status: status, today: today))
                .padding(.horizontal, 10)
                .frame(width: index == 0 ? pinned : widths[index], height: height, alignment: column.alignsRight && index > 0 ? .trailing : .leading)
        }
        func total(_ index: Int, _ values: [String: Value]?) -> some View {
            let column = columns[index]
            let function = table.summaryFunctions?[column.key]
            // A column without a figure still takes its width, or the ones after it slide left.
            return ZStack {
                if let function, let value = values?[column.key] {
                    Text("\(Text(Figures.summaryNames[function] ?? function).foregroundStyle(theme.muted)) \(Figures.summary(column, function, value))")
                }
            }
            .font(.footnote).lineLimit(1).monospacedDigit().padding(.horizontal, 10)
            .frame(width: index == 0 ? pinned : widths[index], height: height, alignment: column.alignsRight && index > 0 ? .trailing : .leading)
        }
        func head(_ index: Int) -> some View {
            Text(Names.display(columns[index].key)).font(.footnote.weight(.semibold)).foregroundStyle(theme.muted).lineLimit(1)
                .padding(.horizontal, 10)
                .frame(width: index == 0 ? pinned : widths[index], height: height * 0.85,
                       alignment: columns[index].alignsRight && index > 0 ? .trailing : .leading)
        }
        let rule = theme.border.opacity(0.6).frame(height: 1)

        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top, spacing: 0) {
                // The column that stays.
                VStack(alignment: .leading, spacing: 0) {
                    head(0).overlay(alignment: .bottom) { theme.border.frame(height: 1) }
                    ForEach(lines) { line in
                        if let section = line.section {
                            Button { folded.formSymmetricDifference([section.key]) } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: folded.contains(section.key) ? "chevron.right" : "chevron.down").font(.caption2)
                                    Text(section.label).font(.footnote.weight(.semibold)).lineLimit(1)
                                    Text("\(section.rows.count)").font(.footnote).foregroundStyle(theme.muted)
                                }
                                .padding(.horizontal, 10).frame(width: pinned, height: height, alignment: .leading)
                                .background(theme.active.opacity(0.4)).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(section.label), \(section.rows.count) rows")
                            .accessibilityHint(folded.contains(section.key) ? "Shows the rows" : "Hides the rows")
                        } else if let row = line.row {
                            Button { open?(row) } label: {
                                cell(0, row).fontWeight(columns[0].key == table.titleField ? .medium : .regular).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).disabled(open == nil).overlay(alignment: .bottom) { rule }
                        }
                    }
                    if totals { total(0, table.summary).overlay(alignment: .top) { theme.border.frame(height: 1) } }
                }
                .frame(width: pinned)
                .overlay(alignment: .trailing) { if columns.count > 1 { theme.border.frame(width: 1) } }

                if columns.count > 1 {
                    ScrollView(.horizontal) {
                        VStack(alignment: .leading, spacing: 0) {
                            HStack(spacing: 0) { ForEach(1..<columns.count, id: \.self) { head($0) } }
                                .overlay(alignment: .bottom) { theme.border.frame(height: 1) }
                            ForEach(lines) { line in
                                if let section = line.section {
                                    HStack(spacing: 0) { ForEach(1..<columns.count, id: \.self) { total($0, section.summary) } }
                                        .background(theme.active.opacity(0.4))
                                } else if let row = line.row {
                                    Button { open?(row) } label: {
                                        HStack(spacing: 0) { ForEach(1..<columns.count, id: \.self) { cell($0, row) } }.contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain).disabled(open == nil).overlay(alignment: .bottom) { rule }
                                    // The pinned cell names and opens the row; this half only adds its values.
                                    .accessibilityElement(children: .combine)
                                }
                            }
                            if totals {
                                HStack(spacing: 0) { ForEach(1..<columns.count, id: \.self) { total($0, table.summary) } }
                                    .overlay(alignment: .top) { theme.border.frame(height: 1) }
                            }
                        }
                    }
                    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                }
            }
            .font(.subheadline)
            .background(theme.panel)
            .clipShape(RoundedRectangle(cornerRadius: 8))
            .overlay { RoundedRectangle(cornerRadius: 8).stroke(theme.border) }
            Tally(rows: table.rows.count, groups: group == nil ? 0 : table.sections(by: group ?? "").count, most: $most)
        }
    }
}

// MARK: List

/// A row to a line: its title, and beside it the few properties that say most.
struct ListView: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let spec: String
    let open: ((ViewRow) -> Void)?
    @State private var most = 50
    @State private var folded = Set<String>()

    var body: some View {
        let group = Spec.plain(spec, "group")
        let sections = group.map { table.sections(by: $0) } ?? [ViewTable.Section(key: "", label: "", rows: table.rows)]
        let fields = Cards.fields(table, spec: spec, without: [table.titleField], most: 3)
        let decimals = table.decimals, status = Cards.statusKey(table.columns), today = Day.text(.now)

        VStack(alignment: .leading, spacing: 0) {
            ForEach(sections) { section in
                if group != nil {
                    Button { folded.formSymmetricDifference([section.key]) } label: {
                        HStack(spacing: 6) {
                            Image(systemName: folded.contains(section.key) ? "chevron.right" : "chevron.down").font(.caption2)
                            Text(section.label).font(.footnote.weight(.semibold))
                            Text("\(section.rows.count)").font(.footnote).foregroundStyle(theme.muted)
                            Spacer()
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(section.label), \(section.rows.count) rows")
                }
                if !folded.contains(section.key) || group == nil {
                    ForEach(section.rows.prefix(most)) { row in
                        let shown = fields.filter { Cards.shows($0, row, title: table.titleField) }
                        let chips = HStack(spacing: 6) {
                            ForEach(shown) { column in
                                Cell(column: column, value: row.cells[column.key] ?? .null, decimals: decimals[column.key] ?? 0,
                                     late: Cards.late(column, row, status: status, today: today))
                            }
                        }.font(.footnote).foregroundStyle(theme.muted)
                        Button { open?(row) } label: {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 10) {
                                    RowTitle(table: table, row: row).lineLimit(1)
                                    Spacer(minLength: 8)
                                    chips.fixedSize()
                                }
                                VStack(alignment: .leading, spacing: 4) {
                                    RowTitle(table: table, row: row)
                                    if !shown.isEmpty { Flow { chips } }
                                }
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).padding(.vertical, 5).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).disabled(open == nil)
                        .overlay(alignment: .bottom) { theme.border.opacity(0.6).frame(height: 1) }
                    }
                }
            }
            Tally(rows: table.rows.count, groups: group == nil ? 0 : sections.count, most: $most).padding(.top, 4)
        }
        .font(.subheadline)
    }
}

/// A row's name, after its icon when it has one.
struct RowTitle: View {
    let table: ViewTable
    let row: ViewRow

    var body: some View {
        let icon = row.cells["icon"]?.string ?? ""
        Text((icon.count == 1 ? icon + " " : "") + table.title(of: row)).fontWeight(.medium).multilineTextAlignment(.leading)
    }
}

// MARK: Cards

/// A row as a card: its name, where it stands, and the few properties a card has room for.
struct Card: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let row: ViewRow
    let fields: [ViewColumn]
    var lead: ViewColumn?
    /// The first figure is set large, as a card that is mostly a number reads.
    var compact = false

    var body: some View {
        let shown = fields.filter { Cards.shows($0, row, title: table.titleField) }
        let pills = shown.filter { $0.isSelect }, rest = shown.filter { !$0.isSelect }
        let decimals = table.decimals, status = Cards.statusKey(table.columns), today = Day.text(.now)
        VStack(alignment: .leading, spacing: 6) {
            RowTitle(table: table, row: row).font(.subheadline)
            if lead != nil || !pills.isEmpty {
                Flow {
                    if let lead, let value = row.cells[lead.key], !value.isBlank { Cell(column: lead, value: value) }
                    ForEach(pills) { Cell(column: $0, value: row.cells[$0.key] ?? .null) }
                }
            }
            ForEach(Array(rest.enumerated()), id: \.element.key) { index, column in
                let cell = Cell(column: column, value: row.cells[column.key] ?? .null, decimals: decimals[column.key] ?? 0,
                                late: Cards.late(column, row, status: status, today: today))
                if compact && index == 0 && column.isNumeric {
                    VStack(alignment: .leading, spacing: 0) {
                        cell.font(.title3.weight(.semibold))
                        Text(Names.display(column.key)).font(.caption).foregroundStyle(theme.muted)
                    }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(Names.display(column.key)).foregroundStyle(theme.muted).lineLimit(1)
                        Spacer(minLength: 4)
                        cell
                    }.font(.footnote)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

// MARK: Board

/// Cards in lanes, one lane to each value of the property the board groups
/// by. The lanes scroll sideways, a lane at a time.
struct BoardView: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let spec: String
    let width: CGFloat
    let open: ((ViewRow) -> Void)?
    let add: (([String: String]) -> Void)?
    @State private var unfolded = false
    /// The lane at the leading edge, and how tall each lane is.
    @State private var lane: String?
    @State private var heights: [String: CGFloat] = [:]

    var body: some View {
        if let group = Spec.plain(spec, "group") {
            if table.column(group)?.isComputed == true {
                Quiet(icon: "rectangle.split.3x1", title: "A board can’t group by \(Names.inline(group))",
                      hint: "It is worked out from other properties. Pick another under Group on the desktop.")
            } else {
                lanes(by: group)
            }
        } else {
            Quiet(icon: "rectangle.split.3x1", title: "Group cards by a property", hint: "Choose one for this board on the desktop.")
        }
    }

    private func lanes(by group: String) -> some View {
        let sections = table.sections(by: group), column = table.column(group)
        // The computer sends only the groups that hold rows; the property's choices say which others there are.
        let empty = (column?.schema?.options?.map(\.name) ?? []).filter { name in !sections.contains { $0.key == name } }
        let lead = Cards.lead(table.columns.map(\.card), group: group).flatMap { table.column($0.key) }
        let fields = Cards.fields(table, spec: spec, without: [table.titleField, group, lead?.key ?? ""], most: 4)
        // A date folded into months has no one value a new card could take.
        let seeds = Spec.peek(spec, "bucket") == nil
        // The board is as tall as the lanes in view, not the longest one off to the side.
        let wide = min(300, max(220, width * 0.8)), first = sections.firstIndex { $0.key == lane } ?? 0
        let inView = sections.dropFirst(first).prefix(Int((width / (wide + 10)).rounded(.up)))
        let tallest = inView.compactMap { heights[$0.key] }.max()
        return VStack(alignment: .leading, spacing: 6) {
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: 10) {
                    ForEach(sections) { section in
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(spacing: 6) {
                                if section.key == "—" { Text("No \(Names.inline(group))").font(.footnote.weight(.semibold)).foregroundStyle(theme.muted) }
                                else { Pill(text: section.label, color: column?.isSelect == true ? column?.color(of: section.key) : "gray") }
                                Text("\(section.rows.count)").font(.footnote).foregroundStyle(theme.muted)
                            }
                            .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                            ForEach(section.rows) { row in
                                Button { open?(row) } label: {
                                    Card(table: table, row: row, fields: fields, lead: lead)
                                        .padding(10).background(theme.panel, in: RoundedRectangle(cornerRadius: 8))
                                        .overlay { RoundedRectangle(cornerRadius: 8).stroke(theme.border) }
                                }
                                .buttonStyle(.plain).disabled(open == nil)
                            }
                            if let add {
                                NewRow(label: Names.new(Spec.collection(Spec.source(spec)), group: section.key == "—" ? nil : Names.display(section.label))) {
                                    add(seeds && section.key != "—" ? [group: section.key] : [:])
                                }
                            }
                        }
                        .padding(8).frame(width: wide, alignment: .topLeading)
                        .background(theme.active.opacity(0.35), in: RoundedRectangle(cornerRadius: 10))
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { heights[section.key] = $0 }
                        .id(section.key)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollPosition(id: $lane, anchor: .leading)
            .scrollTargetBehavior(.viewAligned)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .frame(height: tallest, alignment: .top).clipped()
            // Groups without a card wait behind one line, as on the desktop, so a board is not mostly bare lanes.
            if !empty.isEmpty {
                Button { unfolded.toggle() } label: {
                    HStack(spacing: 6) {
                        Image(systemName: unfolded ? "chevron.down" : "chevron.right").font(.caption2)
                        Text("\(empty.count) empty \(empty.count == 1 ? "group" : "groups")").font(.footnote)
                    }
                    .foregroundStyle(theme.muted).frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if unfolded {
                    ForEach(empty, id: \.self) { name in
                        if let add, seeds {
                            NewRow(label: Names.new(Spec.collection(Spec.source(spec)), group: Names.display(name))) { add([group: name]) }
                        } else {
                            Pill(text: name, color: column?.isSelect == true ? column?.color(of: name) : "gray")
                        }
                    }
                }
            }
        }
    }
}

// MARK: Gallery

/// Cards in a grid, each under its picture or the first letter of its name.
struct GalleryView: View {
    @Environment(\.cortex) private var theme
    let table: ViewTable
    let spec: String
    let width: CGFloat
    let open: ((ViewRow) -> Void)?
    @ScaledMetric(relativeTo: .subheadline) private var scale: CGFloat = 1
    @State private var most = 50

    var body: some View {
        let compact = Spec.plain(spec, "layout") == "compact"
        let least: CGFloat = ["small": 140, "large": 240][Spec.plain(spec, "size") ?? ""] ?? 160
        let fields = Cards.fields(table, spec: spec, without: [table.titleField], most: compact ? 6 : 3)
        VStack(alignment: .leading, spacing: 6) {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: min(width, least * scale)), spacing: 10, alignment: .top)], spacing: 10) {
                ForEach(table.rows.prefix(most)) { row in
                    Button { open?(row) } label: {
                        VStack(alignment: .leading, spacing: 0) {
                            if !compact { Cover(path: row.cells["cover"]?.string, title: table.title(of: row)) }
                            Card(table: table, row: row, fields: fields, compact: compact).padding(10)
                        }
                        .background(theme.panel).clipShape(RoundedRectangle(cornerRadius: 8))
                        .overlay { RoundedRectangle(cornerRadius: 8).stroke(theme.border) }
                    }
                    .buttonStyle(.plain).disabled(open == nil)
                }
            }
            Tally(rows: table.rows.count, most: $most)
        }
    }
}

/// A card's picture, kept in the vault, or the first letter of its name.
private struct Cover: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    let path: String?
    let title: String
    @State private var picture: UIImage?

    var body: some View {
        theme.active.opacity(0.5).frame(height: 72)
            .overlay {
                if let picture { Image(uiImage: picture).resizable().scaledToFill() }
                else { Text(String(title.trimmed.prefix(1)).uppercased()).font(.title2.weight(.semibold)).foregroundStyle(theme.muted) }
            }
            .clipped().accessibilityHidden(true)
            .task(id: path) {
                guard let path, path.hasPrefix("assets/"), let data = await book.asset(path), let image = UIImage(data: data) else { return }
                picture = await image.byPreparingForDisplay() ?? image
            }
    }
}
