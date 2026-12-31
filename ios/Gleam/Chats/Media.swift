import AVKit
import SwiftUI

private struct FullScreenMovie: UIViewControllerRepresentable {
    let player: AVPlayer

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.player = player
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if controller.player !== player { controller.player = player }
    }
}

struct ChatMovie: View {
    let thread, id: String
    @Environment(GleamStore.self) private var store
    @State private var player: AVPlayer?
    @State private var url: URL?
    @State private var progress = 0.0
    @State private var loading = true
    @State private var failed = false
    @State private var fullscreen = false
    var body: some View {
        Group {
            if let player, let url {
                VideoPlayer(player: fullscreen ? nil : player)
                    .overlay(alignment: .topTrailing) {
                        HStack(spacing: 8) {
                            Button { fullscreen = true } label: {
                                Label("Full screen", systemImage: "arrow.up.left.and.arrow.down.right")
                                    .frame(width: 44, height: 44)
                            }
                            ShareLink(item: url) {
                                Label("Share video", systemImage: "square.and.arrow.up")
                                    .frame(width: 44, height: 44)
                            }
                        }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: Capsule())
                        .padding(8)
                    }
                    .fullScreenCover(isPresented: $fullscreen) {
                        FullScreenMovie(player: player)
                            .ignoresSafeArea()
                            .background(.black)
                    }
            } else if loading {
                ProgressView(value: progress).padding()
            } else {
                Button(failed ? "Retry video" : "Load video", systemImage: "play.circle") { loading = true }
                    .buttonStyle(.glass)
            }
        }
        .task(id: loading) {
            guard loading else { return }
            progress = 0
            do {
                let file = try await store.api.movie(thread: thread, id: id) { value in
                    await MainActor.run { progress = value }
                }
                if Task.isCancelled {
                    try? FileManager.default.removeItem(at: file)
                    return
                }
                url = file
                player = AVPlayer(url: file)
                player?.play()
            } catch { failed = true }
            loading = false
        }
        .onDisappear {
            // Presenting the player can hide the inline view without closing the preview.
            guard !fullscreen else { return }
            player?.pause()
            player = nil
            if let url { try? FileManager.default.removeItem(at: url) }
            url = nil
            loading = false
        }
    }
}

