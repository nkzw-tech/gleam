import SwiftUI

struct DeliveryLabel: View {
    @Environment(GleamStore.self) private var store
    let draft: ChatDraft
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
                Label(draft.draft ? "Earlier message queued" : "Queued on this device", systemImage: "clock")
            } else if draft.sent {
                switch draft.delivery {
                case .started:
                    Label("Started", systemImage: "checkmark.circle")
                case .rejected:
                    Label("Couldn’t send", systemImage: "exclamationmark.circle")
                case .queued:
                    let thread = draft.deliveredRecipient?.id ?? draft.item.threadID
                    if !store.readOnly, let receipt = draft.receipt,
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

struct MessageCard: View {
    @Environment(GleamStore.self) private var store
    let draft: ChatDraft
    let summary: String
    @Binding var editing: PromptTarget?
    @State private var deleting = false
    @State private var stopRetrying = false
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(systemName: "bubble.left.and.text.bubble.right.fill")
                    .font(.title2).foregroundStyle(.secondary).frame(width: 40, height: 40)
                VStack(alignment: .leading, spacing: 3) {
                    let chat = draft.recipient ?? store.originalChat(draft.item)
                    Text(chat.title).font(.headline).lineLimit(2)
                    if !chat.project.isEmpty { Text(chat.project).font(.subheadline).foregroundStyle(.secondary).lineLimit(1) }
                    Text(draft.modified, format: .relative(presentation: .named))
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                Menu {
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
                .confirmationDialog("Delete this message?",
                                    isPresented: $deleting, titleVisibility: .visible) {
                    Button("Delete", role: .destructive) { store.remove(draft) }
                } message: {
                    if draft.queued != nil {
                        Text("This removes the local copy. It can’t recall a message already received by Gleam.")
                    }
                }
            }
            Button {
                if draft.queued != nil { expanded.toggle() }
                else { editing = draft.item }
            } label: {
                Text(summary)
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
                } else {
                    Button("Edit") { editing = draft.item }.buttonStyle(.glass)
                }
            }
            if let error = store.deliveryErrors[draft.id] {
                Text(error).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(18)
        .modifier(GleamCard())
    }
}

