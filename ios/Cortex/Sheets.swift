import SwiftUI

struct Connect: View {
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme
    @Environment(\.dismiss) var dismiss
    @State private var address = ""
    @State private var code = ""
    @State private var failure: String?
    @State private var working = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    Label("Cortex", systemImage: "square.stack.3d.up").font(.subheadline.bold()).foregroundStyle(theme.muted)
                    Text("Connect to Cortex").font(theme.font(31, .title, bold: true))
                    Text("On your desktop, open Settings → Serve to my devices. Turn on serving and enter the HTTPS address shown there. Keep Tailscale connected on both devices.")
                        .font(.subheadline).foregroundStyle(theme.muted).lineSpacing(3)
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Server address").font(.subheadline.bold())
                        TextField("https://mac.example.ts.net", text: $address)
                            .keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .padding().background(theme.sidebar, in: RoundedRectangle(cornerRadius: 14))
                        SecureField("Pairing code, if required", text: $code)
                            .padding().background(theme.sidebar, in: RoundedRectangle(cornerRadius: 14))
                    }
                    if let failure { Text(failure).foregroundStyle(.red).font(.subheadline) }
                    Button {
                        run {
                            let connection = try Connection(address: address, code: code)
                            try await book.connect(connection)
                        }
                    } label: {
                        Text(working ? "Connecting…" : "Connect").foregroundStyle(theme.onAccent).frame(maxWidth: .infinity).padding(.vertical, 6)
                    }.buttonStyle(.borderedProminent).disabled(working || address.trimmed.isEmpty)
                    if book.server != nil {
                        Button("Disconnect and open sample vault", role: .destructive) {
                            run { try book.useSample() }
                        }.frame(maxWidth: .infinity).disabled(working)
                    } else {
                        Text("The sample vault stays on this iPhone. Connecting won’t upload it.").font(.footnote).foregroundStyle(theme.muted)
                    }
                    // Which build this is: two that look alike are told apart here.
                    Text(Build.label).font(.footnote).monospacedDigit().foregroundStyle(theme.muted)
                        .frame(maxWidth: .infinity).padding(.top, 6)
                }.padding(.horizontal, 24).padding(.bottom, 25)
            }
            .scrollDismissesKeyboard(.interactively)
            .foregroundStyle(theme.ink).background(theme.panel)
            .toolbar {
                // With the other controls, on the trailing side.
                ToolbarItem(placement: .topBarTrailing) { Button("Cancel", systemImage: "xmark") { dismiss() }.disabled(working) }
            }
        }
        .interactiveDismissDisabled(working)
        .onAppear { address = book.server?.connection.base.absoluteString ?? "" }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        guard !working else { return }
        working = true
        failure = nil
        Task {
            defer { working = false }
            do { try await action(); dismiss() }
            catch { failure = error.localizedDescription }
        }
    }
}

