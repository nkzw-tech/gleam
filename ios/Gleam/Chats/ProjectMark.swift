import SwiftUI

struct ProjectMark: View {
    let project: ChatProject?
    @AppStorage("gleam.topAccent") private var defaultAccent = GleamAccent.blue
    private let shape = RoundedRectangle(cornerRadius: 8.7, style: .continuous)
    private let ink = Color(red: 16/255, green: 23/255, blue: 55/255)

    private var artwork: Image? {
        guard let data = project?.artwork, data.count < 20_000, let icon = UIImage(data: data) else { return nil }
        return Image(uiImage: icon)
    }

    var body: some View {
        let palette = IconPalette(project?.tint.flatMap(GleamAccent.init) ?? defaultAccent)
        let image = artwork
        ZStack {
            if let image, project?.template != true {
                palette.sheet
                image.resizable().scaledToFit()
            } else {
                palette.gradient
                (image ?? Image(project == nil ? "ProjectChats" : "ProjectFolder"))
                    .renderingMode(.template).resizable().scaledToFit()
                    .frame(width: 18.5, height: 18.5)
                    .foregroundStyle(.white)
                    .shadow(color: ink.opacity(0.27), radius: 0.6, y: 1)
            }
        }
        .frame(width: 25, height: 25)
        .overlay(shape.stroke(ink.opacity(0.22), lineWidth: 2).padding(-1).offset(y: -1).blur(radius: 0.5))
        .overlay(shape.stroke(.white.opacity(0.54), lineWidth: 2).padding(-1).offset(y: 1).blur(radius: 0.5))
        .clipShape(shape)
        .overlay(shape.strokeBorder(ink.opacity(0.075)))
        .compositingGroup()
        .shadow(color: ink.opacity(0.17), radius: 1, y: 1)
        .shadow(color: palette.middle.opacity(0.16), radius: 2.5, y: 2)
        .frame(width: 26, height: 26)
        .accessibilityHidden(true)
    }
}
