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

    private var isToday: Bool { book.shownPath == book.todayPath }
    private var selectedRow: String? {
        guard let path = book.shownPath else { return book.atHome ? "home" : nil }
        if !book.query.trimmed.isEmpty { return "search-" + path }
        if isToday { return "today" }
        if !book.collapsed.contains("recent"), book.recent.contains(path) { return "recent-" + path }
        if !book.collapsed.contains("favorites"), book.favorites.contains(path) { return "favorites-" + path }
        if !book.collapsed.contains("notes") { return "note-" + path }
        return nil
    }

    var body: some View {
        @Bindable var book = book
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                // What used to sit in a row pinned to the foot of the list.
                Menu {
                    Button(book.server == nil ? "Connect to desktop" : "Server", systemImage: "desktopcomputer") {
                        book.panel = .connection
                    }
                    AppearanceMenu()
                    Button("Refresh", systemImage: "arrow.clockwise") { Task { await book.run { try await book.refresh() } } }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "square.stack.3d.up").foregroundStyle(theme.muted).accessibilityHidden(true)
                        Text(book.name.isEmpty ? "Cortex" : book.name).fontWeight(.semibold).lineLimit(1)
                        Image(systemName: "chevron.down").font(.caption2).foregroundStyle(theme.muted).accessibilityHidden(true)
                    }.frame(minHeight: 44).contentShape(Rectangle()).foregroundStyle(theme.ink)
                }
                .accessibilityHint("Server, appearance and refresh")
                .simultaneousGesture(TapGesture().onEnded { focus = false })
                Spacer(minLength: 0)
            }.padding(.horizontal, 14)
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
                        .background(book.atHome ? theme.active : .clear, in: RoundedRectangle(cornerRadius: 6))
                        .overlay(alignment: .leading) {
                            if book.atHome { Capsule().fill(theme.accent).frame(width: 3).padding(.vertical, 7) }
                        }
                        .accessibilityAddTraits(book.atHome ? .isSelected : [])
                        .id("home")
                        Button {
                            focus = false
                            Task { await book.run { try await book.today() } }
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
                        .id("today")
                        group("recent", count: book.recent.count) {
                            forPath(book.recent, group: "recent")
                        }
                        if !book.favorites.isEmpty {
                            group("favorites", count: book.favorites.count) { forPath(book.favorites, group: "favorites") }
                        }
                        group("notes", count: book.entries.count) {
                            ForEach(book.outline.rows(expanded: book.expandedFolders)) { item in
                                switch item {
                                case let .folder(path, depth, count):
                                    folder(path, depth, count)
                                case let .note(entry, depth):
                                    row(entry, depth: depth)
                                }
                            }
                            if book.entries.isEmpty {
                                Text("No notes yet").foregroundStyle(theme.muted).padding()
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
            .refreshable { await book.run { try await book.refresh() } }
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

    @ViewBuilder private func group(_ name: String, count: Int, @ViewBuilder items: () -> some View) -> some View {
        let collapsed = book.collapsed.contains(name)
        Button {
            if collapsed { book.collapsed.remove(name) } else { book.collapsed.insert(name) }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: collapsed ? "chevron.right" : "chevron.down").font(.caption2).frame(width: 12)
                Text(name.uppercased()).font(.caption.weight(.semibold)).tracking(0.7)
                Text(String(count)).font(.caption.monospacedDigit())
                Spacer()
            }.padding(.horizontal, 6).frame(minHeight: 44).contentShape(Rectangle()).foregroundStyle(theme.muted)
        }.accessibilityValue(collapsed ? "Collapsed" : "Expanded")
        if !collapsed { items() }
    }

    private func folder(_ path: String, _ depth: Int, _ count: Int) -> some View {
        let expanded = book.expandedFolders.contains(path)
        return Button {
            if expanded { book.expandedFolders.remove(path) } else { book.expandedFolders.insert(path) }
        } label: {
            HStack(spacing: 7) {
                Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.caption2).frame(width: 12)
                Image(systemName: expanded ? "folder" : "folder.fill").font(.footnote).frame(width: 17)
                Text(String(path.split(separator: "/").last ?? "")).lineLimit(2).foregroundStyle(theme.prose)
                Spacer(minLength: 0)
                Text(String(count)).font(.caption.monospacedDigit())
            }.foregroundStyle(theme.muted).padding(.leading, 6 + CGFloat(min(depth, 4)) * 14).padding(.trailing, 10)
                .frame(minHeight: 44).contentShape(Rectangle())
        }.accessibilityValue(expanded ? "Expanded" : "Collapsed")
    }

    private func row(_ entry: Entry, depth: Int, group: String = "note") -> some View {
        let id = group + "-" + entry.path
        let active = id == selectedRow
        let starred = book.favorites.contains(entry.path)
        return Button {
            focus = false
            Task { await book.run { try await book.open(entry.path) } }
        } label: {
            HStack(spacing: 8) {
                if let icon = entry.icon, icon.count == 1 { Text(icon) }
                else {
                    Image(systemName: "doc").font(.footnote).frame(width: 16)
                        .foregroundStyle(active ? theme.accent : theme.muted)
                }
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
        .contextMenu {
            Button(starred ? "Remove favorite" : "Add favorite", systemImage: starred ? "star.slash" : "star") {
                Task { await book.run { try await book.favorite(entry.path) } }
            }
        }
    }
}