struct Editor: View {
    @Bindable var draft: Draft
    let wide: Bool
    @Environment(Workspace.self) var book
    @Environment(\.cortex) var theme
    @State private var failure: String?
    @State private var saving = false
    @State private var discard = false
    /// The calendar for the line's day is open where the keyboard was.
    @State private var choosing = false
    @FocusState private var titleFocus: Bool
    /// The header makes room while the body is written or given a day.
    private var writing: Bool { draft.bodyFocused || choosing }
    private var daily: Bool { draft.original?.path == book.todayPath && draft.title == book.day }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            // Cancel and Save are in the toolbar, on the trailing side with every other control.
            Text(draft.original == nil ? "New note" : book.name + "  ›  " + (book.current?.folder ?? "Notes"))
                .font(.subheadline).foregroundStyle(theme.muted).lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            theme.border.frame(height: 1)
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                if daily && !titleFocus {
                    Image(systemName: "calendar").font(.title2).foregroundStyle(theme.accent)
                    Button("Today") { titleFocus = true }.buttonStyle(.plain)
                }
                TextField("Title", text: $draft.title, prompt: Text("Title").foregroundStyle(theme.muted), axis: .vertical)
                    .focused($titleFocus).lineLimit(1...2)
                    .frame(width: daily && !titleFocus ? 0 : nil)
                    .opacity(daily && !titleFocus ? 0 : 1)
                    .accessibilityHidden(daily && !titleFocus)
            }
            .font(theme.font(writing ? 23 : 34, writing ? .title2 : .largeTitle, bold: true))
            .foregroundStyle(theme.ink).padding(.vertical, writing ? 4 : 12)
            if !writing && !titleFocus, let note = draft.original {
                NoteMetadata(note: note).padding(.bottom, 10)
            }
            theme.border.frame(height: 1)
            SourceEditor(draft: draft, theme: theme)
            if let failure {
                Text(failure).font(.footnote).foregroundStyle(.red)
                if draft.original != nil { Button("Save as a new note") { save(copy: true) } }
            }
            if !choosing, draft.bodyFocused, let completing = draft.completing {
                // A link or a tag being written is finished from the names the vault
                // already has, in a row over the tools: they need not be typed out.
                let names = fitting(completing)
                if !names.isEmpty {
                    theme.border.frame(height: 1)
                    ScrollView(.horizontal) {
                        HStack(spacing: 6) {
                            ForEach(names, id: \.self) { name in
                                Button { draft.complete(name) } label: {
                                    Text(completing == .link(completing.written) ? name : "#" + name)
                                        .font(.subheadline).lineLimit(1).foregroundStyle(theme.ink)
                                        .padding(.horizontal, 11).frame(minHeight: 32)
                                        .background(theme.active, in: Capsule())
                                        .frame(minHeight: 44).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityHint(completing == .link(completing.written) ? "Links to this note" : "Adds this tag")
                            }
                        }
                    }
                    .scrollIndicators(.hidden)
                }
            }
            if choosing {
                // The calendar takes the keyboard's place: nothing comes up over the page.
                theme.border.frame(height: 1)
                Text(draft.dueWords.isEmpty ? "A new task" : draft.dueWords)
                    .font(.footnote).foregroundStyle(theme.muted).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 8)
                DuePicker(day: draft.due, pick: { draft.due($0) }, close: { draft.bodyFocused = true })
            }
            theme.border.frame(height: 1)
            // The tools are under the thumb that holds the phone, at the trailing end.
            HStack(spacing: 0) {
                if wide && !titleFocus && !writing {
                    NoteStatistics(text: draft.content).lineLimit(1).minimumScaleFactor(0.85).padding(.trailing, 12)
                }
                Spacer()
                ForEach([("textformat.size", "## ", "Heading"), ("list.bullet", "- ", "Bullet"),
                         ("checklist", "- [ ] ", "Checklist"), ("link", "[[", "Note link")], id: \.0) { icon, prefix, label in
                    Button { titleFocus = false; draft.format(prefix) } label: { Image(systemName: icon).frame(width: 44, height: 44) }
                        .accessibilityLabel(label)
                }
                Button {
                    if choosing { draft.bodyFocused = true } else { titleFocus = false; draft.bodyFocused = false; choosing = true }
                } label: {
                    Image(systemName: "calendar").frame(width: 44, height: 44)
                        .foregroundStyle(choosing || draft.due != nil ? theme.accent : theme.link)
                }
                .accessibilityLabel("Due date").accessibilityValue(draft.due.map { Due.label($0) } ?? "None")
                if titleFocus || draft.bodyFocused {
                    Button { titleFocus = false; draft.bodyFocused = false } label: {
                        Image(systemName: "keyboard.chevron.compact.down").frame(width: 44, height: 44)
                    }.accessibilityLabel("Hide keyboard")
                }
            }
        }
        .frame(maxWidth: 700).padding(.horizontal, wide ? 24 : 20)
        .frame(maxWidth: .infinity).background(theme.panel)
        .disabled(saving)
        .confirmationDialog("Discard changes?", isPresented: $discard) {
            Button("Discard changes", role: .destructive) { book.panel = nil }
        }
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button("Cancel", systemImage: "xmark") {
                    if draft.dirty { discard = true } else { book.panel = nil }
                }.disabled(saving)
                Button(saving ? "Saving" : "Save", systemImage: "checkmark") { save(copy: false) }
                    .disabled(saving || !draft.dirty || (draft.title.trimmed.isEmpty && draft.content.trimmed.isEmpty))
            }
        }
        .onAppear {
            if !draft.started { draft.titleFocused = draft.original == nil; draft.started = true }
            titleFocus = draft.titleFocused
        }
        .onChange(of: titleFocus) { _, active in
            draft.titleFocused = active
            if active { draft.bodyFocused = false; choosing = false }
        }
        // Going back to the words puts the calendar away.
        .onChange(of: draft.bodyFocused) { _, active in if active { choosing = false } }
        // `@due` written out asks for the calendar: its day need not be typed.
        .onChange(of: draft.content) { old, new in
            guard new.utf16.count == old.utf16.count + 1, draft.bodyFocused, draft.askedForDue else { return }
            draft.bodyFocused = false
            choosing = true
        }
    }

    /// The notes or the tags that fit what is being written: the notes last
    /// changed first, the tags most used first.
    private func fitting(_ completing: Draft.Completing) -> [String] {
        switch completing {
        case .link(let written):
            let notes = book.entries.filter { $0.path != draft.original?.path && !$0.path.hasPrefix("templates/") }
                .sorted { $0.modified > $1.modified }.map(\.title)
            return Draft.fitting(written, among: notes)
        case .tag(let written):
            var counts: [String: Int] = [:]
            for tag in book.entries.flatMap(\.tags) { counts[tag, default: 0] += 1 }
            return Draft.fitting(written, among: counts.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.map(\.key))
        }
    }

    private func save(copy: Bool) {
        let base = copy ? nil : draft.original
        let note = draft.note(copy: copy)
        saving = true
        Task {
            defer { saving = false }
            do { try await book.save(note, original: base); book.panel = nil }
            catch { failure = error.localizedDescription }
        }
    }
}

