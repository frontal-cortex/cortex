import SwiftUI

struct Reader: View {
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme
    let note: Note
    let wide: Bool
    var lift: CGFloat = 0
    @State private var links: [Entry] = []
    @State private var position: Int?
    private var daily: Bool { book.todayPath == note.path }
    private var starred: Bool { book.favorites.contains(note.path) }

    var body: some View {
        // The page is the whole pane. The system keeps a band clear at the top
        // and the foot of each display, so nothing is pinned against either:
        // where the note is, its star and its length all scroll with it.
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Button { book.panel = .connection } label: {
                        Text(book.name).fontWeight(.semibold).lineLimit(1).frame(minHeight: 44)
                    }.buttonStyle(.plain)
                    if let folder = book.current?.folder {
                        Image(systemName: "chevron.right").font(.caption2)
                        Text(folder).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    Button {
                        Task { await book.run { try await book.favorite(note.path) } }
                    } label: {
                        Image(systemName: starred ? "star.fill" : "star").font(.body)
                            .foregroundStyle(starred ? theme.accent : theme.muted).frame(width: 44, height: 44)
                    }.accessibilityLabel(starred ? "Remove favorite" : "Add favorite").disabled(book.offline)
                }
                // The star's glyph, not its touch area, lines up with the text below.
                .font(.subheadline).foregroundStyle(theme.muted).padding(.trailing, -12)
                CopyLine().padding(.bottom, 10)
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    if let icon = note.frontmatter["icon"]?.string, icon.count == 1 { Text(icon).font(.title2) }
                    else if daily { Image(systemName: "calendar").font(.title2).foregroundStyle(theme.accent) }
                    Text(daily && note.title == book.day ? "Today" : note.title)
                        .font(theme.font(34, .largeTitle, bold: true)).accessibilityAddTraits(.isHeader)
                }
                .padding(.bottom, 6)
                // Tapped twice, the title is what is written: today's note has no title to change.
                .contentShape(Rectangle())
                .onTapGesture(count: 2) { book.edit(note, at: daily && note.title == book.day ? .end : .title) }
                NoteMetadata(note: note).padding(.bottom, wide ? 16 : 12)
                RowProperties(note: note).padding(.bottom, 12)
                // A collection's own page shows its views even when its text
                // does not place them: first, or under a page that already
                // lays out views of its own.
                let blocks = Markdown.blocks(note.body.components(separatedBy: "\n"))
                let own = Markdown.ownViews(blocks, path: note.path, frontmatter: note.frontmatter)
                let views = CollectionViews(collection: Row.page(note.path) ?? "",
                                            adds: !Markdown.adders(blocks).contains(Row.page(note.path) ?? ""))
                // A view is pressed, scrolled and dragged: two taps inside one are its own.
                if own == .first { views.onTapGesture(count: 2) {} }
                if note.body.trimmed.isEmpty, !book.offline {
                    Button("Start writing…") { book.edit(note, at: .end) }.padding(.vertical)
                }
                MarkdownBody(text: note.body, edit: { book.edit(note, at: .line($0)) }) { changed in
                    // A box is not ticked in the copy: there is nowhere to save it.
                    guard !book.offline else { return }
                    var updated = note
                    updated.body = changed
                    Task { await book.run { try await book.save(updated, original: note) } }
                }
                if own == .last { views.onTapGesture(count: 2) {} }
                if !links.isEmpty {
                    theme.border.frame(height: 1).padding(.vertical, 18)
                    Label("Linked from", systemImage: "link").font(.subheadline.bold()).foregroundStyle(theme.muted)
                    ForEach(links) { entry in
                        Button(entry.title) { Task { await book.run { try await book.open(entry.path, linked: true) } } }
                            .frame(minHeight: 44)
                    }
                }
                if !note.body.trimmed.isEmpty { NoteStatistics(text: note.body).padding(.top, 28) }
            }
            .environment(\.page, note)
            .frame(maxWidth: 650, alignment: .leading)
            .padding(.horizontal, wide ? 24 : 20).padding(.top, -lift).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        // Tapped twice anywhere else on the page, the note is gone on with from its end.
        .contentShape(Rectangle())
        .onTapGesture(count: 2) { book.edit(note, at: .end) }
        // Two taps are how a screen reader presses, so it is given the same thing by name.
        .accessibilityAction(named: "Edit note") { book.edit(note, at: .end) }
        .scrollPosition(id: $position, anchor: .top)
        .onAppear { position = book.readingAnchors[note.path] }
        .onChange(of: position) { _, value in
            if let value { book.readingAnchors[note.path] = value }
        }
        .refreshable { await book.sync() }
        .edgeFade(theme.panel)
        .background(theme.panel)
        .task(id: book.revision) {
            let result = (try? await book.links(to: note)) ?? []
            guard !Task.isCancelled else { return }
            links = result
        }
        .environment(\.openURL, OpenURLAction { url in
            if url.scheme == "cortex", let target = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value {
                Task { await book.run { try await book.follow(target) } }
                return .handled
            }
            return ["http", "https", "mailto"].contains(url.scheme) ? .systemAction : .discarded
        })
    }
}

