import AppKit
import SwiftUI

/// Renders Claude's replies: paragraphs, headings, lists, tables, quotes and code blocks.
struct MarkdownView: View, Equatable {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            ForEach(Array(Markdown.blocks(text).enumerated()), id: \.offset) { _, block in
                view(for: block)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func view(for block: Markdown.Block) -> some View {
        switch block {
        case .paragraph(let text):
            body(text)
        case .heading(let level, let text):
            Text(Markdown.inline(text))
                .font(.system(size: level == 1 ? 21 : (level == 2 ? 17.5 : 15), weight: .bold))
                .foregroundStyle(Theme.text)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 4)
        case .code(let language, let code):
            CodeBlock(language: language, code: code)
        case .list(let rows):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(row.marker)
                            .font(.system(size: 14))
                            .foregroundStyle(Theme.dim)
                            .frame(minWidth: 16, alignment: .trailing)
                        body(row.text)
                    }
                    .padding(.leading, CGFloat(row.indent) * 18)
                }
            }
        case .quote(let text):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.white.opacity(0.18)).frame(width: 3)
                body(text).opacity(0.85)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .table(let rows):
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 7) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, cells in
                        GridRow {
                            ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                                Text(Markdown.inline(cell))
                                    .font(.system(size: 13, weight: index == 0 ? .semibold : .regular))
                                    .foregroundStyle(Theme.text)
                                    .textSelection(.enabled)
                            }
                        }
                        if index == 0 { Hairline() }
                    }
                }
                .padding(12)
            }
            .background(Color.white.opacity(0.03), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
        case .rule:
            Hairline().padding(.vertical, 2)
        }
    }

    private func body(_ text: String) -> some View {
        Text(Markdown.inline(text))
            .font(.system(size: 14))
            .foregroundStyle(Theme.text)
            .lineSpacing(4.5)
            .textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct CodeBlock: View {
    let language: String
    let code: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "code" : language)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Theme.faint)
                Spacer()
                Button(copied ? "Copied" : "Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code, forType: .string)
                    copied = true
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { copied = false }
                }
                .buttonStyle(TextLinkStyle())
            }
            .padding(.horizontal, 12)
            .frame(height: 30)
            Hairline()
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(Theme.text)
                    .lineSpacing(3)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: true, vertical: true)
                    .padding(12)
            }
        }
        .background(Color.black.opacity(0.28), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Radius.m, style: .continuous).strokeBorder(Color.white.opacity(0.08), lineWidth: 1))
    }
}

enum Markdown {
    struct ListRow {
        let marker: String
        let text: String
        let indent: Int
    }

    enum Block {
        case paragraph(String)
        case heading(Int, String)
        case code(String, String)
        case list([ListRow])
        case quote(String)
        case table([[String]])
        case rule
    }

    static func inline(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
    }

    private static func listItem(_ line: String) -> ListRow? {
        let indent = line.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 2 : 1) } / 2
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        for bullet in ["- ", "* ", "+ "] where trimmed.hasPrefix(bullet) {
            return ListRow(marker: "•", text: String(trimmed.dropFirst(2)), indent: indent)
        }
        let digits = trimmed.prefix { $0.isNumber }
        if !digits.isEmpty, digits.count <= 3, trimmed.dropFirst(digits.count).hasPrefix(". ") {
            return ListRow(marker: "\(digits).", text: String(trimmed.dropFirst(digits.count + 2)), indent: indent)
        }
        return nil
    }

    private static func cells(_ line: String) -> [String] {
        var parts = line.trimmingCharacters(in: .whitespaces).components(separatedBy: "|")
        if parts.first?.trimmingCharacters(in: .whitespaces).isEmpty == true { parts.removeFirst() }
        if parts.last?.trimmingCharacters(in: .whitespaces).isEmpty == true { parts.removeLast() }
        return parts.map { $0.trimmingCharacters(in: .whitespaces) }
    }

    static func blocks(_ text: String) -> [Block] {
        var out: [Block] = []
        var paragraph: [String] = []
        func flush() {
            if !paragraph.isEmpty { out.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
        }
        let lines = text.components(separatedBy: "\n")
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                flush()
                let language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var code: [String] = []
                i += 1
                while i < lines.count, !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    code.append(lines[i])
                    i += 1
                }
                out.append(.code(language, code.joined(separator: "\n")))
                i += 1
                continue
            }
            if trimmed.isEmpty {
                flush()
            } else if trimmed.hasPrefix("#"), let space = trimmed.firstIndex(of: " "),
                      trimmed[..<space].allSatisfy({ $0 == "#" }), trimmed[..<space].count <= 6 {
                flush()
                out.append(.heading(trimmed[..<space].count, String(trimmed[trimmed.index(after: space)...])))
            } else if ["---", "***", "___"].contains(trimmed) {
                flush()
                out.append(.rule)
            } else if listItem(line) != nil {
                flush()
                var rows: [ListRow] = []
                while i < lines.count {
                    if let row = listItem(lines[i]) {
                        rows.append(row)
                    } else if !lines[i].trimmingCharacters(in: .whitespaces).isEmpty, lines[i].hasPrefix(" "), let last = rows.popLast() {
                        // A wrapped continuation line of the item above.
                        rows.append(ListRow(marker: last.marker, text: last.text + " " + lines[i].trimmingCharacters(in: .whitespaces), indent: last.indent))
                    } else {
                        break
                    }
                    i += 1
                }
                out.append(.list(rows))
                continue
            } else if trimmed.hasPrefix("|"), trimmed.dropFirst().contains("|") {
                flush()
                var rows: [[String]] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("|") {
                    let row = cells(lines[i])
                    let separator = !row.isEmpty && row.allSatisfy { !$0.isEmpty && $0.allSatisfy { "-: ".contains($0) } }
                    if !separator { rows.append(row) }
                    i += 1
                }
                out.append(.table(rows))
                continue
            } else if trimmed.hasPrefix(">") {
                flush()
                var quoted: [String] = []
                while i < lines.count, lines[i].trimmingCharacters(in: .whitespaces).hasPrefix(">") {
                    quoted.append(String(lines[i].trimmingCharacters(in: .whitespaces).dropFirst()).trimmingCharacters(in: .whitespaces))
                    i += 1
                }
                out.append(.quote(quoted.joined(separator: "\n")))
                continue
            } else {
                paragraph.append(line)
            }
            i += 1
        }
        flush()
        return out
    }
}
