import RillCore
import RillUI
import SwiftUI
import Textual

// Keep the parser alive across appends. Corrections and preview rewrites
// replace its snapshot, while the rest of the transcript keeps its identity.
@MainActor
private final class ReplyDocument: ObservableObject {
    private let parser = IncrementalParser()
    @Published private(set) var blocks: [Block]

    init(_ text: String) {
        parser.consume(snapshot: text)
        blocks = parser.document.blocks
    }

    func update(from previous: String, to text: String) {
        let size = previous.utf8.count
        if text.utf8.starts(with: previous.utf8) {
            parser.consume(delta: String(decoding: text.utf8.dropFirst(size), as: UTF8.self), at: size)
        } else {
            parser.consume(snapshot: text)
        }
        blocks = parser.document.blocks
    }
}

struct ReplyMarkdown: View {
    let text: String
    let streaming: Bool
    @StateObject private var document: ReplyDocument

    init(text: String, streaming: Bool = false) {
        self.text = text
        self.streaming = streaming
        _document = StateObject(wrappedValue: ReplyDocument(text))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(document.blocks.enumerated()), id: \.offset) { index, block in
                ReplyBlock(block: block, streaming: streaming && index == document.blocks.count - 1)
                    .equatable()
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: text) { old, new in document.update(from: old, to: new) }
    }
}

private struct ReplyBlock: View, Equatable {
    let block: Block
    let streaming: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced
    @AppStorage("gleam.bottomAccent") private var accent = GleamAccent.purple
    @Environment(\.openURL) private var openURL

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.streaming == rhs.streaming && lhs.block == rhs.block
    }

    private var theme: RillTheme {
        var theme = RillTheme.default
        theme.colors.link = accent.color
        return theme
    }

    // Rill intentionally treats incomplete syntax as literal text. Only
    // preview the open run, never modify the saved or copied Markdown.
    private func pendingInlines(_ runs: [Inline]) -> [Inline] {
        guard case .text(let tail) = runs.last else { return runs }
        guard let match = tail.firstMatch(of: #/(?:^|\s)(\*\*[^*]*|!?\[[^\[\]]*\]?|`[^`]*|\*)$/#) else { return runs }
        let end = match.1
        let prefix = String(tail[..<end.startIndex])
        let last: Inline
        if end.hasPrefix("**") {
            last = .strong([.text(String(end.dropFirst(2)))])
        } else if end.hasPrefix("`") {
            last = .code(String(end.dropFirst()))
        } else {
            last = .text(String(end.dropFirst(end.hasPrefix("!") ? 2 : 1).dropLast(end.hasSuffix("]") ? 1 : 0)))
        }
        return Array(runs.dropLast()) + [.text(prefix), last]
    }

    var body: some View {
        switch block {
        case .paragraph(let paragraph):
            let runs = streaming ? pendingInlines(paragraph.inlines) : paragraph.inlines
            let text = InlineRenderer.attributed(runs, theme: theme, config: .default)
            if streaming && !reduced {
                PacedParagraph(text: text)
            } else {
                // Textual supplies iOS selection handles for Rill's attributed runs.
                InlineText(String(block.id.hash) + accent.rawValue, parser: ReplyRuns(text: text))
                    .textual.inlineStyle(InlineStyle().link(.foregroundColor(accent.color)))
                    .textual.textSelection(.enabled)
            }
        case .codeBlock(let code):
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(code.language ?? "Code").foregroundStyle(.secondary)
                    Spacer()
                    Button("Copy code", systemImage: "doc.on.doc") {
                        UIPasteboard.general.string = code.content
                    }.labelStyle(.iconOnly).buttonStyle(.plain).frame(width: 34, height: 34)
                }.font(.footnote)
                ScrollView(.horizontal) {
                    Text(verbatim: code.content).font(.callout.monospaced()).fixedSize().textSelection(.enabled)
                }
            }
            .padding(.horizontal, 14).padding(.top, 4).padding(.bottom, 14)
            .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 16))
        default:
            DocumentView(MarkdownDocument(blocks: [block]), theme: theme, config: RenderConfig(
                animatesAppearance: false, appendAnimation: .none,
                linkHandler: { [openURL] url in Task { @MainActor in openURL(url) } }
            )).textSelection(.enabled)
        }
    }
}

private struct ReplyRuns: MarkupParser {
    let text: AttributedString
    func attributedString(for input: String) -> AttributedString { text }
}

// Preserve the original table. Only offer charts for small, uniform comparisons.
private struct Comparison {
    let titles: [String]
    let labels: [String]
    let columns: [[Double]]
    let cells: [[String]]