struct NoteStatistics: View {
    @Environment(\.cortex) var theme
    let text: String
    var body: some View {
        let words = text.split(whereSeparator: \.isWhitespace).count
        Text("\(words) words  ·  \(text.count) characters  ·  \(max(1, (words + 199) / 200)) min read")
                .font(.caption).foregroundStyle(theme.muted)
    }
}

struct NoteMetadata: View {
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme
    let note: Note
    private var daily: Bool { book.todayPath == note.path }

    var body: some View {
        let items = HStack(spacing: 10) {
                if daily {
                    Text(Date.now, format: .dateTime.weekday(.wide).month(.wide).day())
                } else if let created = note.frontmatter["created"]?.string {
                    Text("Created \(created)")
                }
                if let entry = book.current {
                    Text("Edited \(Date(timeIntervalSince1970: entry.modified), format: .relative(presentation: .named))")
                }
        }.fixedSize(horizontal: false, vertical: true)
        let tags = ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(note.tags.indices, id: \.self) { i in
                    Text(note.tags[i]).foregroundStyle(theme.tag)
                        .padding(.horizontal, 7).padding(.vertical, 3)
                        .background(theme.tag.opacity(0.16), in: RoundedRectangle(cornerRadius: 4))
                }
            }
        }.scrollIndicators(.hidden)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) {
                items.fixedSize()
                if !note.tags.isEmpty { tags.frame(minWidth: 80) }
            }
            VStack(alignment: .leading, spacing: 6) {
                items
                if !note.tags.isEmpty { tags }
            }
        }.font(.caption).foregroundStyle(theme.muted)
    }
}

struct MarkdownBody: View {
    @Environment(\.cortex) var theme
    let text: String
    /// Asked to start writing at a line of the text: a block was tapped twice.
    var edit: ((Int) -> Void)?
    let update: (String) -> Void

    var body: some View {
        let lines = text.components(separatedBy: "\n")
        let blocks = Markdown.blocks(lines)
        let adders = Markdown.adders(blocks)
        let rows = ForEach(blocks.indices, id: \.self) { index in
            BlockView(block: blocks[index], lines: lines, adders: adders, edit: edit, update: update)
        }
        // A lazy stack guesses the height of what it has not drawn from what
        // it has. A chart among lines of text throws that off by screens, and
        // the page jumps; one that holds views is laid out whole.
        Group {
            if blocks.contains(where: \.isTall) {
                Whole { rows }
            } else {
                LazyVStack(alignment: .leading, spacing: 0) { rows }
            }
        }
        .scrollTargetLayout()
        .font(theme.font(18)).foregroundStyle(theme.prose).tint(theme.link)
    }
}

/// Blocks one under another, each exactly as wide as the page, as a lazy
/// stack lays them out. A plain stack is as wide as its widest block, so one
/// block a little too wide would widen every other.
private struct Whole: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let sizes = subviews.map { $0.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil)) }
        return CGSize(width: proposal.width ?? sizes.map(\.width).max() ?? 0, height: sizes.map(\.height).reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for subview in subviews {
            let offered = ProposedViewSize(width: bounds.width, height: nil)
            subview.place(at: CGPoint(x: bounds.minX, y: y), proposal: offered)
            y += subview.sizeThatFits(offered).height
        }
    }
}