// Keep Markdown source intact for desktop round trips. Style the text storage
// directly so syntax highlighting never replaces the buffer or the undo stack.
/// A calendar that gives a task its day, set into the page where the task
/// is. Choosing a day is the whole of it: the calendar closes on the choice.
struct DuePicker: View {
    let day: String?
    /// A task that must have a day cannot be left without one.
    var clearable = true
    /// The first day that can be chosen, when the past cannot be.
    var from: Date?
    /// What the day is, read out with the calendar.
    var label = "Due date"
    /// Today and Tomorrow under the month, unless the page offers them itself.
    var quick = true
    let pick: (String?) -> Void
    let close: () -> Void
    @Environment(\.cortex) private var theme

    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            DatePicker(label, selection: Binding(get: { day.flatMap(Day.date) ?? .now }, set: { pick(Day.text($0)) }),
                       in: (from ?? .distantPast)..., displayedComponents: .date)
                .datePickerStyle(.graphical).tint(theme.accent).frame(maxWidth: 400)
            HStack(spacing: 18) {
                if day != nil, clearable { Button("No date") { pick(nil) } }
                Spacer(minLength: 0)
                if quick {
                    Button("Today") { pick(Journal.day()) }
                    Button("Tomorrow") { pick(Day.add(Journal.day(), 1)) }
                }
                Button { close() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                    .accessibilityLabel("Close the calendar")
            }
            .font(.subheadline).foregroundStyle(theme.link).frame(minHeight: 44)
        }
        .frame(maxWidth: .infinity)
    }
}

struct SourceEditor: UIViewRepresentable {
    let draft: Draft
    let theme: Theme
    @Environment(\.dynamicTypeSize) var size
    @Environment(\.isEnabled) var enabled

