import PhotosUI
import QuickLook
import QuickLookThumbnailing
import SwiftUI
import UniformTypeIdentifiers

// The provider owns its URL only for the duration of the transfer callback.
private struct PhotoSelection: Transferable {
    let file: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { try copy($0.file) }
        FileRepresentation(importedContentType: .movie) { try copy($0.file) }
    }

    private static func copy(_ url: URL) throws -> Self {
        guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= PromptFile.limit else {
            throw ChatFailure(message: "Choose a photo or video up to 100 MB.")
        }
        let copy = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
            .appendingPathExtension(url.pathExtension)
        try FileManager.default.copyItem(at: url, to: copy)
        return Self(file: copy)
    }
}

extension PromptFile {
    // Convert HEIC and large Photos assets to an agent-readable, oriented JPEG.
    // The Files picker deliberately preserves the original bytes.
    @concurrent static func photo(_ asset: PhotosPickerItem, root: URL) async throws -> Self {
        guard let selection = try await asset.loadTransferable(type: PhotoSelection.self) else { throw GleamError.invalid }
        let url = selection.file
        defer { try? FileManager.default.removeItem(at: url) }
        if asset.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }) {
            return try stage(url, in: root, name: "Video." + url.pathExtension)
        }
        if ["jpg","jpeg","png","webp","gif"].contains(url.pathExtension.lowercased()),
           let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size < 5 * 1024 * 1024 {
            return try stage(url, in: root, name: "Photo." + url.pathExtension)
        }
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let frame = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2560
              ] as CFDictionary) else { throw GleamError.invalid }
        return try await picture(UIImage(cgImage: frame), root: root)
    }

    @concurrent static func picture(_ image: UIImage, root: URL) async throws -> Self {
        let scaled = image.preparingThumbnail(of: CGSize(width: 2560, height: 2560)) ?? image
        guard let data = scaled.jpegData(compressionQuality: 0.85) else { throw GleamError.invalid }
        let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".jpg")
        defer { try? FileManager.default.removeItem(at: url) }
        try data.write(to: url, options: .completeFileProtection)
        return try stage(url, in: root, name: "Photo.jpg")
    }

    @concurrent static func document(_ url: URL, root: URL) async throws -> Self {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        return try stage(url, in: root)
    }
}

@MainActor @Observable final class AttachmentPicker {
    var library = false
    var documents = false
    var camera = false
    var photos = [PhotosPickerItem]()
    var error: String?
    private(set) var loading = false

    func add(to draft: PromptTarget, store: GleamStore, count: Int = 1,
             load: @escaping (Int, URL) async throws -> PromptFile) {
        guard !loading else { return }
        let existing = store.chatDrafts[draft.key]?.files ?? []
        guard count + existing.count <= PromptFile.maxCount else { error = "Choose up to 8 attachments."; return }
        loading = true
        let root = store.disk.root
        Task {
            defer { loading = false }
            var added = [PromptFile]()
            defer { for file in added { try? FileManager.default.removeItem(at: file.url(in: root)) } }
            do {
                var total = existing.reduce(0) { $0 + $1.size }
                for index in 0..<count {
                    let file = try await load(index, root)
                    added.append(file)
                    total += file.size
                    guard total <= PromptFile.limit else { throw ChatFailure(message: "Choose up to 100 MB of attachments.") }
                }
                if store.updateFiles(draft, adding: added) { added.removeAll() }
            } catch is CancellationError {} catch { self.error = error.localizedDescription }
        }
    }
}