/// One block of a note. Blocks side by side hold blocks of their own.
struct BlockView: View {
    @Environment(\.cortex) var theme
    let block: Markdown.Block
    let lines: [String]
    /// The collections this page's own buttons add rows to.
    let adders: Set<String>
    var edit: ((Int) -> Void)?
    let update: (String) -> Void
    /// The calendar for this task's day is open under it.
    @State private var choosing = false

    var body: some View {
        switch block {
        // Words are written where they are tapped twice, at the end of their line.
        case .line, .callout, .code, .table:
            content.contentShape(Rectangle()).onTapGesture(count: 2) { edit?(block.writingLine) }
        // Blocks side by side pass it on to the blocks they hold.
        case .columns: content
        // A view or a row of buttons is pressed for itself: two taps inside one start nothing.
        case .view, .views, .buttons: content.onTapGesture(count: 2) {}
        }
    }

    @ViewBuilder private var content: some View {
        switch block {
        case let .callout(_, kind, body):
            let icon = ["note": "📝", "tip": "💡", "info": "ℹ️", "warning": "⚠️", "danger": "🔥"][kind] ?? "📝"
            let tint = ["tip": theme.tag, "warning": theme.accent, "danger": Color.red][kind] ?? theme.link
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(icon)
                Text(Markdown.inline(body)).lineSpacing(3).textSelection(.enabled).highPriorityGesture(twice)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(12)
            .background(tint.opacity(0.13), in: RoundedRectangle(cornerRadius: 6))
        case let .code(_, language, source):
            VStack(alignment: .leading, spacing: 8) {
                if !language.isEmpty { Text(language).font(.caption).foregroundStyle(theme.muted) }
                ScrollView(.horizontal) {
                    Text(source).font(.system(.subheadline, design: .monospaced)).textSelection(.enabled).highPriorityGesture(twice)
                }
            }
            .padding(12).background(theme.active.opacity(0.55), in: RoundedRectangle(cornerRadius: 6))
            .overlay { RoundedRectangle(cornerRadius: 6).stroke(theme.border) }
        case let .line(i):
            line(lines[i], lines: lines, i: i)
        case let .view(_, kind, spec):
            ViewBlock(kind: kind, spec: spec, adds: !adders.contains(Spec.collection(Spec.source(spec)) ?? ""))
        case let .views(_, collection):
            CollectionViews(collection: collection, adds: !adders.contains(collection))
        case let .buttons(_, buttons):
            ButtonRow(buttons: buttons)
        case let .table(_, table):
            TableBlock(table: table)
        case let .columns(_, ratios, columns):
            ColumnsBlock(ratios: ratios, columns: columns, lines: lines, adders: adders, edit: edit, update: update)
        }
    }

