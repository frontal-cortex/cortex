import SwiftUI

/// What the assistant has done in this vault: each request that has ended,
/// newest first, with what it said, the notes it touched and a way to take
/// it back. It has the page's place, like Home and the calendar.
struct History: View {
    let wide: Bool
    var lift: CGFloat = 0
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme
    /// The request whose Take back has been pressed once and waits to be pressed again.
    @State private var asking: String?
    /// The requests whose answer is shown whole.
    @State private var opened: Set<String> = []

    var body: some View {
        let ledger = book.ledger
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
                        note("Nothing yet. Hold the microphone and ask for something; what Claude does with it is kept here, and can be taken back.")
                    } else {
                        ProgressView().frame(maxWidth: .infinity).padding(.top, 30)
                    }
                } else {
                    ForEach(Past.days(ledger.entries)) { day in
                        Text(day.title.uppercased()).font(.caption.weight(.semibold)).tracking(0.7).foregroundStyle(theme.muted)
                            .padding(.top, 18).padding(.bottom, 6).accessibilityAddTraits(.isHeader)
                        ForEach(day.entries) { entry in
                            row(entry, ledger)
                            theme.border.frame(height: 1)
                        }
                    }
                    if ledger.more {
                        Button { Task { await book.loadHistory(older: true) } } label: {
                            HStack(spacing: 8) {
                                if ledger.reading { ProgressView() } else { Image(systemName: "ellipsis") }
                                Text("Show earlier requests")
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

    @ViewBuilder private func row(_ entry: Past, _ ledger: Ledger) -> some View {
        let whole = opened.contains(entry.id)
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if let date = entry.date {
                    Text(date, format: .dateTime.hour().minute()).font(.footnote.monospacedDigit()).foregroundStyle(theme.muted)
                }
                if let ending = entry.ending {
                    Text(ending).font(.footnote.weight(.semibold))
                        .foregroundStyle(entry.outcome == "failed" ? theme.late : theme.muted)
                }
                Spacer(minLength: 0)
                if let changed = entry.changed {
                    Text(changed).font(.footnote).foregroundStyle(theme.muted)
                }
            }
            Text(entry.asked).font(theme.font(19, .title3, bold: true)).foregroundStyle(entry.undone ? theme.muted : theme.ink)
                .strikethrough(entry.undone, color: theme.muted).fixedSize(horizontal: false, vertical: true)
            if !entry.say.isEmpty {
                // A long answer is cut short until it is pressed.
                Button {
                    if whole { opened.remove(entry.id) } else { opened.insert(entry.id) }
                } label: {
                    Text(entry.say).font(.subheadline).foregroundStyle(theme.prose).lineLimit(whole ? nil : 3)
                        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
                }
                .accessibilityHint(whole ? "Shows less" : "Shows all of it")
            }
            if let question = entry.question, !question.isEmpty {
                Text(question).font(.subheadline.italic()).foregroundStyle(theme.muted).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(entry.notes) { touched in
                Button {
                    Task { await book.run { try await book.visitPast(touched.path) } }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: touched.opens ? "doc" : "doc.badge.ellipsis").font(.footnote).frame(width: 22)
                            .foregroundStyle(theme.muted)
                        Text(touched.title).foregroundStyle(touched.opens && !entry.undone ? theme.link : theme.muted).lineLimit(2)
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        Text(touched.label).font(.caption).foregroundStyle(theme.muted)
                    }.font(.subheadline).frame(minHeight: 44).contentShape(Rectangle())
                }
                .disabled(!touched.opens || entry.undone)
                .accessibilityLabel("\(touched.title), \(touched.label.lowercased())")
            }
            if let refusal = ledger.refusals[entry.id] {
                Text(refusal).font(.footnote).foregroundStyle(theme.late).fixedSize(horizontal: false, vertical: true)
            }
            if entry.canTakeBack {
                let busy = ledger.takingBack == entry.id
                // Pressed once it asks, in its own place; pressed again it does.
                HStack(spacing: 10) {
                    if asking == entry.id {
                        Button {
                            asking = nil
                            Task { await book.takeBack(entry) }
                        } label: { chip("Take it back", "arrow.uturn.backward", strong: true) }
                        Button { asking = nil } label: { chip("Keep it", "xmark") }
                    } else {
                        Button { asking = entry.id } label: {
                            HStack(spacing: 7) {
                                if busy { ProgressView() } else { Image(systemName: "arrow.uturn.backward").font(.footnote.weight(.semibold)) }
                                Text(busy ? "Taking it back" : "Take back").fontWeight(.semibold)
                            }.font(.subheadline).foregroundStyle(theme.accent).frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .disabled(ledger.takingBack != nil)
                        .accessibilityHint("Undoes what this request changed and leaves everything since")
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.vertical, 12)
        .id(entry.id)
    }
}
