import SwiftUI

// The blocks of a page that are more than a line of text: a collection's
// views under their names, blocks side by side, a table, a row of buttons.

/// A collection's saved views, one at a time, under a strip of their names.
struct CollectionViews: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    let collection: String
    /// Off where the page has its own button that adds to this collection.
    var adds = true
    @State private var views: [SavedView] = []
    @State private var searching = false
    @State private var query = ""
    @FocusState private var typing: Bool

    private var path: String { "collections/\(collection)/_index.md" }

    var body: some View {
        if collection.isEmpty {
            Quiet(title: "These views name no collection")
        } else if !book.hasDesktop {
            Quiet(title: book.needsDesktop("Connect a desktop to see these views"))
        } else {
            let shown = views.firstIndex { $0.name == book.pickedViews[path] } ?? 0
            let rows = views.indices.contains(shown) && ViewBlock.rows.contains(views[shown].type)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    if views.count > 1 { strip(shown) }
                    Spacer(minLength: 0)
                    // Search is a line under the names, not a sheet over the rows.
                    if rows {
                        Button {
                            searching.toggle()
                            typing = searching
                            if !searching { query = "" }
                        } label: {
                            Image(systemName: searching ? "xmark" : "magnifyingglass").font(.subheadline)
                                .foregroundStyle(theme.muted).frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityLabel(searching ? "Stop searching" : "Search these rows")
                    }
                }
                if searching && rows {
                    TextField("Search \(Names.display(collection))", text: $query)
                        .focused($typing).autocorrectionDisabled().textInputAutocapitalization(.never).submitLabel(.search)
                        .font(.subheadline).padding(.horizontal, 10).frame(minHeight: 40)
                        .background(theme.active.opacity(0.5), in: RoundedRectangle(cornerRadius: 8)).padding(.bottom, 6)
                }
                if views.indices.contains(shown) {
                    ViewBlock(kind: views[shown].type, spec: views[shown].spec(source: "collections/" + collection), adds: adds,
                              search: searching && rows ? query : "").id(shown)
                }
            }
            .task(id: book.revision) { views = await book.views(of: collection) }
        }
    }

    /// The views by name. A long row of them scrolls sideways.
    private func strip(_ shown: Int) -> some View {
        ScrollViewReader { strip in
            ScrollView(.horizontal) {
                HStack(spacing: 4) {
                    ForEach(views.indices, id: \.self) { index in
                        Button { book.pickedViews[path] = views[index].name } label: {
                            Label(views[index].name, systemImage: ViewBlock.icons[views[index].type] ?? "tablecells")
                                .font(.subheadline.weight(index == shown ? .semibold : .regular))
                                .foregroundStyle(index == shown ? theme.ink : theme.muted)
                                .padding(.horizontal, 10).frame(minHeight: 34)
                                .background(index == shown ? theme.active : .clear, in: Capsule())
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityAddTraits(index == shown ? .isSelected : []).id(index)
                    }
                }
            }
            .scrollIndicators(.hidden)
            // The view on show is never left half off the strip.
            .onChange(of: shown, initial: true) { _, index in strip.scrollTo(index, anchor: .center) }
        }
    }
}

/// Blocks side by side where each column has room to be read, and one under
/// the other where it has not: the closed display, or very large text.
struct ColumnsBlock: View {
    @Environment(\.dynamicTypeSize) private var type
    let ratios: [Double]
    let columns: [[Markdown.Block]]
    let lines: [String]
    let adders: Set<String>
    var edit: ((Int) -> Void)?
    let update: (String) -> Void
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        Measured { width in
            let gap: CGFloat = 16, total = max(ratios.reduce(0, +), 0.001)
            let room = width - gap * CGFloat(columns.count - 1)
            let widths = ratios.map { room * $0 / total }
            let beside = !type.isAccessibilitySize && (widths.min() ?? 0) >= 150 * scale
            // One layout that changes shape, so a view keeps what it has
            // loaded when the phone is opened or closed.
            let layout = beside ? AnyLayout(HStackLayout(alignment: .top, spacing: gap)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            layout {
                ForEach(columns.indices, id: \.self) { index in
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(columns[index].indices, id: \.self) { item in
                            BlockView(block: columns[index][item], lines: lines, adders: adders, edit: edit, update: update)
                        }
                    }
                    .frame(width: beside ? widths[index] : width, alignment: .topLeading)
                }
            }
        }
    }
}

