import XCTest
@testable import Cortex

/// Saving an edit only onto the note it was made from. The computer here is a
/// script: it answers what a test tells it to and keeps what it was sent.
final class SavingTests: XCTestCase {
    private actor Desk {
        /// The note `read_note` answers with, and the version beside it. An
        /// older computer sends no version.
        var held: Note
        var version: String?
        /// What `write_note` is answered with: a status, and a message when refused.
        var refusal: String?
        private(set) var written: [[String: Any]] = []
        private(set) var asked: [String] = []

        init(_ note: Note, version: String?) { held = note; self.version = version }
        func refuse(_ message: String) { refusal = message }
        func hold(_ note: Note) { held = note }

        func answer(_ request: URLRequest) throws -> (Data, URLResponse) {
            let name = request.url!.lastPathComponent
            asked.append(name)
            let body = try JSONSerialization.jsonObject(with: request.httpBody ?? Data("{}".utf8)) as? [String: Any] ?? [:]
            var status = 200
            var data = Data("null".utf8)
            switch name {
            case "read_note":
                var note = try JSONSerialization.jsonObject(with: JSONEncoder().encode(held)) as! [String: Any]
                if let version { note["version"] = version }
                data = try JSONSerialization.data(withJSONObject: note)
            case "write_note":
                written.append(body)
                if let refusal {
                    status = 409
                    data = try JSONEncoder().encode(refusal)
                } else if body["baseVersion"] != nil {
                    data = Data(#"{"version":"next"}"#.utf8)
                }
            default:
                status = 404
            }
            return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
    }

    private func server(_ desk: Desk) throws -> Server {
        var server = Server(connection: try Connection(address: "https://mac.example.ts.net", code: "code"), vaultID: "vault")
        server.transport = { try await desk.answer($0) }
        return server
    }

    private let original = Note(path: "notes/plan.md", frontmatter: ["title": .text("Plan")], body: "As it was read")
    private var edited: Note { var note = original; note.body = "Edited on the phone"; return note }

    func testSaveNamesTheVersionOfTheNoteItWasMadeFrom() async throws {
        let desk = Desk(original, version: "v1")
        try await server(desk).save(edited, original: original)
        let asked = await desk.asked
        XCTAssertEqual(asked, ["read_note", "write_note"])
        let written = await desk.written
        XCTAssertEqual(written.count, 1)
        XCTAssertEqual(written[0]["baseVersion"] as? String, "v1")
        XCTAssertEqual(written[0]["path"] as? String, "notes/plan.md")
        XCTAssertEqual((written[0]["note"] as? [String: Any])?["body"] as? String, "Edited on the phone")
        // The version is the computer's, beside the note. It is not part of what is written back.
        XCTAssertNil((written[0]["note"] as? [String: Any])?["version"])
    }

    /// The window the phone could not close by itself: the desktop saves after
    /// the phone has read the note again and before the phone's write arrives.
    func testAnEditThatLandsBetweenTheReadAndTheWriteIsNotWrittenOver() async throws {
        let desk = Desk(original, version: "v1")
        await desk.refuse("This note has changed since it was opened, so nothing was saved. Open it again and make the change there.")
        do {
            try await server(desk).save(edited, original: original)
            XCTFail("A save onto a note that had changed was accepted")
        } catch let problem as Problem {
            XCTAssertEqual(problem.message, "This note changed on the desktop. Copy your draft or save it as a new note, then refresh.")
            XCTAssertEqual(problem.status, 409)
        }
    }

    func testAnEditAlreadyOnTheComputerIsRefusedBeforeAnythingIsSent() async throws {
        var theirs = original
        theirs.body = "Edited on the desktop"
        let desk = Desk(theirs, version: "v2")
        do {
            try await server(desk).save(edited, original: original)
            XCTFail("A save onto a note that had changed was accepted")
        } catch let problem as Problem {
            XCTAssertEqual(problem.message, Server.changed)
        }
        let written = await desk.written
        XCTAssertTrue(written.isEmpty)
    }

    func testASaveWhoseAnswerWasLostIsNotSentAgain() async throws {
        let desk = Desk(edited, version: "v2")
        try await server(desk).save(edited, original: original)
        let written = await desk.written
        XCTAssertTrue(written.isEmpty)
    }

    func testAComputerWithoutVersionsIsWrittenToAsBefore() async throws {
        let desk = Desk(original, version: nil)
        try await server(desk).save(edited, original: original)
        let written = await desk.written
        XCTAssertEqual(written.count, 1)
        XCTAssertNil(written[0]["baseVersion"])
        // A new note has nothing it was made from.
        let fresh = Desk(original, version: "v1")
        try await server(fresh).save(Note.new("New"), original: nil)
        let asked = await fresh.asked
        XCTAssertEqual(asked, ["write_note"])
        let made = await fresh.written
        XCTAssertNil(made[0]["baseVersion"])
    }

    /// Another failure of the write keeps its own words.
    func testOtherRefusalsAreNotCalledAChange() async throws {
        let desk = Desk(original, version: "v1")
        let server = try server(desk)
        var stale = server
        stale.transport = { request in
            let (data, response) = try await desk.answer(request)
            guard request.url!.lastPathComponent == "write_note" else { return (data, response) }
            return (try JSONEncoder().encode("The desktop switched vaults. Refresh before making changes."),
                    HTTPURLResponse(url: request.url!, statusCode: 400, httpVersion: nil, headerFields: nil)!)
        }
        do {
            try await stale.save(edited, original: original)
            XCTFail("A refused save was accepted")
        } catch let problem as Problem {
            XCTAssertTrue(problem.message.contains("switched vaults"))
        }
    }
}