    @ViewBuilder private func line(_ value: String, lines: [String], i: Int) -> some View {
        if value.hasPrefix("- [ ] ") || value.lowercased().hasPrefix("- [x] ") {
            let done = value.lowercased().hasPrefix("- [x] ")
            // The task's day reads as a day, and is changed on a calendar.
            let day = Due.day(in: value)
            let finished = done ? Due.finished(in: value) : nil
            let words = String((finished == nil ? Due.words(value) : Due.done(value)).dropFirst(6))
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 1) {
                    Button {
                        var copy = lines
                        copy[i] = (done ? "- [ ] " : "- [x] ") + value.dropFirst(6)
                        update(copy.joined(separator: "\n"))
                    } label: {
                        Image(systemName: done ? "checkmark.square.fill" : "square")
                            .font(.body).foregroundStyle(done ? theme.accent : theme.muted)
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel((done ? "Reopen " : "Complete ") + words)
                    Text(Markdown.inline(words)).strikethrough(done)
                        .foregroundStyle(done ? theme.muted : theme.prose)
                    if let finished {
                        // A finished task says when it was finished, and has no day left to change.
                        Label("Done " + Day.friendly(finished), systemImage: "checkmark")
                            .font(.footnote).foregroundStyle(theme.muted).fixedSize().padding(.leading, 8)
                    } else if let day {
                        let late = !done && day < Journal.day()
                        Button { choosing.toggle() } label: {
                            Label(Due.label(day), systemImage: "calendar")
                                .font(.footnote.weight(.medium)).foregroundStyle(late ? theme.late : theme.muted)
                                .padding(.horizontal, 8).padding(.vertical, 4)
                                .background((late ? theme.late : theme.muted).opacity(choosing ? 0.26 : 0.13), in: Capsule())
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).fixedSize().padding(.leading, 8)
                        .accessibilityLabel((late ? "Was due " : "Due ") + Due.label(day)).accessibilityHint("Changes the day")
                    }
                }
                if choosing, day != nil, finished == nil {
                    DuePicker(day: day, pick: { chosen in
                        choosing = false
                        var copy = lines
                        copy[i] = Due.set(chosen, in: value)
                        update(copy.joined(separator: "\n"))
                    }, close: { choosing = false })
                    // Two quick taps on the calendar turn its pages: they do not start the writing.
                    .padding(.leading, 12).onTapGesture(count: 2) {}
                }
            }.padding(.leading, -12)
        } else if value.hasPrefix("#") && value.drop(while: { $0 == "#" }).first == " " {
            Text(Markdown.inline(String(value.drop(while: { $0 == "#" })).trimmed))
                .font(theme.font(value.hasPrefix("# ") ? 28 : 23, .title2, bold: true))
                .foregroundStyle(theme.ink).accessibilityAddTraits(.isHeader).padding(.top, 4).padding(.bottom, 5)
        } else if value.hasPrefix("> ") {
            Text(Markdown.inline(String(value.dropFirst(2)))).italic()
                .padding(.leading, 14).padding(.vertical, 5)
                .overlay(alignment: .leading) { Rectangle().fill(theme.muted).frame(width: 3) }
        } else if value.trimmed.isEmpty {
            Color.clear.frame(height: 10)
        } else {
            let (words, pictures) = Markdown.pictures(in: value)
            if pictures.isEmpty {
                prose(value)
            } else {
                // A photograph captured with a line is shown under its words.
                VStack(alignment: .leading, spacing: 6) {
                    if !words.isEmpty && words != "-" { prose(words) }
                    ForEach(pictures, id: \.self) { Picked(path: $0) }
                }
            }
        }
    }

    private func prose(_ value: String) -> some View {
        Text(Markdown.inline(value.hasPrefix("- ") ? "•  " + value.dropFirst(2) : value))
            .lineSpacing(3).padding(.vertical, 2).textSelection(.enabled).highPriorityGesture(twice)
    }

    /// Text that can be selected takes two taps for itself, to select a word.
    /// Here they start the writing, and holding the text still selects it.
    private var twice: some Gesture {
        TapGesture(count: 2).onEnded { edit?(block.writingLine) }
    }
}

/// A picture kept in the vault, fetched from the computer when it comes into view.
private struct Picked: View {
    let path: String
    @Environment(Workspace.self) private var book
    @Environment(\.cortex) private var theme
    @State private var picture: UIImage?
    @State private var missing = false

    var body: some View {
        Group {
            if let picture {
                Image(uiImage: picture).resizable().scaledToFit()
                    .frame(maxWidth: 440, maxHeight: 360, alignment: .leading)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
                    .accessibilityLabel("Picture")
            } else {
                HStack(spacing: 8) {
                    if missing { Image(systemName: "photo").foregroundStyle(theme.muted) } else { ProgressView() }
                    Text(missing ? "This picture is on your computer." : "Loading the picture").font(.footnote).foregroundStyle(theme.muted)
                }
                .frame(maxWidth: 440, minHeight: 64)
                .background(theme.active.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(.vertical, 4)
        .task(id: path) {
            guard picture == nil else { return }
            if let data = await book.asset(path), let image = UIImage(data: data) {
                picture = await image.byPreparingForDisplay() ?? image
            } else { missing = true }
        }
    }
}