/// A table written in the note. It scrolls sideways when its columns need
/// more than the page has.
struct TableBlock: View {
    @Environment(\.cortex) private var theme
    let table: Markdown.Table

    private func side(_ index: Int) -> Alignment {
        switch table.sides[index] {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    /// The longest cell of each column, in characters.
    private var longest: [Int] {
        table.header.indices.map { index in ([table.header] + table.rows).map { $0[index].count }.max() ?? 0 }
    }

    /// `wraps` are the columns whose text may break to fit the page. The
    /// others are as wide as their longest cell, up to a readable measure.
    private func grid(wraps: [Bool]) -> some View {
        func cell(_ text: String, _ index: Int, bold: Bool = false) -> some View {
            let words = Text(Markdown.inline(text)).font(.subheadline.weight(bold ? .semibold : .regular)).foregroundStyle(bold ? theme.ink : theme.prose)
                .multilineTextAlignment(table.sides[index] == .trailing ? .trailing : table.sides[index] == .center ? .center : .leading)
            return Group {
                if wraps[index] { words.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: side(index)) }
                else { words.frame(maxWidth: 260, alignment: side(index)).fixedSize() }
            }
            .padding(.horizontal, 10).padding(.vertical, 8).gridColumnAlignment(side(index).horizontal)
        }
        return Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
            GridRow { ForEach(table.header.indices, id: \.self) { cell(table.header[$0], $0, bold: true) } }
            ForEach(table.rows.indices, id: \.self) { row in
                (row == 0 ? theme.border : theme.border.opacity(0.6)).frame(height: 1).gridCellUnsizedAxes(.horizontal).gridCellColumns(table.header.count)
                GridRow { ForEach(table.rows[row].indices, id: \.self) { cell(table.rows[row][$0], $0) } }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).stroke(theme.border) }
    }

    var body: some View {
        let long = longest.map { $0 > 18 }, none = long.map { _ in false }
        Group {
            if table.header.count <= 3, long.contains(true) {
                // A few columns of prose: the long ones break to fit.
                grid(wraps: long)
            } else {
                ViewThatFits(in: .horizontal) {
                    grid(wraps: none)
                    ScrollView(.horizontal) { grid(wraps: none).padding(1) }
                }
            }
        }
        .padding(.vertical, 6)
    }
}

/// Buttons written into a page, each doing the one thing it names. One that
/// cannot be pressed says why under the row.
struct ButtonRow: View {
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @Environment(\.page) private var page
    @Environment(\.openURL) private var openURL
    let buttons: [ButtonSpec]
    @State private var note: String?
    @State private var failed = false

    /// Why a button is off: as written it can do nothing, or it changes the
    /// vault and there is no computer to change it on.
    private func problem(_ button: ButtonSpec) -> String? {
        if let problem = button.problem(on: page?.path ?? "") { return problem }
        return book.hasDesktop || ["open", "url"].contains(button.action) ? nil : book.needsDesktop("Connect a desktop to use this button.")
    }

    var body: some View {
        let problems = buttons.compactMap(problem)
        VStack(alignment: .leading, spacing: 4) {
            Flow(spacing: 8) {
                ForEach(buttons.indices, id: \.self) { index in
                    let button = buttons[index], off = problem(button) != nil
                    Button { press(button) } label: {
                        // One that is off stays readable: its name says what it would have done.
                        Text(button.label.isEmpty ? button.summary : button.label).font(.subheadline.weight(.semibold))
                            .foregroundStyle(off ? theme.muted : theme.onAccent).padding(.horizontal, 14).frame(minHeight: 44)
                            .background(off ? theme.active : theme.accent, in: RoundedRectangle(cornerRadius: 9))
                    }
                    .buttonStyle(.plain).disabled(off)
                    .accessibilityHint(button.summary)
                }
            }
            ForEach(Array(Set(problems)).sorted(), id: \.self) { Text($0).font(.footnote).foregroundStyle(theme.muted) }
            if let note { Text(note).font(.footnote).foregroundStyle(failed ? theme.late : theme.muted) }
        }
        .padding(.vertical, 6)
    }

    private func press(_ button: ButtonSpec) {
        guard let page else { return }
        if button.action == "url" {
            if let url = button.url.flatMap(URL.init) { openURL(url) }
            return
        }
        Task {
            var said: String?
            let problem = await book.attempt { said = try await book.press(button, on: page) }
            failed = problem != nil
            note = problem ?? said
        }
    }
}
