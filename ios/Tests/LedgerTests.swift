import XCTest
@testable import Cortex

/// The record of what the assistant did, as the phone reads and shows it.
final class LedgerTests: XCTestCase {
    private func decode(_ json: String) throws -> Past { try JSONDecoder().decode(Past.self, from: Data(json.utf8)) }

    func testAnEntryIsReadAsTheComputerSendsIt() throws {
        let entry = try decode(#"""
        {"id":"r1","at":"2026-12-28T17:03:11Z","ended":"2026-12-28T17:04:02Z","text":"Find flights","images":[],"model":"opus",
         "outcome":"done","say":"Five options.","question":null,"note":"notes/flights.md",
         "notes":[{"path":"notes/flights.md","title":"Flights","change":"created"},{"path":"notes/journal/2026-12-28.md","title":"2026-12-28","change":"changed"}],
         "files":[".cortex/schemas/trips.yaml"],"commit":"3fe5d6","undo":true}
        """#)
        XCTAssertEqual(entry.asked, "Find flights")
        XCTAssertEqual(entry.notes.map(\.label), ["Created", "Changed"])
        XCTAssertEqual(entry.changed, "2 notes and 1 other file")
        XCTAssertNil(entry.ending)
        XCTAssertTrue(entry.canTakeBack)
        XCTAssertNotNil(entry.date)
    }

    func testAnEntrySaysWhichConversationItBelongsTo() throws {
        // Its own id when it began one, and the first request's when it went on with it.
        let first = try decode(#"{"id":"r1","at":"2026-12-28T17:03:11Z","thread":"r1"}"#)
        let second = try decode(#"{"id":"r2","at":"2026-12-28T18:00:00Z","thread":"r1"}"#)
        XCTAssertTrue(first.canGoOn && second.canGoOn)
        XCTAssertNil(first.after)
        XCTAssertEqual(second.after, "r1")
        // A computer that cannot go on with a request names no conversation, and none is offered.
        let old = try decode(#"{"id":"r3","at":"2026-12-28T19:00:00Z"}"#)
        XCTAssertFalse(old.canGoOn)
        XCTAssertNil(old.after)
    }

    func testRequestsThatWentOnFromOneAnotherAreOneConversation() throws {
        // Newest first, as the computer sends them: two conversations, one of them gone on with twice.
        let entries = try [
            #"{"id":"r5","at":"2026-12-29T09:00:00Z","text":"And in March?","thread":"r1","turns":3,"began":"Find flights to Houston","say":"In March, 350."}"#,
            #"{"id":"r4","at":"2026-12-28T19:00:00Z","text":"What is on today?","thread":"r4","turns":1,"began":"What is on today?"}"#,
            #"{"id":"r2","at":"2026-12-28T18:00:00Z","text":"And from Madrid?","thread":"r1","turns":3,"began":"Find flights to Houston"}"#,
        ].map(decode)
        let talks = Talk.gather(entries)
        XCTAssertEqual(talks.map(\.id), ["r1", "r4"])
        // Named for what began it, even when that request has not been read; shown as where it has got to.
        XCTAssertEqual(talks[0].subject, "Find flights to Houston")
        XCTAssertEqual(talks[0].turns.map(\.id), ["r2", "r5"])
        XCTAssertEqual(talks[0].count, 3)
        XCTAssertEqual([talks[0].length, talks[0].since], ["3 requests", "And in March?"])
        XCTAssertEqual(talks[0].latest.say, "In March, 350.")
        XCTAssertEqual(talks[1].count, 1)
        XCTAssertEqual([talks[1].length, talks[1].since], [nil, nil])
        // Listed under the day it was last spoken in.
        let now = ISO8601DateFormatter().date(from: "2026-12-29T12:00:00Z")!
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC")!
        XCTAssertEqual(Talk.days(entries, now: now, calendar: utc).map { [$0.title] + $0.talks.map(\.id) }, [["Today", "r1"], ["Yesterday", "r4"]])
        // A computer that says neither is counted by what has been read, and named for the oldest of it.
        let old = try [#"{"id":"r9","at":"2026-12-29T09:00:00Z","text":"Later","thread":"r8"}"#, #"{"id":"r8","at":"2026-12-28T09:00:00Z","text":"First","thread":"r8"}"#,
                       #"{"id":"r7","at":"2026-12-27T09:00:00Z","text":"Before conversations were kept"}"#].map(decode)
        let plain = Talk.gather(old)
        XCTAssertEqual(plain.map(\.id), ["r8", "r7"])
        XCTAssertEqual(plain[0].subject, "First")
        XCTAssertEqual(plain[0].count, 2)
        XCTAssertTrue(plain[0].canGoOn)
        XCTAssertFalse(plain[1].canGoOn)
    }

    func testAConversationReadTwiceHoldsEachRequestOnceOldestFirst() throws {
        let list = try [#"{"id":"r2","at":"2026-12-28T18:00:00Z","text":"And from Madrid?","thread":"r1","outcome":"done"}"#].map(decode)
        let whole = try [#"{"id":"r1","at":"2026-12-28T17:00:00Z","text":"Find flights","thread":"r1"}"#,
                         #"{"id":"r2","at":"2026-12-28T18:00:00Z","text":"And from Madrid?","thread":"r1","outcome":"undone"}"#].map(decode)
        // What was read of the conversation itself is newer than what the list held.
        let merged = Talk.merge(whole, list)
        XCTAssertEqual(merged.map(\.id), ["r1", "r2"])
        XCTAssertEqual(merged[1].outcome, "undone")
    }

    func testAnEntryWithOnlyWhatNamesItIsStillRead() throws {
        let entry = try decode(#"{"id":"r2","at":"2026-12-28T15:01:45Z","later":"a key this phone does not know"}"#)
        XCTAssertEqual(entry.outcome, "done")
        XCTAssertFalse(entry.canTakeBack)
        XCTAssertNil(entry.changed)
        XCTAssertEqual(entry.asked, "A request with no words")
    }

    func testARequestThatWasOnlyPicturesSaysSo() {
        XCTAssertEqual(Past(id: "a", at: "", images: ["assets/a.jpg"]).asked, "A picture")
        XCTAssertEqual(Past(id: "a", at: "", images: ["assets/a.jpg", "assets/b.jpg"]).asked, "2 pictures")
        XCTAssertEqual(Past(id: "a", at: "", text: "  Log it  ", images: ["assets/a.jpg"]).asked, "Log it")
    }

    func testHowItEndedIsSaidUnlessItSimplyFinished() {
        XCTAssertNil(Past(id: "a", at: "").ending)
        XCTAssertEqual(Past(id: "a", at: "", outcome: "stopped").ending, "Stopped")
        XCTAssertEqual(Past(id: "a", at: "", outcome: "failed").ending, "Could not finish")
        XCTAssertEqual(Past(id: "a", at: "", outcome: "undone").ending, "Taken back")
        XCTAssertEqual(Past(id: "a", at: "", outcome: "paused").ending, "Paused")
    }

    func testWhatWasTakenBackCannotBeTakenBackAgain() {
        XCTAssertTrue(Past(id: "a", at: "", undo: true).canTakeBack)
        XCTAssertFalse(Past(id: "a", at: "", outcome: "undone", undo: true).canTakeBack)
        XCTAssertFalse(Past(id: "a", at: "", undo: false).canTakeBack)
    }

    func testWhatItChangedIsCounted() {
        let note = Past.Touched(path: "notes/a.md", title: "A", change: "changed")
        XCTAssertEqual(Past(id: "a", at: "", notes: [note]).changed, "1 note")
        XCTAssertEqual(Past(id: "a", at: "", files: ["assets/a.jpg", "assets/b.jpg"]).changed, "2 files")
        XCTAssertEqual(Past(id: "a", at: "", notes: [note], files: ["assets/a.jpg"]).changed, "1 note and 1 other file")
    }

    func testADeletedNoteHasNothingToOpen() {
        XCTAssertFalse(Past.Touched(path: "notes/a.md", title: "A", change: "deleted").opens)
        XCTAssertTrue(Past.Touched(path: "notes/a.md", title: "A", change: "created").opens)
    }

    func testTheListIsInDaysNewestFirst() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let now = ISO8601DateFormatter().date(from: "2026-12-28T18:00:00Z")!
        let entries = ["2026-12-28T17:03:11Z", "2026-12-28T09:00:00Z", "2026-12-27T23:59:59Z", "2026-12-20T10:00:00Z", "2025-11-02T10:00:00Z", "not a time"]
            .enumerated().map { Past(id: "r\($0.offset)", at: $0.element) }
        let days = Past.days(entries, now: now, calendar: calendar, locale: Locale(identifier: "en_GB"))
        XCTAssertEqual(days.map(\.title).prefix(3), ["Today", "Yesterday", "Sunday 20 December"])
        // Another year's day says its year; how the system punctuates it is its own business.
        XCTAssertTrue(days[3].title.contains("November") && days[3].title.hasSuffix("2025"))
        XCTAssertEqual(days[4].title, "Earlier")
        XCTAssertEqual(days.map(\.entries.count), [2, 1, 1, 1, 1])
    }

    // MARK: Reading and taking back, against a computer that is a script

    private actor Desk {
        var pages: [String: String] = [:]
        var refusal: String?
        private(set) var asked: [[String: Any]] = []
        private(set) var undone: [String] = []
        func set(_ before: String, _ json: String) { pages[before] = json }
        func refuse(_ message: String?) { refusal = message }

        func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
            let name = request.url!.lastPathComponent
            let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data("{}".utf8)) as? [String: Any] ?? [:]
            var status = 200
            var data = Data("null".utf8)
            switch name {
            case "assistant_history":
                asked.append(body)
                if let page = pages[body["before"] as? String ?? ""] { data = Data(page.utf8) }
                else { status = 404; data = try JSONEncoder().encode("No such command.") }
            case "assistant_undo":
                if let refusal { status = 400; data = try JSONEncoder().encode(refusal) }
                else { undone.append(body["id"] as? String ?? "") }
            default: break
            }
            return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }

    private func server(_ desk: Desk) -> Server {
        var server = Server(connection: try! Connection(address: "https://mac.example.ts.net", code: "code"), vaultID: "vault")
        server.transport = { try await desk.answer($0) }
        return server
    }

    private func page(_ ids: [String], next: String?) -> String {
        let entries = ids.map { #"{"id":"\#($0)","at":"2026-12-28T10:00:00Z","text":"Ask \#($0)","commit":"c","undo":true}"# }.joined(separator: ",")
        return #"{"entries":[\#(entries)],"next":\#(next.map { "\"\($0)\"" } ?? "null")}"#
    }

    @MainActor func testThePagesAreReadOneAfterAnother() async {
        let desk = Desk()
        await desk.set("", page(["r3", "r2"], next: "r2"))
        await desk.set("r2", page(["r2", "r1"], next: nil))
        let ledger = Ledger()
        let server = server(desk)
        await ledger.load(from: server)
        XCTAssertEqual(ledger.entries.map(\.id), ["r3", "r2"])
        XCTAssertTrue(ledger.more)
        await ledger.load(from: server, older: true)
        // One the first page already held is not listed twice.
        XCTAssertEqual(ledger.entries.map(\.id), ["r3", "r2", "r1"])
        XCTAssertFalse(ledger.more)
        await ledger.load(from: server, older: true)
        let asked = await desk.asked
        XCTAssertEqual(asked.count, 2)
        XCTAssertEqual(asked[1]["before"] as? String, "r2")
    }

    @MainActor func testTakingBackMarksTheRequest() async {
        let desk = Desk()
        await desk.set("", page(["r1"], next: nil))
        let ledger = Ledger()
        let server = server(desk)
        await ledger.load(from: server)
        let done = await ledger.takeBack(ledger.entries[0], on: server)
        XCTAssertTrue(done)
        XCTAssertEqual(ledger.entries[0].outcome, "undone")
        XCTAssertFalse(ledger.entries[0].canTakeBack)
        let undone = await desk.undone
        XCTAssertEqual(undone, ["r1"])
    }

    @MainActor func testARefusalIsSaidBesideTheRequestAndNothingChanges() async {
        let desk = Desk()
        await desk.set("", page(["r1"], next: nil))
        await desk.refuse("“Flights” has changed since this request, so it can no longer be taken back as one step. Nothing was changed.")
        let ledger = Ledger()
        let server = server(desk)
        await ledger.load(from: server)
        let done = await ledger.takeBack(ledger.entries[0], on: server)
        XCTAssertFalse(done)
        XCTAssertEqual(ledger.refusals["r1"]?.hasPrefix("“Flights” has changed"), true)
        XCTAssertTrue(ledger.entries[0].canTakeBack)
        // Asked again once it can be, the refusal goes.
        await desk.refuse(nil)
        _ = await ledger.takeBack(ledger.entries[0], on: server)
        XCTAssertNil(ledger.refusals["r1"])
    }

    @MainActor func testAnOlderComputerIsNamedAsTheReason() async {
        let ledger = Ledger()
        await ledger.load(from: server(Desk()))
        XCTAssertTrue(ledger.read)
        XCTAssertEqual(ledger.problem?.contains("older than this one"), true)
        XCTAssertTrue(ledger.entries.isEmpty)
    }

    @MainActor func testWithNoComputerThereIsNothingAndNoProblem() async {
        let ledger = Ledger()
        await ledger.load(from: nil)
        XCTAssertTrue(ledger.read)
        XCTAssertNil(ledger.problem)
    }

    func testWordsThatWaitedOnThePhoneAreShownAsTheyWereSaid() throws {
        // Sent late, Claude was told when they were said. That note is not the person's words.
        let late = Outbox.belated(at: "14:02", on: "2026-12-27")
        let json = """
        [{"id":"r1","at":"2026-12-27T14:10:00Z","text":"\(late)Find flights to Houston","outcome":"done","say":"Done.","thread":"r1","turns":2,"began":"\(late)Find flights to Houston"},
         {"id":"r2","at":"2026-12-27T15:00:00Z","text":"\(late)Yes, the second one","outcome":"done","say":"Booked.","thread":"r1","turns":2,"began":"\(late)Find flights to Houston"}]
        """
        let entries = try JSONDecoder().decode([Past].self, from: Data(json.utf8))
        XCTAssertEqual(entries.map(\.asked), ["Find flights to Houston", "Yes, the second one"])
        XCTAssertEqual(Talk.gather(entries.reversed()).first?.subject, "Find flights to Houston")
    }
}
