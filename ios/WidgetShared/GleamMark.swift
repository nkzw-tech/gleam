import SwiftUI

extension RoundedRectangle {
    static func appIcon(_ size: CGFloat) -> Self {
        Self(cornerRadius: size * 0.31, style: .continuous)
    }
}

private struct GleamFeather: Shape {
    func path(in rect: CGRect) -> Path {
        let scale = min(rect.width, rect.height) / 64
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * scale, y: rect.minY + y * scale)
        }
        var path = Path()
        path.move(to: point(3, 53))
        path.addCurve(to: point(59, 4), control1: point(9, 31), control2: point(23, 14))
        path.addCurve(to: point(25, 39), control1: point(45, 15), control2: point(42, 32))
        path.addCurve(to: point(3, 53), control1: point(15, 43), control2: point(9, 46))
        path.move(to: point(6, 59))
        path.addCurve(to: point(56, 29), control1: point(18, 42), control2: point(32, 47))
        path.addCurve(to: point(20, 55), control1: point(47, 49), control2: point(34, 54))
        path.addCurve(to: point(6, 59), control1: point(14, 55.5), control2: point(10, 57))
        return path
    }
}

struct GleamMark: View {
    var size: CGFloat = 36
    var body: some View {
        GleamFeather()
            .fill(LinearGradient(colors: [
                Color(red: 0.43, green: 0.38, blue: 0.92),
                Color(red: 0.22, green: 0.43, blue: 1),
                Color(red: 0.29, green: 0.16, blue: 0.85),
                Color(red: 0.20, green: 0.22, blue: 0.51),
            ], startPoint: .topLeading, endPoint: .bottomTrailing))
            .padding(size * 0.08)
            .frame(width: size, height: size)
            .background(LinearGradient(colors: [.white, Color(red: 0.92, green: 0.9, blue: 0.99)],
                                       startPoint: .top, endPoint: .bottomTrailing),
                        in: RoundedRectangle.appIcon(size))
            .shadow(color: .indigo.opacity(0.10), radius: 1, y: 1)
            .accessibilityHidden(true)
    }
}
