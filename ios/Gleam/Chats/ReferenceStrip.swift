import SwiftUI

struct ReferenceStrip: View {
    let references: [ChatReference]
    let thread: String
    var remove: ((String) -> Void)?
    @Environment(GleamStore.self) private var store
    @State private var selected: ChatReference?

    private var chips: some View {
        HStack(spacing: 6) {
            ForEach(references) { ref in
                HStack(spacing: 0) {
                    Button { selected = ref } label: {
                        HStack(spacing: 5) {
                            Image(systemName: ref.imageID == nil ? "text.quote" : "photo")
                                .foregroundStyle(.tint)
                            Text(ref.label).lineLimit(1)
                                .frame(maxWidth: references.count > 2 ? 160 : nil, alignment: .leading)
                        }
                        .padding(.leading, 11).padding(.trailing, remove == nil ? 11 : 0)
                        .frame(minHeight: 34).contentShape(Rectangle())
                    }
                    .accessibilityLabel(ref.label)
                    if let remove {
                        Button { remove(ref.id) } label: {
                            Image(systemName: "xmark").font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 34, height: 34).contentShape(Rectangle())
                        }.accessibilityLabel("Remove " + ref.label)
                    }
                }
                .font(.subheadline.weight(.medium))
                .buttonStyle(.plain)
                .background(.tint.opacity(0.10), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                .id(ref.id)
            }
        }
    }

    var body: some View {
        if !references.isEmpty {
            Group {
                if references.count <= 2 {
                    chips.frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    ScrollViewReader { scroll in
                        ScrollView(.horizontal) { chips }
                            .scrollIndicators(.hidden)
                            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                            .onChange(of: references.last?.id, initial: true) { _, id in
                                if let id { scroll.scrollTo(id, anchor: .trailing) }
                            }
                    }
                }
            }
            .sheet(item: $selected) { ref in
                if let image = ref.imageID {
                    PhonePreview(target: ChatPreview(id: image, thread: thread), api: store.api)
                } else {
                    NavigationStack {
                        ScrollView {
                            ReplyMarkdown(text: ref.excerpt)
                                .environment(\.openURL, OpenURLAction { _ in .discarded })
                                .frame(maxWidth: .infinity, alignment: .leading).padding()
                        }
                        .navigationTitle("Referenced reply")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) {
                                Button("Close", systemImage: "xmark") { selected = nil }
                            }
                        }
                    }
                    .presentationDetents([.medium, .large])
                }
            }
        }
    }
}
