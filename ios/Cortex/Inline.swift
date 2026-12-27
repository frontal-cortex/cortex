import SwiftUI
import Foundation

enum Markdown {
    static func inline(_ line: String) -> AttributedString {
        let parsed = (try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(line)
        guard line.contains("[[") else { return parsed }
        var result = AttributedString()
        for run in parsed.runs {
            let span = parsed[run.range]
            if run.inlinePresentationIntent?.contains(.code) == true || run.link != nil {
                result += AttributedString(span)
                continue
            }
            var rest = String(span.characters)[...]
            while let start = rest.range(of: "[["), let end = rest[start.upperBound...].range(of: "]]") {
                result += AttributedString(String(rest[..<start.lowerBound]), attributes: run.attributes)
                let parts = rest[start.upperBound..<end.lowerBound].split(separator: "|", maxSplits: 1)
                var link = AttributedString(String(parts.last ?? ""), attributes: run.attributes)
                var url = URLComponents()
                url.scheme = "cortex"
                url.host = "note"
                url.queryItems = [URLQueryItem(name: "target", value: String(parts.first ?? ""))]
                link.link = url.url
                link.underlineStyle = .single
                result += link
                rest = rest[end.upperBound...]
            }
            result += AttributedString(String(rest), attributes: run.attributes)
        }
        return result
    }
}

extension Markdown {
    /// The pictures a line shows (`![name](assets/…)`, as the desktop and a
    /// capture write them), and the line without them.
    static func pictures(in line: String) -> (text: String, paths: [String]) {
        guard line.contains("](assets/") else { return (line, []) }
        var paths: [String] = []
        var text = ""
        var rest = line[...]
        while let found = rest.range(of: #"!\[[^\]]*\]\((assets/[^)\s]+)\)"#, options: .regularExpression) {
            let whole = rest[found]
            if let open = whole.range(of: "](") {
                paths.append(String(whole[open.upperBound...].dropLast()))
            }
            text += rest[..<found.lowerBound]
            rest = rest[found.upperBound...]
        }
        return ((text + rest).replacingOccurrences(of: "  ", with: " ").trimmingCharacters(in: .whitespaces), paths)
    }

    enum Block: Equatable {
        case line(Int)
        case code(Int, String, String)
        case callout(Int, String, String)

        var sourceLine: Int {
            switch self {
            case let .line(i), let .code(i, _, _), let .callout(i, _, _): i
            }
        }
    }

    // Keep source indices for task edits. Examples inside a code fence are inert.
    static func blocks(_ lines: [String]) -> [Block] {
        var result: [Block] = []
        var i = 0
        while i < lines.count {
            let line = lines[i].trimmed
            if line.hasPrefix("```") || line.hasPrefix("~~~") {
                let fence = line.prefix(while: { $0 == line.first })
                let start = i + 1
                i = start
                while i < lines.count {
                    let close = lines[i].trimmed
                    if close.hasPrefix(fence) && close.allSatisfy({ $0 == fence.first }) { break }
                    i += 1
                }
                result.append(.code(start - 1, String(line.dropFirst(fence.count)).trimmed, lines[start..<i].joined(separator: "\n")))
            } else if line.hasPrefix("> [!"), let end = line.firstIndex(of: "]") {
                let start = i
                let kind = String(line[..<end].dropFirst(4)).lowercased()
                var body = String(line[line.index(after: end)...]).trimmed
                while i + 1 < lines.count, lines[i + 1].hasPrefix("> "), !lines[i + 1].hasPrefix("> [!") {
                    i += 1
                    body += (body.isEmpty ? "" : "\n") + lines[i].dropFirst(2)
                }
                result.append(.callout(start, kind, body))
            } else {
                result.append(.line(i))
            }
            i += 1
        }
        return result
    }
}