    init?(_ lines: ArraySlice<String>) {
        let grid = lines.map { line in
            line.trimmingCharacters(in: CharacterSet(charactersIn: "|"))
                .split(separator: "|", omittingEmptySubsequences: false)
                .map { $0.trimmingCharacters(in: .whitespaces) }
        }
        guard (4...10).contains(grid.count), let header = grid.first, (2...5).contains(header.count),
            Set(header).count == header.count, grid.allSatisfy({ $0.count == header.count }),
            grid[1].allSatisfy({ $0.wholeMatch(of: #/:?-+:?/#) != nil })
        else { return nil }
        let rows = Array(grid.dropFirst(2))
        let names = rows.map { $0[0] }
        guard names.allSatisfy({ !$0.isEmpty && $0.count <= 32 }), Set(names).count == names.count else { return nil }
        var series: [[Double]] = []
        for i in 1..<header.count {
            guard header[i].lowercased().firstMatch(of: #/\b(id|code|year|version|port|rank|sha)\b/#) == nil else {
                return nil
            }
            var values: [Double] = []
            var unit: String?
            for row in rows {
                guard
                    let match = row[i].wholeMatch(
                        of: #/(\d+(?:\.\d+)?)\s*(%|ms|µs|ns|s|min|h|cm|mm|m|km|km\/h|MB|GB|KB|MiB|GiB|KiB|B|fps|x|×)?/#),
                    let value = Double(match.1), value.isFinite
                else { return nil }
                let suffix = String(match.2 ?? "")
                if let unit, unit != suffix { return nil }
                unit = suffix
                values.append(value)
            }
            guard values.contains(where: { $0 > 0 }) else { return nil }
            series.append(values)
        }
        labels = names
        cells = rows
        titles = Array(header.dropFirst())
        columns = series
    }
}

struct ReplyExtras: View {
    let markdown: String
    @State private var metrics: [Comparison] = []
    @State private var quotes: [String] = []
    var body: some View {
        VStack(alignment: .leading) {
            ForEach(metrics.indices, id: \.self) { i in ComparisonBars(data: metrics[i]) }
            ForEach(quotes.indices, id: \.self) { i in
                Button(
                    quotes.count == 1 ? "Copy quote" : "Copy quote · " + String(quotes[i].prefix(24)),
                    systemImage: "text.quote"
                ) {
                    UIPasteboard.general.string = quotes[i]
                }.font(.footnote)
            }
        }
        .task(id: markdown) {
            guard markdown.contains("|") || markdown.contains(">") else {
                metrics = []
                quotes = []
                return
            }
            do { try await Task.sleep(for: .milliseconds(220)) } catch { return }
            let lines = markdown.components(separatedBy: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
            var tables: [Comparison] = []
            var blocks: [String] = []
            var fence: String?
            var i = 0
            while i < lines.count {
                let line = lines[i]
                if let marker = fence {
                    if line.hasPrefix(marker) { fence = nil }
                } else if line.hasPrefix("```") || line.hasPrefix("~~~") {
                    fence = String(line.prefix(3))
                } else if line.hasPrefix(">") {
                    let start = i
                    while i < lines.count, lines[i].hasPrefix(">") { i += 1 }
                    blocks.append(lines[start..<i].joined(separator: "\n"))
                    continue
                } else if line.contains("|") {
                    let start = i
                    while i < lines.count, lines[i].contains("|") { i += 1 }
                    if let table = Comparison(lines[start..<i]) { tables.append(table) }
                    continue
                }
                i += 1
            }
            metrics = tables
            quotes = blocks
        }
    }
}

private struct ComparisonBars: View {
    let data: Comparison
    @State private var selected = 0
    var body: some View {
        let i = min(selected, data.columns.count - 1)
        let values = data.columns[i]
        let largest = values.max() ?? 1
        VStack(alignment: .leading, spacing: 12) {
            if data.titles.count > 1 {
                Picker("Metric", selection: $selected) {
                    ForEach(data.titles.indices, id: \.self) { Text(data.titles[$0]).tag($0) }
                }.pickerStyle(.segmented)
            } else {
                Text(data.titles[i]).bold()
            }
            ForEach(values.indices, id: \.self) { row in
                VStack(spacing: 5) {
                    HStack {
                        Text(data.labels[row])
                        Spacer()
                        Text(data.cells[row][i + 1]).monospacedDigit()
                    }
                    GeometryReader { proxy in
                        Capsule().fill(.tint).frame(width: proxy.size.width * (values[row] / largest))
                    }.frame(height: 8)
                }.accessibilityElement(children: .combine)
            }
        }.font(.subheadline).padding(16).background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 18))
    }
}
