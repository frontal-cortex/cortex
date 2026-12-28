import SwiftUI

struct Library: View {
    let wide: Bool
    var lift: CGFloat = 0
    @Environment(Workspace.self) var book
    @Environment(Voice.self) private var voice
    @Environment(\.cortex) var theme
    @State private var matches: [Entry] = []
    @State private var position: String?
    @State private var finding = false
    @State private var searchError: String?
    @FocusState private var focus: Bool
    /// The group each note was last pressed in. A note listed in more than one
    /// stays marked where it was pressed, so the list does not leave for its other row.
    @State private var pressed: [String: String] = [:]

    /// The calendar is up, or today's note, which is read from it.
    private var isToday: Bool { book.shownPath == book.todayPath || (book.atCalendar && book.shownPath == nil) }
    /// Home is marked until a note is asked for, not until it arrives.
    private var onHome: Bool { book.atHome && book.shownPath == nil }
    private var selectedRow: String? {
        guard let path = book.shownPath else { return book.atHome ? "home" : book.atCalendar ? "today" : nil }
        if !book.query.trimmed.isEmpty { return "search-" + path }
        if let group = pressed[path], stands(group, path) { return group + "-" + path }
        if isToday { return "today" }
        // Otherwise the first place the list has it, from the top.
        if stands("favorites", path) { return "favorites-" + path }
        if let name = Shelf.collection(of: path), open("collections") {
            // A row of a collection with no page is listed under it. Any other marks the collection's own line.
            if book.expandedFolders.contains("collections/" + name), stands("row", path) { return "row-" + path }
            return "collection-" + name
        }
        if stands("recent", path) { return "recent-" + path }
        if stands("note", path) { return "note-" + path }
        if stands("vault", path) { return "vault-" + path }
        return nil
    }

    private func open(_ group: String) -> Bool { !book.collapsed.contains(group) }
    private var recent: [Entry] { Shelf.recent(book.recent, among: book.entries) }

    /// Whether the group a row was pressed in still lists the note.
    private func stands(_ group: String, _ path: String) -> Bool {
        switch group {
        case "recent": open("recent") && recent.contains { $0.path == path }
        case "favorites": open("favorites") && book.favorites.contains(path)
        case "note": open("notes") && book.shelf.notes.lists(path)
        case "vault": open("vault") && book.shelf.vault.lists(path)
        case "row": open("collections") && book.shelf.rows.contains { book.expandedFolders.contains($0.key) && $0.value.contains { $0.path == path } }
        default: false
        }
    }

