import SwiftUI

/// What the assistant has done in this vault: each conversation with it, the
/// one last spoken in first, as what it began with and where it has got to.
/// Pressed, one opens whole (Conversation.swift). It has the page's place,
/// like Home and the calendar.
struct History: View {
    let wide: Bool
    var lift: CGFloat = 0
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme

    var body: some View {
        let ledger = book.ledger
        ScrollViewReader { reader in
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(book.name.isEmpty ? "Cortex" : book.name).font(.subheadline).foregroundStyle(theme.muted).frame(minHeight: 44)
                    Text("What Claude did").font(theme.font(34, .largeTitle, bold: true)).accessibilityAddTraits(.isHeader)
                }.padding(.bottom, 14)
                if book.server == nil {
                    note("Requests go to Claude on your computer. Connect to a desktop vault to see what it has done there.")
                } else if let problem = ledger.problem, ledger.entries.isEmpty {
                    note(problem)
                    Button { Task { await book.loadHistory() } } label: { chip("Try again", "arrow.clockwise") }.padding(.top, 10)
                } else if ledger.entries.isEmpty {
                    if ledger.read {
                        note("Nothing yet. Hold the microphone and ask for something; each conversation with Claude is kept here, to read again, go on with or take back.")
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                    }
                } else {
                    ForEach(Talk.days(ledger.entries)) { day in
                        Text(day.title.uppercased()).font(.caption.weight(.semibold)).tracking(0.7).foregroundStyle(theme.muted)
                            .padding(.top, 18).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
                        ForEach(day.talks) { talk in
                            row(talk).id(talk.id)
                            theme.border.frame(height: 1)
                        }
                    }
                    if ledger.more {
                        Button { Task { await book.loadHistory(older: true) } } label: {
                            HStack(spacing: 8) {
                                if ledger.reading { ProgressView() } else { Image(systemName: "ellipsis") }
                                Text("Show earlier conversations")
                            }.font(.subheadline).foregroundStyle(theme.muted).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
                        }.disabled(ledger.reading).padding(.top, 8)
                    }
                }
            }
            .frame(maxWidth: 650, alignment: .leading)
            .padding(.horizontal, wide ? 24 : 20).padding(.top, -lift).padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .refreshable { await book.loadHistory() }
        .edgeFade(theme.panel)
        .background(theme.panel)
        .buttonStyle(.plain)
        // Back from a conversation, the list is where it was left: at that conversation.
        .onAppear {
            guard let left = ledger.left, ledger.entries.contains(where: { $0.talk == left }) else { return }
            reader.scrollTo(left, anchor: .center)
            ledger.arrived()
        }
        }
        // Read on arrival, and again when the notes were read again: a request may have ended since.
        .task(id: book.revision) { await book.loadHistory() }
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

    /// A conversation, as its latest request: pressed, it opens whole.
    private func row(_ talk: Talk) -> some View {
        let latest = talk.latest
        return Button { book.showTalk(talk.id) } label: {
            VStack(alignment: .leading, spacing: 7) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if let date = latest.date {
                        Text(date, format: .dateTime.hour().minute()).font(.footnote.monospacedDigit()).foregroundStyle(theme.muted)
                    }
                    if let length = talk.length {
                        Text(length).font(.footnote.weight(.semibold)).foregroundStyle(theme.muted)
                    }
                    if let ending = latest.ending {
                        Text(ending).font(.footnote.weight(.semibold))
                            .foregroundStyle(latest.outcome == "failed" ? theme.late : theme.muted)
                    }
                    Spacer(minLength: 0)
                    if let changed = latest.changed {
                        Text(changed).font(.footnote).foregroundStyle(theme.muted)
                    }
                    Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(theme.muted.opacity(0.7))
                        .accessibilityHidden(true)
                }
                let alone = talk.count == 1 && latest.undone
                Text(talk.subject).font(theme.font(19, .title3, bold: true)).foregroundStyle(alone ? theme.muted : theme.ink)
                    .strikethrough(alone, color: theme.muted).lineLimit(2)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                if let since = talk.since {
                    // Where it has got to, when that is further than where it began.
                    Label(since, systemImage: "arrow.turn.down.right").font(.subheadline.weight(.medium)).foregroundStyle(theme.ink)
                        .lineLimit(1)
                }
                if let said = latest.preview {
                    Text(said).font(.subheadline).foregroundStyle(theme.prose).lineLimit(2).multilineTextAlignment(.leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 12).contentShape(Rectangle())
        }
        .accessibilityHint("Opens the conversation, to read all of it or go on with it")
        .id(talk.id)
    }
}