    func makeCoordinator() -> Coordinator { Coordinator(draft, theme: theme) }

    func makeUIView(context: Context) -> UITextView {
        let storage = NSTextStorage()
        let layout = TaskLayout()
        let container = NSTextContainer(size: .zero)
        container.widthTracksTextView = true
        storage.addLayoutManager(layout)
        layout.addTextContainer(container)
        let view = UITextView(frame: .zero, textContainer: container)
        view.backgroundColor = .clear
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = UIEdgeInsets(top: 12, left: 0, bottom: 12, right: 0)
        view.keyboardDismissMode = .interactive
        view.accessibilityLabel = "Markdown body"
        view.adjustsFontForContentSizeCategory = true
        view.text = draft.content
        view.selectedRange = draft.selection
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        view.isEditable = enabled
        guard view.markedTextRange == nil else { return }
        let replaced = view.text != draft.content
        if replaced {
            coordinator.updating = true
            view.text = draft.content
            view.selectedRange = draft.selection
            coordinator.updating = false
        }
        if replaced || coordinator.size != size {
            coordinator.size = size
            coordinator.style(view)
            let range = draft.selection
            DispatchQueue.main.async { if view.selectedRange == range { view.scrollRangeToVisible(range) } }
        }
        // The sidebar and metadata also depend on focus. Let SwiftUI finish
        // applying their layout before UIKit asks for the responder tree.
        let focus = draft.bodyFocused
        if focus != view.isFirstResponder {
            DispatchQueue.main.async { [weak view] in
                guard let view, view.window != nil, draft.bodyFocused == focus else { return }
                if focus { view.becomeFirstResponder() } else { view.resignFirstResponder() }
            }
        }
    }

    final class Coordinator: NSObject, UITextViewDelegate {
        let draft: Draft
        let theme: Theme
        var size: DynamicTypeSize?
        var updating = false
        var activeLine: NSRange?
        init(_ draft: Draft, theme: Theme) { self.draft = draft; self.theme = theme }

        func textViewDidBeginEditing(_ view: UITextView) {
            draft.bodyFocused = true
            updateSelection(view)
        }
        func textViewDidEndEditing(_ view: UITextView) {
            draft.bodyFocused = false
            style(view)
        }
        func textViewDidChangeSelection(_ view: UITextView) {
            if !updating && view.markedTextRange == nil {
                draft.selection = view.selectedRange
                updateSelection(view)
            }
        }

        private func updateSelection(_ view: UITextView) {
            guard view.isFirstResponder, !updating, view.markedTextRange == nil else { return }
            let range = (view.text as NSString).paragraphRange(for: view.selectedRange)
            if range != activeLine { style(view, changedOnly: true) }
        }
        func textViewDidChange(_ view: UITextView) {
            guard view.markedTextRange == nil else { return }
            draft.content = view.text
            draft.selection = view.selectedRange
            style(view, changedOnly: true)
        }

        private static let syntax = try! NSRegularExpression(
            pattern: #"(?m)^(#{1,6} |[-*] (?:\[[xX ]\] )?|> )|\[\[([^\]\n]+)\]\]|\*\*|`"#
        )

