import SwiftUI

// Only read editor geometry after a successful local send. Scrolled drafts have
// no single visible source, so they go straight into the transcript.
@MainActor final class PromptSource {
    weak var editor: UITextView?

    func capture(key: String, text: String, bubble: Bool) -> SendLift? {
        guard let editor, let window = editor.window, let layout = editor.textLayoutManager,
              editor.markedTextRange == nil,
              !text.isEmpty, text == editor.text,
              editor.contentSize.height <= editor.bounds.height + 1 else { return nil }
        let bounds = editor.bounds.inset(by: editor.textContainerInset)
        guard !bounds.isEmpty else { return nil }
        // SwiftUI balances short lines differently. Preserve TextKit's exact
        // breaks without capturing the caret, selection or composer controls.
        let image = UIGraphicsImageRenderer(size: bounds.size).image { context in
            layout.enumerateTextLayoutFragments(from: nil, options: [.ensuresLayout]) { fragment in
                fragment.draw(at: fragment.layoutFragmentFrame.origin, in: context.cgContext)
                return true
            }
        }
        return SendLift(key: key, text: text, image: image, source: editor.convert(bounds, to: window), bubble: bubble)
    }
}

struct SendLift {
    let key: String
    let text: String
    let image: UIImage
    let source: CGRect
    let bubble: Bool
}

struct SendTarget: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

// The moving layer spans both the composer and the scroll view. Follow the
// bubble's actual layout even when delivery changes the row beneath it.
struct SendLiftOverlay: View {
    let lift: SendLift
    let target: Anchor<CGRect>?
    let finish: () -> Void
    @State private var landed = false

    var body: some View {
        GeometryReader { proxy in
            if let target {
                let origin = proxy.frame(in: .global).origin
                let source = lift.source.offsetBy(dx: -origin.x, dy: -origin.y)
                LiftContent(lift: lift, source: source, destination: proxy[target], progress: landed ? 1 : 0)
            }
        }
        .onAppear {
            withAnimation(.linear(duration: 0.285), completionCriteria: .removed) {
                landed = true
            } completion: {
                finish()
            }
        }
    }
}

private struct LiftContent: View, Animatable {
    let lift: SendLift
    let source: CGRect
    let destination: CGRect
    var progress: Double
    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    var body: some View {
        // Crossfade the two line layouts at peak blur. Never reflow the text
        // through intermediate widths or animate individual glyphs.
        let travel = 1 - pow(1 - progress, 3)
        let blend = min(1, max(0, (progress - 0.16) / 0.20))
        let blur = 2.25 * sin(.pi * min(1, progress / 0.52))
        ZStack(alignment: .topLeading) {
            if lift.bubble {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(.tint.opacity(0.11))
                    .frame(width: destination.width + 32, height: destination.height + 24)
                    .offset(x: -16, y: -12)
                    .opacity(min(1, progress * 1.7))
            }
            ZStack(alignment: .topLeading) {
                Image(uiImage: lift.image)
                    .opacity(1 - blend)
                Text(lift.text)
                    .frame(width: destination.width, height: destination.height, alignment: .topLeading)
                    .opacity(blend)
            }
            .compositingGroup()
            .blur(radius: blur)
        }
        .offset(x: source.minX + travel * (destination.minX - source.minX),
                y: source.minY + travel * (destination.minY - source.minY))
    }
}