    var body: some View {
        @Bindable var book = book
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                // Which vault this is. Its settings are with the other controls,
                // under More in the toolbar; pressing the name shows where it is served from.
                Button {
                    focus = false
                    book.panel = .connection
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "square.stack.3d.up").foregroundStyle(theme.muted).accessibilityHidden(true)
                        Text(book.name.isEmpty ? "Cortex" : book.name).fontWeight(.semibold).lineLimit(1)
                    }.frame(minHeight: 44).contentShape(Rectangle()).foregroundStyle(theme.ink)
                }
                .buttonStyle(.plain)
                .accessibilityHint(book.server == nil ? "Connects to a desktop vault" : "Shows the server this vault comes from")
                Spacer(minLength: 0)
            }.padding(.horizontal, 14)
            CopyLine().padding(.horizontal, 14).padding(.bottom, 8)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(theme.muted)
                TextField("Search notes", text: $book.query, prompt: Text("Search…").foregroundStyle(theme.muted))
                    .autocorrectionDisabled().textInputAutocapitalization(.never).focused($focus)
                    .submitLabel(.search)
                if focus || !book.query.isEmpty {
                    Button { book.query = ""; focus = false } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(theme.muted).frame(width: 38, height: 42)
                    }.accessibilityLabel("Clear search")
                }
            }
            .padding(.leading, 10).frame(minHeight: 44)
            .background(theme.panel.opacity(0.5), in: RoundedRectangle(cornerRadius: 7))
            .overlay { RoundedRectangle(cornerRadius: 7).stroke(focus ? theme.accent : theme.border) }
            .padding(.horizontal, 10).padding(.bottom, 8)
            rule
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    if book.query.trimmed.isEmpty {
                        Button {
                            focus = false
                            book.showHome()
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "house").foregroundStyle(theme.accent)
                                Text("Home")
                                Spacer()
                            }.padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .background(onHome ? theme.active : .clear, in: RoundedRectangle(cornerRadius: 6))
                        .overlay(alignment: .leading) {
                            if onHome { Capsule().fill(theme.accent).frame(width: 3).padding(.vertical, 7) }
                        }
                        .accessibilityAddTraits(onHome ? .isSelected : [])
                        .id("home")
                        // The calendar on today, as the toolbar's button shows it.
                        Button {
                            focus = false
                            book.showCalendar()
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "calendar").foregroundStyle(theme.accent)
                                Text("Today")
                                Spacer()
                                Text(Date.now, format: .dateTime.month(.abbreviated).day()).font(.footnote).foregroundStyle(theme.muted)
                            }.padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .background(isToday ? theme.active : .clear, in: RoundedRectangle(cornerRadius: 6))
                        .overlay(alignment: .leading) {
                            if isToday { Capsule().fill(theme.accent).frame(width: 3).padding(.vertical, 7) }
                        }
                        .accessibilityAddTraits(isToday ? .isSelected : [])
                        .accessibilityHint("Shows the calendar on today")
                        .id("today")
                        if !book.favorites.isEmpty {
                            group("favorites", count: book.favorites.count) { forPath(book.favorites, group: "favorites") }
                        }
                        // One line for each collection, however many rows it holds.
                        if !book.shelf.collections.isEmpty {
                            group("collections", count: book.shelf.collections.count) {
                                ForEach(book.shelf.collections) { item in
                                    collection(item)
                                    if item.page == nil, book.expandedFolders.contains(item.folder) {
                                        ForEach(book.shelf.rows[item.folder] ?? []) { row($0, depth: item.depth + 1, group: "row") }
                                    }
                                }
                            }
                        }
                        if !recent.isEmpty {
                            group("recent", count: recent.count) {
                                ForEach(recent) { row($0, depth: 0, group: "recent") }
                            }
                        }
                        // The notes somebody wrote as notes, newest first. A long folder holds the rest back.
                        group("notes", count: book.shelf.noteCount) {
                            outline(book.shelf.notes.rows(expanded: book.expandedFolders, whole: book.wholeFolders, limit: Shelf.limit,
                                                          keep: book.shownPath), group: "note")
                            if book.shelf.noteCount == 0 {
                                Text("No notes yet").foregroundStyle(theme.muted).padding()
                            }
                        }
                        // Templates and the vault's own files, out of the way of the notes.
                        if book.shelf.vaultCount > 0 {
                            group("vault", title: "Vault files", count: book.shelf.vaultCount) {
                                outline(book.shelf.vault.rows(expanded: book.expandedFolders), group: "vault")
                            }
                        }
                        if !book.trashed.isEmpty {
                            group("trash", count: book.trashed.count) {
                                ForEach(book.trashed) { binned($0) }
                            }
                        }
                        // The sample vault's way out, where the list ends.
                        if book.server == nil {
                            rule.padding(.horizontal, 6).padding(.vertical, 8)
                            Button { book.panel = .connection } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: "desktopcomputer")
                                    Text("Connect to desktop")
                                    Spacer(minLength: 0)
                                }.foregroundStyle(theme.muted).padding(.horizontal, 10).frame(minHeight: 44).contentShape(Rectangle())
                            }
                        }
                    } else if finding {
                        ProgressView().frame(maxWidth: .infinity).padding()
                    } else if matches.isEmpty {
                        Text(searchError ?? "No matching notes").foregroundStyle(theme.muted).padding()
                    } else {
                        ForEach(matches) { entry in row(entry, depth: 0, group: "search") }
                    }
                }.scrollTargetLayout().padding(.horizontal, 6).padding(.vertical, 4)
            }
            .scrollPosition(id: $position)
            .onAppear { position = book.libraryAnchor }
            .onChange(of: position) { _, value in
                if let value, book.query.isEmpty { book.libraryAnchor = value }
            }
            .onChange(of: selectedRow) { _, id in
                if wide, let id, book.query.isEmpty { position = id }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await book.sync() }
            .edgeFade(theme.sidebar)
        }
        .font(.subheadline)
        .buttonStyle(.plain)
        .padding(.top, -lift)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(theme.sidebar.ignoresSafeArea())
        .onChange(of: book.searchRequested, initial: true) {
            if book.searchRequested { focus = true; book.searchRequested = false }
        }
        // Speak and New note are in the toolbar: either one ends a search being typed.
        .onChange(of: voice.open) { _, open in if open { focus = false } }
        .onChange(of: book.draft == nil) { _, closed in if !closed { focus = false } }
        .task(id: SearchKey(query: book.query, vault: book.name, version: book.revision)) {
            let text = book.query.trimmed
            matches = []
            searchError = nil
            finding = !text.isEmpty
            guard finding else { return }
            do {
                try await Task.sleep(for: .milliseconds(210))
                let results = try await book.search(text)
                try Task.checkCancellation()
                matches = results
            } catch {
                if Task.isCancelled { return }
                searchError = error.localizedDescription
            }
            finding = false
        }
    }

    private struct SearchKey: Equatable { let query, vault: String; let version: Int }
    private var rule: some View { theme.border.frame(height: 1) }

    private func forPath(_ paths: [String], group: String) -> some View {
        ForEach(paths.compactMap { path in book.entries.first { $0.path == path } }) { entry in
            row(entry, depth: 0, group: group)
        }
    }

    @ViewBuilder private func group(_ name: String, title: String? = nil, count: Int, @ViewBuilder items: () -> some View) -> some View {
        let collapsed = book.collapsed.contains(name)
        Button {
            if collapsed { book.collapsed.remove(name) } else { book.collapsed.insert(name) }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: collapsed ? "chevron.right" : "chevron.down").font(.caption2).frame(width: 12)
                Text((title ?? name).uppercased()).font(.caption.weight(.semibold)).tracking(0.7)
                Text(String(count)).font(.caption.monospacedDigit())
                Spacer()
            }.padding(.horizontal, 6).frame(minHeight: 44).contentShape(Rectangle()).foregroundStyle(theme.muted)
        }.accessibilityValue(collapsed ? "Collapsed" : "Expanded")
        if !collapsed { items() }
    }

    private func outline(_ rows: [Outline.Row], group: String) -> some View {
        ForEach(rows) { item in
            switch item {
            case let .folder(path, depth, count): folder(path, depth, count)
            case let .note(entry, depth): row(entry, depth: depth, group: group)
            case let .more(parent, hidden, depth):
                rest("Show \(hidden) more", "ellipsis", depth) { book.wholeFolders.insert(parent) }
            case let .fewer(parent, depth):
                rest("Show fewer", "chevron.up", depth) { book.wholeFolders.remove(parent) }
            }
        }
    }

    /// The line that opens the rest of a long folder, or closes it again.
    private func rest(_ title: String, _ symbol: String, _ depth: Int, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: symbol).font(.footnote).frame(width: 22)
                Text(title).font(.footnote)
                Spacer(minLength: 0)
            }.foregroundStyle(theme.muted).padding(.leading, 12 + CGFloat(min(depth, 4)) * 15).padding(.trailing, 9)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
    }

    private func folder(_ path: String, _ depth: Int, _ count: Int) -> some View {
        let expanded = book.expandedFolders.contains(path)
        return Button {
            if expanded { book.expandedFolders.remove(path) } else { book.expandedFolders.insert(path) }
        } label: {
            // Laid out as a note is, so a folder among notes keeps their line. What opens it is at the far end.
            HStack(spacing: 8) {
                Image(systemName: expanded ? "folder" : "folder.fill").font(.footnote).frame(width: 22)
                Text(Names.display(String(path.split(separator: "/").last ?? ""))).lineLimit(2).foregroundStyle(theme.prose)
                Spacer(minLength: 0)
                Text(String(count)).font(.caption.monospacedDigit())
                Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2).frame(width: 12)
            }.foregroundStyle(theme.muted).padding(.leading, 12 + CGFloat(min(depth, 4)) * 15).padding(.trailing, 10)
                .frame(minHeight: 44).contentShape(Rectangle())
        }.accessibilityValue(expanded ? "Expanded" : "Collapsed")
    }

    /// A collection: its page when it has one, and otherwise its rows, listed under it.
    private func collection(_ item: Shelf.Collection) -> some View {
        let active = selectedRow == "collection-" + item.name
        let expanded = book.expandedFolders.contains(item.folder)
        let bare = book.shelf.collections.contains { $0.page == nil }
        return Button {
            focus = false
            if let page = item.page {
                pressed[page] = nil
                Task { await book.run { try await book.open(page) } }
            } else if expanded { book.expandedFolders.remove(item.folder) } else { book.expandedFolders.insert(item.folder) }
        } label: {
            HStack(spacing: 8) {
                // One width for a picture or the plain mark, so the titles line up.
                Group {
                    if let icon = item.icon, icon.count == 1 { Text(icon) }
                    else { Image(systemName: "tablecells").font(.footnote).foregroundStyle(active ? theme.accent : theme.muted) }
                }.frame(width: 22)
                Text(item.title).lineLimit(2).foregroundStyle(active ? theme.ink : theme.prose)
                Spacer(minLength: 0)
                Text(String(item.rows)).font(.caption.monospacedDigit()).foregroundStyle(theme.muted)
                // Only a collection with no page opens in place. The room is kept on every line, so the counts line up.
                if bare {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2).foregroundStyle(theme.muted)
                        .frame(width: 12).opacity(item.page == nil ? 1 : 0)
                }
            }
            .padding(.leading, 12 + CGFloat(min(item.depth, 4)) * 15).padding(.trailing, 10)
            .frame(minHeight: 44).contentShape(Rectangle())
            .background(active ? theme.active : .clear, in: RoundedRectangle(cornerRadius: 6))
            .overlay(alignment: .leading) { if active { Capsule().fill(theme.accent).frame(width: 3).padding(.vertical, 7) } }
        }
        .id("collection-" + item.name)
        .accessibilityLabel("\(item.title), \(item.rows) \(item.rows == 1 ? "row" : "rows")")
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityValue(item.page == nil ? (expanded ? "Expanded" : "Collapsed") : "")
    }

    /// A note in the trash. Pressing it puts it back.
    private func binned(_ item: Trashed) -> some View {
        Button {
            Task { await book.run { try await book.restore(item) } }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "trash").font(.footnote).frame(width: 22)
                Text(item.title.isEmpty ? "Untitled" : item.title).lineLimit(2).foregroundStyle(theme.prose)
                Spacer(minLength: 0)
                Text("Restore").font(.footnote).foregroundStyle(theme.accent)
            }.foregroundStyle(theme.muted).padding(.leading, 12).padding(.trailing, 10).padding(.vertical, 5)
                .frame(minHeight: 44).contentShape(Rectangle())
        }
        .disabled(book.offline)
        .accessibilityLabel(item.title.isEmpty ? "Untitled" : item.title)
        .accessibilityHint("Puts it back at \(item.original_path)")
    }

    private func row(_ entry: Entry, depth: Int, group: String = "note") -> some View {
        let id = group + "-" + entry.path
        let active = id == selectedRow
        let starred = book.favorites.contains(entry.path)
        return Button {
            focus = false
            pressed[entry.path] = group
            Task { await book.run { try await book.open(entry.path) } }
        } label: {
            HStack(spacing: 8) {
                Group {
                    if let icon = entry.icon, icon.count == 1 { Text(icon) }
                    else { Image(systemName: "doc").font(.footnote).foregroundStyle(active ? theme.accent : theme.muted) }
                }.frame(width: 22)
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry.title).lineLimit(2).foregroundStyle(active ? theme.ink : theme.prose)
                    if group == "search" {
                        Text(entry.folder).font(.caption).foregroundStyle(theme.muted)
                        if let snippet = entry.snippet, !snippet.isEmpty {
                            Text(snippet.replacingOccurrences(of: "</?mark>", with: "", options: .regularExpression))
                                .font(.footnote).foregroundStyle(theme.muted).lineLimit(2)
                        }
                    }
                }
                Spacer(minLength: 0)
                if starred { Image(systemName: "star.fill").font(.caption).foregroundStyle(theme.accent) }
            }
            .padding(.leading, 12 + CGFloat(max(0, min(depth, 4))) * 15).padding(.trailing, 9).padding(.vertical, 5)
            .frame(minHeight: 44).contentShape(Rectangle())
            .background(active ? theme.active : .clear, in: RoundedRectangle(cornerRadius: 6))
            .overlay(alignment: .leading) { if active { Capsule().fill(theme.accent).frame(width: 3).padding(.vertical, 7) } }
        }
        .id(id)
        .accessibilityAddTraits(active ? .isSelected : [])
        // Only the copy is on show: a note that is not in it waits for the computer.
        // Pressed, it says so where the copy is said.
        .opacity(book.readable(entry.path) ? 1 : 0.45)
        .accessibilityHint(book.readable(entry.path) ? "" : "Not on this phone. It opens when your computer can be reached.")
        .contextMenu {
            if !book.offline {
                Button(starred ? "Remove favorite" : "Add favorite", systemImage: starred ? "star.slash" : "star") {
                    Task { await book.run { try await book.favorite(entry.path) } }
                }
            }
        }
    }
}
