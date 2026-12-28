import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WidgetKit

// Cortex in another app's share sheet. Text, links, pictures and files become
// one capture, with a line typed here if wanted. Nothing is sent from here:
// the capture is written into the folder shared with the app (`Parcel`, in
// Cortex/Shared.swift), and the app sends it the next time it is open.
//
// The system gives this little memory, so a picture or a file is never read
// into it: it is copied on disk, straight to where the app will find it. That
// happens while the sheet is up, and is undone by Cancel.
//
// Nothing that is shared is ever logged.

final class ShareViewController: UIViewController {
    private let sharing = Sharing()

    override func viewDidLoad() {
        super.viewDidLoad()
        sharing.saved = { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        sharing.cancelled = { [weak self] in self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled)) }
        let host = UIHostingController(rootView: ShareSheet(sharing: sharing))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        Task { await sharing.gather(items) }
    }

    /// Swiped away: what was copied for it is not left behind.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        sharing.giveUp()
    }
}

/// What is being shared, as it is gathered into one capture.
@MainActor @Observable
final class Sharing {
    struct Row: Identifiable {
        let id = UUID()
        let symbol: String
        let text: String
    }

    /// What is being shared, one line for each thing.
    private(set) var rows: [Row] = []
    /// The things shared are still being read.
    private(set) var reading = true
    /// What could not be taken, said under the list.
    private(set) var trouble: [String] = []
    /// A line typed to go with it.
    var line = ""
    /// The vault it is for, as the app left word. Nil when no computer is connected.
    let destination = Destination.read()

    @ObservationIgnored var saved: () -> Void = {}
    @ObservationIgnored var cancelled: () -> Void = {}
    @ObservationIgnored private var parcel: Parcel?
    @ObservationIgnored private var words: [String] = []
    @ObservationIgnored private var files: [Parcel.File] = []
    @ObservationIgnored private var pictures = 0
    @ObservationIgnored private var sealed = false

