import SwiftUI

// Keep the attributed text stable between deliveries. Only the newly appended
// runs need opacity changes, and several deliveries can fade in together.
struct PacedParagraph: View {
    let text: AttributedString
    @State private var bursts: [Burst] = []
    @State private var paragraph: Text

    init(text: AttributedString) {
        self.text = text
        _paragraph = State(initialValue: Text(text))
    }

    private struct Burst: TextAttribute {
        let start: ContinuousClock.Instant
        let count: Int
        var maxDelay = 95.0
        var end: ContinuousClock.Instant { start + .milliseconds(maxDelay + 52) }
    }

    var body: some View {
        TimelineView(.animation(paused: bursts.isEmpty)) { _ in
            paragraph.textRenderer(Fade(now: .now)).textSelection(.enabled)
        }
        .onChange(of: text) { old, new in
            let count = new.characters.count - old.characters.count
            // Corrections, rewritten links and large snapshots appear immediately.
            guard (1...64).contains(count), new.characters.starts(with: old.characters) else {
                bursts.removeAll()
                paragraph = Text(new)
                return
            }
            let now = ContinuousClock.now
            bursts.removeAll { $0.end <= now }
            bursts.append(Burst(start: now, count: count))
            paragraph = styledText(new)
        }
        .task(id: bursts.last?.end) {
            guard let end = bursts.last?.end else { return }
            do { try await Task.sleep(until: end, clock: .continuous) } catch { return }
            if bursts.last?.end == end {
                bursts.removeAll()
                paragraph = Text(text)
            }
        }
    }

    private func styledText(_ text: AttributedString) -> Text {
        var end = text.endIndex
        var tail = Text(verbatim: "")
        var next: ContinuousClock.Instant?
        for var burst in bursts.reversed() {
            // A new delivery must never overtake the end of the previous one.
            if let next {
                burst.maxDelay = min(burst.maxDelay, burst.start.duration(to: next) / .milliseconds(1))
            }
            next = burst.start
            guard let start = text.characters.index(end, offsetBy: -burst.count, limitedBy: text.startIndex)
            else { return Text(text) }
            let part = Text(AttributedString(text[start..<end])).customAttribute(burst)
            tail = Text("\(part)\(tail)")
            end = start
        }
        let prefix = Text(AttributedString(text[..<end]))
        return Text("\(prefix)\(tail)")
    }

    private struct Fade: TextRenderer {
        let now: ContinuousClock.Instant

        func draw(layout: Text.Layout, in context: inout GraphicsContext) {
            var previous: Burst?
            var delay = 0.0
            for line in layout {
                for run in line {
                    guard let burst = run[Burst.self], burst.end > now else {
                        context.draw(run)
                        continue
                    }
                    if burst != previous {
                        delay = 0
                        previous = burst
                    }
                    let elapsed = burst.start.duration(to: now) / .milliseconds(1)
                    for index in run.indices {
                        var layer = context
                        layer.opacity *= min(1, max(0, (elapsed - delay) / 52))
                        if delay >= burst.maxDelay {
                            layer.draw(run[index..<run.endIndex])
                            break
                        }
                        layer.draw(run[index])
                        delay = min(burst.maxDelay, delay + 12)
                    }
                }
            }
        }
    }
}
