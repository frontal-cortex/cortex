import SwiftUI
import Foundation

enum Markdown {
    static func inline(_ line: String) -> AttributedString {
        var result = AttributedString()
        var rest = line[...]
        func markdown(_ s: Substring) -> AttributedString {
            (try? AttributedString(markdown: String(s), options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
                ?? AttributedString(String(s))
        }
        while let start = rest.range(of: "[["), let end = rest[start.upperBound...].range(of: "]]") {
            result += markdown(rest[..<start.lowerBound])
            let parts = rest[start.upperBound..<end.lowerBound].split(separator: "|", maxSplits: 1)
            var link = AttributedString(String(parts.last ?? ""))
            var url = URLComponents()
            url.scheme = "cortex"
            url.host = "note"
            url.queryItems = [URLQueryItem(name: "target", value: String(parts.first ?? ""))]
            link.link = url.url
            link.underlineStyle = .single
            result += link
            rest = rest[end.upperBound...]
        }
        return result + markdown(rest)
    }
}

extension Markdown {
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
                while i < lines.count && !lines[i].trimmed.hasPrefix(fence) { i += 1 }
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