    var ready: Bool {
        !reading && destination != nil && parcel != nil && !sealed
            && (!words.isEmpty || !files.isEmpty || !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }

    func gather(_ items: [NSExtensionItem]) async {
        defer { reading = false }
        guard destination != nil else { return }
        guard let directory = Shared.outbox, let parcel = try? Parcel(directory: directory) else {
            trouble.append("This couldn’t be kept on this phone.")
            return
        }
        self.parcel = parcel
        var over = false
        for item in items {
            for provider in item.attachments ?? [] {
                let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
                let filed = types.contains { $0.conforms(to: .fileURL) }
                if let picture = types.first(where: { $0.conforms(to: .image) }) {
                    guard files.count < Parcel.most else { over = true; continue }
                    await attach(provider, as: picture, photograph: Parcel.photograph(picture), to: parcel)
                } else if !filed, types.contains(where: { $0.conforms(to: .url) }) {
                    guard let url = await object(URL.self, from: provider) else { continue }
                    if url.isFileURL {
                        guard files.count < Parcel.most else { over = true; continue }
                        copy(url, named: provider.suggestedName, to: parcel)
                    } else { say(url.absoluteString, symbol: "link") }
                } else if !filed, provider.canLoadObject(ofClass: String.self) {
                    if let text = await object(String.self, from: provider) { say(text, symbol: "text.alignleft") }
                } else if let kind = types.first(where: { !$0.conforms(to: .fileURL) && $0.conforms(to: .data) }) {
                    guard files.count < Parcel.most else { over = true; continue }
                    await attach(provider, as: kind, photograph: false, to: parcel)
                } else if filed, let url = await object(URL.self, from: provider) {
                    guard files.count < Parcel.most else { over = true; continue }
                    copy(url, named: provider.suggestedName, to: parcel)
                }
            }
        }
        if pictures > 0 {
            rows.insert(Row(symbol: "photo", text: pictures == 1 ? "A photo" : "\(pictures) photos"), at: 0)
        }
        if over { trouble.append("A capture takes six attachments. The rest are left out.") }
        if rows.isEmpty, trouble.isEmpty { trouble.append("There is nothing here Cortex can keep.") }
    }

    /// Words and links: each is said once, however many ways the other app gave it.
    private func say(_ given: String, symbol: String) {
        let text = Parcel.line([given])
        guard !text.isEmpty, !words.contains(where: { $0.contains(text) }) else { return }
        words.append(text)
        rows.append(Row(symbol: symbol, text: text))
    }

    /// Has the other app write the thing out as a file, and copies that in
    /// while it is still there. A photograph is made a JPEG on the way.
    private func attach(_ provider: NSItemProvider, as kind: UTType, photograph: Bool, to parcel: Parcel) async {
        let index = files.count
        let suggested = provider.suggestedName
        let result: Result<Parcel.File, Error> = await withCheckedContinuation { done in
            _ = provider.loadFileRepresentation(forTypeIdentifier: kind.identifier) { url, error in
                guard let url else { return done.resume(returning: .failure(error ?? Parcel.Unreadable())) }
                let name = Self.name(suggested, for: url, picture: kind.conforms(to: .image))
                done.resume(returning: Result {
                    try photograph ? parcel.attach(picture: url, as: index, named: name) : parcel.attach(url, as: index, named: name)
                })
            }
        }
        took(result, picture: kind.conforms(to: .image), named: suggested)
    }

    /// A file the other app only pointed to.
    private func copy(_ url: URL, named suggested: String?, to parcel: Parcel) {
        let allowed = url.startAccessingSecurityScopedResource()
        defer { if allowed { url.stopAccessingSecurityScopedResource() } }
        let index = files.count
        let name = Self.name(suggested, for: url, picture: false)
        took(Result { try parcel.attach(url, as: index, named: name) }, picture: false, named: name)
    }

    private func took(_ result: Result<Parcel.File, Error>, picture: Bool, named name: String?) {
        switch result {
        case .success(let file):
            files.append(file)
            if picture { pictures += 1 } else { rows.append(Row(symbol: "paperclip", text: file.name)) }
        case .failure(let error):
            let what = picture ? "A photo" : name.map { "“\($0)”" } ?? "A file"
            trouble.append(error is Parcel.TooLarge ? "\(what) is over 25 MB, which is more than a capture takes."
                           : "\(what) couldn’t be read.")
        }
    }

    /// The name a note will show: the one the other app suggests, with the
    /// kind of the file it wrote out.
    private nonisolated static func name(_ suggested: String?, for url: URL, picture: Bool) -> String {
        let kind = url.pathExtension
        guard let suggested, !suggested.isEmpty else { return picture ? "Photo." + (kind.isEmpty ? "jpg" : kind) : url.lastPathComponent }
        return (suggested as NSString).pathExtension.lowercased() == kind.lowercased() || kind.isEmpty ? suggested : suggested + "." + kind
    }

    private func object<T: _ObjectiveCBridgeable>(_ type: T.Type, from provider: NSItemProvider) async -> T? where T._ObjectiveCType: NSItemProviderReading {
        await withCheckedContinuation { done in
            _ = provider.loadObject(ofClass: type) { value, _ in done.resume(returning: value) }
        }
    }

    /// Adds the capture. The line typed here comes first, then what was shared.
    func save() {
        guard ready, let parcel else { return }
        do {
            try parcel.seal(text: Parcel.line([line] + words), files: files, for: destination)
            sealed = true
            // A widget shows how many are waiting.
            WidgetCenter.shared.reloadAllTimelines()
            saved()
        } catch {
            trouble = ["That couldn’t be kept on this phone. " + error.localizedDescription]
        }
    }

    func cancel() {
        giveUp()
        cancelled()
    }

    /// Whatever was copied for a capture that was never added is removed.
    func giveUp() {
        guard !sealed else { return }
        parcel?.discard()
        parcel = nil
    }
}

/// The sheet: what is being shared, a line to add, Save and Cancel.
struct ShareSheet: View {
    @Bindable var sharing: Sharing

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let destination = sharing.destination {
                        shared
                        TextField("Add a line, if you like", text: $sharing.line, axis: .vertical)
                            .lineLimit(1...4)
                            .padding(.horizontal, 12).padding(.vertical, 11)
                            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
                        ForEach(sharing.trouble, id: \.self) { line in
                            Text(line).font(.footnote).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                        }
                        Text("Kept on this phone. Cortex sends it to \(destination.vault.isEmpty ? "your computer" : destination.vault) the next time it is open.")
                            .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    } else {
                        Text("Cortex is not connected to a computer yet. Open Cortex and connect one, then share this again.")
                            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Capture to Cortex")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { sharing.cancel() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { sharing.save() }.disabled(!sharing.ready) }
            }
        }
    }

    /// What is being shared, one line for each thing.
    @ViewBuilder private var shared: some View {
        if sharing.reading {
            HStack(spacing: 10) {
                ProgressView()
                Text("Reading what you shared").foregroundStyle(.secondary)
            }
        } else if !sharing.rows.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(sharing.rows) { row in
                    Label {
                        Text(row.text).lineLimit(3)
                    } icon: {
                        Image(systemName: row.symbol).foregroundStyle(.secondary)
                    }
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}