        func style(_ view: UITextView, changedOnly: Bool = false) {
            updating = true
            defer { updating = false }
            let storage = view.textStorage
            let source = storage.string as NSString
            let previous = activeLine
            let current = source.paragraphRange(for: view.selectedRange)
            activeLine = view.isFirstResponder ? current : nil
            var range = changedOnly ? current : NSRange(location: 0, length: source.length)
            if changedOnly, let previous, previous != current, previous.location < source.length {
                range = NSUnionRange(current, source.paragraphRange(for: NSRange(location: previous.location, length: 0)))
            }
            let font: UIFont
            switch theme.face {
            case "system": font = .systemFont(ofSize: 17)
            case "mono": font = .monospacedSystemFont(ofSize: 17, weight: .regular)
            case "serif": font = UIFont(name: "Georgia", size: 17) ?? .systemFont(ofSize: 17)
            default: font = UIFont(name: "Ysabeau-Bold_Regular", size: 18) ?? .systemFont(ofSize: 17)
            }
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 3
            let attrs: [NSAttributedString.Key: Any] = [
                .font: UIFontMetrics.default.scaledFont(for: font),
                .foregroundColor: UIColor(theme.prose), .paragraphStyle: paragraph
            ]
            storage.beginEditing()
            storage.setAttributes(attrs, range: range)
            for match in Self.syntax.matches(in: storage.string, range: range) {
                let marker = source.substring(with: match.range)
                let line = source.lineRange(for: match.range)
                let active = activeLine.map { NSIntersectionRange($0, line).length > 0 } ?? false
                func syntax(_ token: NSRange) {
                    storage.addAttributes([.font: UIFont.systemFont(ofSize: active ? 13 : 1),
                                           .foregroundColor: active ? UIColor(theme.muted) : UIColor.clear], range: token)
                }
                if marker.hasPrefix("[[") {
                    let label = match.range(at: 2)
                    storage.addAttributes([.foregroundColor: UIColor(theme.link),
                                           .underlineStyle: NSUnderlineStyle.single.rawValue], range: label)
                    syntax(NSRange(location: match.range.location, length: 2))
                    syntax(NSRange(location: NSMaxRange(label), length: 2))
                } else if marker.hasPrefix("#") {
                    let heading = UIFont(name: "Ysabeau-Bold", size: 23) ?? .boldSystemFont(ofSize: 21)
                    storage.addAttributes([.font: UIFontMetrics.default.scaledFont(for: heading),
                                           .foregroundColor: UIColor(theme.ink)], range: line)
                    syntax(match.range)
                } else if marker.hasPrefix("- [") && !active {
                    let done = marker.lowercased().contains("[x]")
                    let color = UIColor(done ? theme.accent : theme.muted)
                    let icon = UIImage(systemName: done ? "checkmark.square.fill" : "square")?.withTintColor(color)
                    if done {
                        storage.addAttributes([.strikethroughStyle: NSUnderlineStyle.single.rawValue,
                                               .foregroundColor: UIColor(theme.muted)], range: line)
                    }
                    // Make space for a square without replacing any Markdown characters.
                    storage.addAttributes([.foregroundColor: UIColor.clear, .font: UIFont.monospacedSystemFont(ofSize: 7, weight: .regular),
                                           .strikethroughStyle: 0], range: match.range)
                    if let icon { storage.addAttribute(TaskLayout.icon, value: icon, range: match.range) }
                } else {
                    storage.addAttributes([.foregroundColor: UIColor(theme.muted),
                                           .font: UIFont.systemFont(ofSize: 13)], range: match.range)
                }
            }
            storage.endEditing()
            view.typingAttributes = attrs
        }
    }
}

// Inactive task lines draw a native checkbox over the original Markdown.
// The underlying string remains editable and copies back to desktop verbatim.
private final class TaskLayout: NSLayoutManager {
    static let icon = NSAttributedString.Key("cortexTaskIcon")

    override func drawBackground(forGlyphRange glyphs: NSRange, at origin: CGPoint) {
        super.drawBackground(forGlyphRange: glyphs, at: origin)
        guard let container = textContainers.first, let storage = textStorage else { return }
        let characters = characterRange(forGlyphRange: glyphs, actualGlyphRange: nil)
        storage.enumerateAttribute(Self.icon, in: characters) { value, range, _ in
            guard let image = value as? UIImage else { return }
            let glyphs = self.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            let rect = self.boundingRect(forGlyphRange: glyphs, in: container)
            image.draw(in: CGRect(x: origin.x + rect.minX, y: origin.y + rect.midY - 9, width: 16, height: 16))
        }
    }
}
