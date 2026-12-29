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

    /// A table written in Markdown: a heading row, a rule, then the rows.
    struct Table: Equatable {
        enum Side: Equatable { case leading, center, trailing }
        var header: [String]
        var sides: [Side]
        var rows: [[String]]

        /// The cells of one `| a | b |` line. `\|` is a bar inside a cell.
        static func cells(_ line: String) -> [String] {
            var text = line.trimmed.replacingOccurrences(of: "\\|", with: "\u{1}")
            if text.hasPrefix("|") { text.removeFirst() }
            if text.hasSuffix("|") { text.removeLast() }
            return text.split(separator: "|", omittingEmptySubsequences: false)
                .map { String($0).replacingOccurrences(of: "\u{1}", with: "|").trimmed }
        }

        /// The sides a rule line (`|:--|--:|`) sets, or nothing when the line is not one.
        static func rule(_ line: String) -> [Side]? {
            let cells = cells(line)
            guard line.contains("-"), !cells.isEmpty, cells.allSatisfy({ $0.matches(#"^:?-+:?$"#) }) else { return nil }
            return cells.map { $0.hasPrefix(":") && $0.hasSuffix(":") ? .center : $0.hasSuffix(":") ? .trailing : .leading }
        }
    }

    indirect enum Block: Equatable {
        case line(Int)
        case code(Int, String, String)
        case callout(Int, String, String)
        /// One view of a collection: what it draws, and the text that says so.
        case view(Int, String, String)
        /// A collection's own saved views, by its name.
        case views(Int, String)
        /// Buttons written one after another sit in one row.
        case buttons(Int, [ButtonSpec])
        case table(Int, Table)
        /// Blocks side by side, each column with its share of the width.
        case columns(Int, [Double], [[Block]])

        var sourceLine: Int {
            switch self {
            case let .line(i), let .code(i, _, _), let .callout(i, _, _), let .view(i, _, _), let .views(i, _),
                 let .buttons(i, _), let .table(i, _), let .columns(i, _, _): i
            }
        }

        /// The line to go on writing at when the block is tapped twice: its
        /// own, and for code the first line inside the fence.
        var writingLine: Int {
            if case let .code(i, _, source) = self, !source.isEmpty { return i + 1 }
            return sourceLine
        }

        /// Many times the height of a line of text: a view, or columns of them.
        var isTall: Bool {
            switch self {
            case .view, .views, .columns: true
            default: false
            }
        }

        /// A line with nothing on it.
        func isGap(_ lines: [String]) -> Bool {
            if case .line(let i) = self { return lines[i].trimmed.isEmpty }
            return false
        }
    }

    enum OwnViews { case first, last }

    /// Where a collection's own page shows its saved views when its text
    /// does not place them: first on an ordinary page, last under a page
    /// that lays out views of its own, and nowhere when such a dashboard
    /// keeps no views (it would get an empty table at its foot).
    static func ownViews(_ blocks: [Block], path: String, frontmatter: [String: Value]) -> OwnViews? {
        guard Row.page(path) != nil else { return nil }
        func has(_ blocks: [Block], _ wanted: (Block) -> Bool) -> Bool {
            blocks.contains { block in
                if case .columns(_, _, let columns) = block { return wanted(block) || columns.contains { has($0, wanted) } }
                return wanted(block)
            }
        }
        if has(blocks, { if case .views = $0 { true } else { false } }) { return nil }
        let dashboard = has(blocks) { block in
            switch block {
            case .view, .columns: true
            default: false
            }
        }
        if dashboard { return SavedView.parse(frontmatter).isEmpty ? nil : .last }
        return .first
    }

    /// The collections a page's own buttons add rows to. A view of one of
    /// them leaves adding to the button.
    static func adders(_ blocks: [Block]) -> Set<String> {
        blocks.reduce(into: []) { found, block in
            switch block {
            case .buttons(_, let buttons): found.formUnion(buttons.filter { $0.action == "add-row" }.compactMap(\.collection))
            case .columns(_, _, let columns): columns.forEach { found.formUnion(adders($0)) }
            default: break
            }
        }
    }

    /// The widths a `::: columns 1 2` line gives `count` columns: one each where it names none.
    static func ratios(_ text: String, count: Int) -> [Double] {
        let given = text.split(whereSeparator: \.isWhitespace).compactMap { Double($0) }.filter { $0 > 0 }
        return given.count == count ? given : (0..<count).map { $0 < given.count ? given[$0] : 1 }
    }

    // Keep source indices for task edits. Examples inside a code fence are inert.
    static func blocks(_ lines: [String]) -> [Block] {
        let flat = flat(lines)
        // Columns are read at the top level only, as the desktop reads them:
        // `::: columns`, a `:::` between columns, `::: end` (or the end of the note).
        var result: [Block] = []
        var i = 0
        while i < flat.count {
            guard case .line(let at) = flat[i], let open = lines[at].trimmed.wholeMatch(of: #/(?i):::\s*columns((?:\s+\d+(?:\.\d+)?)*)/#) else {
                result.append(flat[i])
                i += 1
                continue
            }
            var columns: [[Block]] = [[]]
            i += 1
            while i < flat.count {
                if case .line(let inner) = flat[i] {
                    let text = lines[inner].trimmed
                    if text.wholeMatch(of: #/(?i):::\s*end/#) != nil { break }
                    if text == ":::" { columns.append([]); i += 1; continue }
                }
                columns[columns.count - 1].append(flat[i])
                i += 1
            }
            i += 1
            let trimmed = columns.map { column -> [Block] in
                var column = column[...]
                while column.first?.isGap(lines) == true { column.removeFirst() }
                while column.last?.isGap(lines) == true { column.removeLast() }
                return Array(column)
            }
            result.append(.columns(at, ratios(String(open.1), count: trimmed.count), trimmed))
        }
        return result
    }

    private static func flat(_ lines: [String]) -> [Block] {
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
                let language = String(line.dropFirst(fence.count)).trimmed
                let source = lines[start..<min(i, lines.count)].joined(separator: "\n")
                switch language {
                case "cortex-view": result.append(.view(start - 1, Spec.type(source), source))
                case "cortex-chart": result.append(.view(start - 1, "chart", source))
                case "cortex-views": result.append(.views(start - 1, Spec.plain(source, "collection") ?? ""))
                case "cortex-button":
                    // Blank lines between two buttons do not part them.
                    var last = result.count - 1
                    while last >= 0, result[last].isGap(lines) { last -= 1 }
                    if last >= 0, case .buttons(let at, let before) = result[last] {
                        result.removeSubrange(last...)
                        result.append(.buttons(at, before + [ButtonSpec.parse(source)]))
                    } else {
                        result.append(.buttons(start - 1, [ButtonSpec.parse(source)]))
                    }
                default: result.append(.code(start - 1, language, source))
                }
            } else if line.hasPrefix("> [!"), let end = line.firstIndex(of: "]") {
                let start = i
                let kind = String(line[..<end].dropFirst(4)).lowercased()
                var body = String(line[line.index(after: end)...]).trimmed
                while i + 1 < lines.count, lines[i + 1].hasPrefix("> "), !lines[i + 1].hasPrefix("> [!") {
                    i += 1
                    body += (body.isEmpty ? "" : "\n") + lines[i].dropFirst(2)
                }
                result.append(.callout(start, kind, body))
            } else if line.hasPrefix("|"), i + 1 < lines.count, let sides = Table.rule(lines[i + 1]),
                      sides.count == Table.cells(line).count {
                let start = i
                var rows: [[String]] = []
                i += 1
                while i + 1 < lines.count, lines[i + 1].trimmed.hasPrefix("|") {
                    i += 1
                    let cells = Table.cells(lines[i])
                    rows.append((0..<sides.count).map { $0 < cells.count ? cells[$0] : "" })
                }
                result.append(.table(start, Table(header: Table.cells(line), sides: sides, rows: rows)))
            } else {
                result.append(.line(i))
            }
            i += 1
        }
        return result
    }
}