struct ZoomPicture: UIViewRepresentable {
    let image: UIImage
    final class Zoom: UIScrollView, UIScrollViewDelegate {
        let picture = UIImageView()
        override init(frame: CGRect) {
            super.init(frame: frame)
            delegate = self
            maximumZoomScale = 6
            contentInsetAdjustmentBehavior = .never
            picture.contentMode = .scaleAspectFit
            addSubview(picture)
            let tap = UITapGestureRecognizer(target: self, action: #selector(toggle(_:)))
            tap.numberOfTapsRequired = 2
            addGestureRecognizer(tap)
        }
        required init?(coder: NSCoder) { nil }
        override func layoutSubviews() {
            super.layoutSubviews()
            guard zoomScale == 1, picture.bounds.size != bounds.size else { return }
            picture.frame = CGRect(origin: .zero, size: bounds.size)
            contentSize = bounds.size
        }
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
        @objc func toggle(_ tap: UITapGestureRecognizer) {
            if zoomScale > 1 {
                setZoomScale(1, animated: !UIAccessibility.isReduceMotionEnabled)
                return
            }
            let point = tap.location(in: picture)
            let size = CGSize(width: bounds.width / 3, height: bounds.height / 3)
            zoom(
                to: CGRect(
                    x: point.x - size.width / 2, y: point.y - size.height / 2,
                    width: size.width, height: size.height), animated: !UIAccessibility.isReduceMotionEnabled)
        }
    }
    func makeUIView(context: Context) -> Zoom { Zoom() }
    func updateUIView(_ view: Zoom, context: Context) {
        if view.picture.image !== image {
            view.setZoomScale(1, animated: false)
            view.picture.image = image
        }
    }
}

struct MediaGallery: View {
    let photos: [ChatLine.Picture]
    let thread: String
    @Binding var index: Int
    let ask: (Int) -> Void
    @Environment(GleamStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var images: [String: UIImage] = [:]
    @State private var thumbnails: [String: UIImage] = [:]
    @State private var failures: Set<String> = []
    @State private var compare = false
    @State private var split = 0.5
    private var pair: Bool {
        photos.count == 2 && photos[0].label.localizedCaseInsensitiveContains("before")
            && photos[1].label.localizedCaseInsensitiveContains("after")
    }
    private var filmstrip: some View {
        ScrollViewReader { reader in
            ScrollView(.horizontal) {
                HStack {
                    ForEach(Array(photos.indices), id: \.self) { i in
                        Button {
                            index = i
                            compare = false
                        } label: {
                            Group {
                                if let image = thumbnails[photos[i].id] {
                                    Image(uiImage: image).resizable().scaledToFill()
                                } else {
                                    Text(String(i + 1))
                                }
                            }.frame(width: 48, height: 52).clipShape(.rect(cornerRadius: 9))
                                .overlay {
                                    RoundedRectangle(cornerRadius: 9).stroke(
                                        Color.accentColor, lineWidth: i == index ? 2.0 : 0.0)
                                }
                        }.id(i).accessibilityLabel(photos[i].label)
                    }
                }.padding(4)
            }.scrollIndicators(.hidden).defaultScrollAnchor(.center, for: .alignment)
                .onChange(of: index, initial: true) { reader.scrollTo(index, anchor: .center) }
        }
    }
    var body: some View {
        NavigationStack {
            VStack {
                if compare, let left = images[photos[0].id], let right = images[photos[1].id] {
                    GeometryReader { frame in
                        ZStack(alignment: .leading) {
                            Image(uiImage: right).resizable().scaledToFit().frame(width: frame.size.width)
                            Image(uiImage: left).resizable().scaledToFit().frame(width: frame.size.width)
                                .mask(alignment: .leading) { Rectangle().frame(width: frame.size.width * split) }
                            Rectangle().fill(.white).frame(width: 2).shadow(radius: 2)
                                .overlay {
                                    Image(systemName: "arrow.left.and.right").padding(8).background(
                                        .regularMaterial, in: Circle())
                                }
                                .offset(x: frame.size.width * split - 1)
                        }.frame(maxHeight: .infinity).contentShape(Rectangle())
                            .gesture(
                                DragGesture(minimumDistance: 0).onChanged {
                                    split = max(0, min(1, $0.location.x / max(1, frame.size.width)))
                                })
                    }
                    Slider(value: $split).accessibilityLabel("Comparison").padding(.horizontal)
                } else {
                    TabView(selection: $index) {
                        ForEach(photos.indices, id: \.self) { i in
                            let photo = photos[i]
                            Group {
                                if let image = images[photo.id] {
                                    ZoomPicture(image: image)
                                } else if failures.contains(photo.id) {
                                    Button("Retry") { Task { await load(i) } }
                                } else {
                                    ProgressView()
                                }
                            }.tag(i)
                        }
                    }.tabViewStyle(.page(indexDisplayMode: .never))
                }
                if photos.count > 1 {
                    filmstrip
                }
            }
            .navigationTitle(compare ? "Before and after" : photos[index].label)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark") { dismiss() } }
                ToolbarItemGroup(placement: .primaryAction) {
                    if pair {
                        Button("Compare", systemImage: "rectangle.split.2x1") { compare.toggle() }.disabled(
                            images.count < 2)
                    }
                    if let image = images[photos[index].id] {
                        ShareLink(
                            item: Image(uiImage: image),
                            preview: SharePreview(photos[index].label, image: Image(uiImage: image)))
                    }
                    Button("Ask about image", systemImage: "bubble.and.pencil") {
                        dismiss()
                        ask(index)
                    }
                }
            }
            .task(id: index) {
                let nearby: [Int] = [index, index - 1, index + 1].filter { photos.indices.contains($0) }
                images = images.filter { entry in nearby.contains { photos[$0].id == entry.key } }
                for i in nearby where images[photos[i].id] == nil && !Task.isCancelled { await load(i) }
            }
        }
    }
    private func load(_ i: Int) async {
        let id = photos[i].id
        do {
            guard case .picture(let data) = try await store.api.attachment(thread: thread, id: id),
                let image = UIImage(data: data),
                let ready = await image.byPreparingThumbnail(ofSize: CGSize(width: 4096, height: 4096))
            else { throw GleamError.invalid }
            try Task.checkCancellation()
            images[id] = ready
            thumbnails[id] = await ready.byPreparingThumbnail(ofSize: CGSize(width: 160, height: 160))
        } catch { if !Task.isCancelled { failures.insert(id) } }
    }
}
