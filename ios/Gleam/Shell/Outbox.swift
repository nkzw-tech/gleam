import SwiftUI

struct DeliveryLabel: View {
    @Environment(GleamStore.self) private var store
    let draft: GleamFeedback
    var turnId: String?
    @State private var steering = false

    private struct StatusStyle: LabelStyle {
        func makeBody(configuration: Configuration) -> some View {
            HStack(spacing: 4) {
                configuration.icon.imageScale(.small)
                configuration.title
            }
        }
    }

    var body: some View {
        Group {
            if draft.queued != nil {
                Label(draft.draft ? "Earlier feedback queued" : "Queued on iPhone", systemImage: "clock")
            } else if draft.sent {
                switch draft.delivery {
                case .started:
                    Label("Started", systemImage: "checkmark.circle")
                case .rejected:
                    Label("Couldn’t send", systemImage: "exclamationmark.circle")
                case .queued:
                    if !store.readOnly, let receipt = draft.receipt,
                       let thread = draft.deliveredRecipient?.id ?? store.originalChat(draft.item)?.id,
                       UUID(uuidString: thread) != nil, store.library.capabilities(for: thread)?.steer != false {
                        Button {
                            guard !steering else { return }
                            steering = true
                            Task {
                                defer { steering = false }
                                await store.steer(draft.id, receipt: receipt, thread: thread, turnId: turnId)
                            }
                        } label: {
                            HStack(spacing: 8) {
                                Label("Queued in Codex", systemImage: "clock")
                                Text("Steer").foregroundStyle(.tint)
                            }
                            // Enlarge the tap target without moving the status below the bubble.
                            .contentShape(Rectangle().inset(by: -6))
                        }
                        .buttonStyle(.plain)
                        .disabled(steering)
                        .accessibilityLabel("Queued in Codex")
                        .accessibilityHint("Steer the current turn with this message")
                    } else {
                        Label("Queued in Codex", systemImage: "clock")
                    }
                case .received, nil:
                    Label("Received by Gleam", systemImage: "tray.full")
                }
            } else {
                Label("Draft", systemImage: "pencil")
            }
        }
        .labelStyle(StatusStyle())
        .font(.subheadline.weight(.medium))
        .foregroundStyle(.secondary)
        .task(id: draft.sent ? draft.receipt : nil) {
            guard let receipt = draft.receipt else { return }
            var seconds = 2
            while !Task.isCancelled, await store.checkDelivery(draft.id, receipt: receipt) {
                do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
                seconds = min(seconds * 2, 30)
            }
        }
    }
}

struct SentMessages: View {
    @Environment(GleamStore.self) private var store

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 16) {
                if store.sent.isEmpty {
                    ContentUnavailableView("No sent messages", systemImage: "archivebox")
                }
                ForEach(store.sent, id: \.receipt) { entry in
                    MessageCard(draft: entry, editing: .constant(nil), open: .constant(nil))
                }
            }
            .padding(18)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .background(GleamBackground())
        .navigationTitle("Sent messages")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
    }
}

struct MessageCard: View {
    @Environment(GleamStore.self) private var store
    let draft: GleamFeedback
    @Binding var editing: GleamItem?
    @Binding var open: GleamItem?
    @State private var deleting = false
    @State private var stopRetrying = false
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                AppIcon(item: draft.item, size: 40)
                VStack(alignment: .leading, spacing: 3) {
                    Text(draft.item.direct ? draft.recipient?.title ?? draft.item.title : draft.item.title)
                        .font(.headline).lineLimit(2)
                    if let chat = draft.recipient ?? store.originalChat(draft.item) {
                        let name = draft.item.direct ? chat.project : chat.title
                        if !name.isEmpty { Text(name).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
                    }
                    Text(draft.modified, format: .relative(presentation: .named))
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                Menu {
                    if draft.sent && draft.delivery == .rejected {
                        Button("Copy message", systemImage: "doc.on.doc") { UIPasteboard.general.string = draft.summary }
                    }
                    if !draft.sent && draft.item.kind == "mockup" {
                        Button("Open review", systemImage: "doc.text.magnifyingglass") { open = draft.item }
                    }
                    if draft.queued != nil {
                        Button("Edit", systemImage: "pencil") { stopRetrying = true }
                            .disabled(store.sending.contains(draft.id))
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) { deleting = true }
                        .disabled(draft.queued != nil && store.sending.contains(draft.id))
                } label: {
                    Label("Message options", systemImage: "ellipsis")
                        .labelStyle(.iconOnly).frame(width: 44, height: 44)
                }
                .confirmationDialog("Stop retrying and edit?", isPresented: $stopRetrying, titleVisibility: .visible) {
                    Button("Edit") {
                        if store.returnToDraft(draft) { editing = draft.item }
                    }
                } message: {
                    Text("If Gleam already received the original, it may still reach Codex.")
                }
                .confirmationDialog(draft.sent ? "Delete from archive?" : "Delete this message?",
                                    isPresented: $deleting, titleVisibility: .visible) {
                    Button("Delete", role: .destructive) { store.remove(draft) }
                } message: {
                    if draft.sent || draft.queued != nil {
                        Text("This removes the local copy. It can’t recall a message already received by Gleam.")
                    }
                }
            }
            Button {
                if draft.sent || draft.queued != nil { expanded.toggle() }
                else { editing = draft.item }
            } label: {
                Text(draft.summary)
                    .font(.subheadline).lineLimit(expanded ? nil : 6)
                    .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            HStack {
                DeliveryLabel(draft: draft)
                Spacer()
                if draft.queued != nil {
                    if store.sending.contains(draft.id) { Image(systemName: "arrow.up.circle").accessibilityLabel("Sending") }
                    else { Button("Retry") { store.flush(draft.id) }.buttonStyle(.glass) }
                } else if !draft.sent {
                    Button("Edit") { editing = draft.item }.buttonStyle(.glass)
                }
            }
            if !draft.sent, let error = store.deliveryErrors[draft.id] {
                Text(error).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(18)
        .modifier(GleamCard())
    }
}

