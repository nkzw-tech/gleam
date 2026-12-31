import SwiftUI

// Lay out the complete paragraph once per delivery. The display clock only
// changes the opacity of the new graphemes, even when two deliveries overlap.
struct PacedParagraph: View {
    let text: AttributedString
    @State private var bursts: [Burst] = []
    @State private var displayed: AttributedString

    init(text: AttributedString) {
        self.text = text
        _displayed = State(initialValue: text)
    }

    private struct Burst {
        let start: ContinuousClock.Instant
        let range: Range<Int>
        var end: ContinuousClock.Instant { start + .milliseconds(147) }
    }

    var body: some View {
        TimelineView(.animation(paused: bursts.isEmpty)) { _ in
            Text(frame(at: .now)).textSelection(.enabled)
        }
        .onChange(of: text) { old, new in
            displayed = new
            let start = old.characters.count
            let end = new.characters.count
            // Rewritten links and snapshots should appear immediately. Never
            // replay the start of a word that was visible in the last frame.
            guard end > start, end - start <= 64, new.characters.starts(with: old.characters) else {
                bursts.removeAll()
                return
            }
            let now = ContinuousClock.now
            bursts.removeAll { $0.end <= now }
            bursts.append(Burst(start: now, range: start..<end))
        }
        .task(id: bursts.last?.end) {
            guard let end = bursts.last?.end else { return }
            do { try await Task.sleep(until: end, clock: .continuous) } catch { return }
            if bursts.last?.end == end { bursts.removeAll() }
        }
    }

    private func frame(at now: ContinuousClock.Instant) -> AttributedString {
        var result = displayed
        for burst in bursts where burst.end > now {
            let elapsed = burst.start.duration(to: now) / Duration.milliseconds(1)
            var index = result.characters.index(result.startIndex, offsetBy: burst.range.lowerBound)
            for i in 0..<burst.range.count {
                let end = result.characters.index(after: index)
                let delay = min(95, Double(i) * 12)
                let opacity = min(1, max(0, (elapsed - delay) / 52))
                let color = result[index..<end].foregroundColor ?? .primary
                result[index..<end].foregroundColor = color.opacity(opacity)
                index = end
            }
        }
        return result
    }
}