struct AttachmentMenu<Model: View>: View {
    @Bindable var picker: AttachmentPicker
    let draft: PromptTarget
    let store: GleamStore
    let height: CGFloat
    @ViewBuilder var model: () -> Model
    var body: some View {
        Menu {
            Button("Photos and videos", systemImage: "photo.on.rectangle") { picker.library = true }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Camera", systemImage: "camera") { picker.camera = true }
            }
            Button("Files", systemImage: "folder") { picker.documents = true }
            Section { model() }
        } label: {
            Group {
                if picker.loading { ProgressView().controlSize(.small) }
                else { Image(systemName: "plus").font(.title3).foregroundStyle(.secondary) }
            }
            .frame(width: 42, height: max(38, height)).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .menuOrder(.fixed)
        .accessibilityLabel("Add or change model")
        .accessibilityIdentifier("composer-add")
        .disabled(picker.loading)
        .photosPicker(isPresented: $picker.library, selection: $picker.photos, maxSelectionCount: 8,
                      selectionBehavior: .ordered, matching: .any(of: [.images, .videos]))
        .onChange(of: picker.photos) { _, assets in
            guard !assets.isEmpty else { return }
            picker.photos = []
            picker.add(to: draft, store: store, count: assets.count) { i, root in
                try await PromptFile.photo(assets[i], root: root)
            }
        }
        .fileImporter(isPresented: $picker.documents, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                picker.add(to: draft, store: store, count: urls.count) { i, root in
                    try await PromptFile.document(urls[i], root: root)
                }
            case .failure(let error): picker.error = error.localizedDescription
            }
        }
        .fullScreenCover(isPresented: $picker.camera) {
            CameraCapture { info in
                if let image = info[.originalImage] as? UIImage {
                    picker.add(to: draft, store: store) { _, root in try await PromptFile.picture(image, root: root) }
                } else if let movie = info[.mediaURL] as? URL {
                    picker.add(to: draft, store: store) { _, root in try await PromptFile.document(movie, root: root) }
                }
                picker.camera = false
            }.ignoresSafeArea()
        }
        .alert("Couldn’t attach file", isPresented: Binding(get: { picker.error != nil }, set: { if !$0 { picker.error = nil } })) {
            Button("OK") { picker.error = nil }
        } message: { Text(picker.error ?? "") }
    }
}

private struct CameraCapture: UIViewControllerRepresentable {
    let done: ([UIImagePickerController.InfoKey: Any]) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let camera = UIImagePickerController()
        camera.sourceType = .camera
        camera.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        camera.delegate = context.coordinator
        return camera
    }
    func updateUIViewController(_ camera: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
        let parent: CameraCapture
        init(_ parent: CameraCapture) { self.parent = parent }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { parent.done([:]) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            parent.done(info)
        }
    }
}

final class PromptEditor: UITextView {
    var pasteImage: ((UIImage) -> Void)?
    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(paste(_:)), isEditable, UIPasteboard.general.hasImages { return true }
        return super.canPerformAction(action, withSender: sender)
    }
    override func paste(_ sender: Any?) {
        if isEditable, let pasteImage, let image = UIPasteboard.general.image { pasteImage(image) }
        else { super.paste(sender) }
    }
}

struct PromptFiles: View {
    let files: [PromptFile]
    let root: URL
    var remove: ((String) -> Void)?
    @State private var preview: URL?
    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                ForEach(files) { file in
                    let url = file.url(in: root)
                    Button { preview = url } label: { AttachmentTile(file: file, url: url) }
                        .accessibilityLabel(file.name)
                        .buttonStyle(.plain)
                        .overlay(alignment: .topTrailing) {
                            if let remove {
                                Button { remove(file.id) } label: {
                                    Image(systemName: "xmark").font(.caption2.bold()).frame(width: 23, height: 23)
                                        .background(.regularMaterial, in: Circle()).frame(width: 36, height: 36)
                                }.buttonStyle(.plain).accessibilityLabel("Remove " + file.name)
                            }
                        }
                }
            }
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(remove == nil ? .trailing : .leading)
        .frame(height: 68)
        .quickLookPreview($preview)
    }
}

private struct AttachmentTile: View {
    let file: PromptFile
    let url: URL
    @State private var thumbnail: UIImage?
    var body: some View {
        ZStack {
            if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() }
            else { Text(file.name).font(.caption).lineLimit(2).padding(4) }
        }
        .frame(width: 82, height: 68).background(.quaternary).clipShape(.rect(cornerRadius: 15))
        .overlay(alignment: .bottomLeading) {
            if UTType(filenameExtension: url.pathExtension)?.conforms(to: .movie) == true {
                Image(systemName: "play.fill").font(.caption).foregroundStyle(.white)
                    .padding(5).background(.black.opacity(0.55), in: Circle()).padding(4)
            }
        }
        .task(id: url) {
            let request = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: 100, height: 100),
                scale: 3, representationTypes: .thumbnail)
            thumbnail = try? await QLThumbnailGenerator.shared.generateBestRepresentation(for: request).uiImage
        }
    }
}
