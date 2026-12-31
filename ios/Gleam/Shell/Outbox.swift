import SwiftUI

struct DeliveryLabel: View {
    @Environment(GleamStore.self) private var store
    let draft: GleamFeedback
    var body: some View {
        Group {
            if draft.queued != nil {
                Label(draft.draft ? "Earlier feedback queued" : "Queued on iPhone", systemImage: "clock")
            } else if draft.sent {
                switch draft.delivery {
                case .started:
                    Label("Codex started", systemImage: "checkmark.circle")
                case .queued:
                    Label("Queued in Codex", systemImage: "clock")
                case .received, nil:
                    Label("Received by Gleam", systemImage: "tray.full")
                }
            } else {
                Label("Draft", systemImage: "pencil")
            }
        }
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

struct OutboxView: View {
    @Binding var selection: Destination
    @Environment(GleamStore.self) private var store
    @State private var editing: GleamItem?
    @State private var open: GleamItem?
    @State private var compose = false
    @State private var archive = false

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 16) {
                HStack {
                    Spacer()
                    Button("Archive", systemImage: "archivebox") { archive = true }
                        .labelStyle(.iconOnly).buttonStyle(.glass)
                    Button("New message", systemImage: "square.and.pencil") { compose = true }
                        .labelStyle(.iconOnly).buttonStyle(.glass)
                }
                if store.outbox.isEmpty {
                    ContentUnavailableView("Outbox is empty", systemImage: "paperplane")
                        .frame(minHeight: 300)
                }
                ForEach(store.outbox) { draft in
                    MessageCard(draft: draft, editing: $editing, open: $open)
                }
            }
            .padding(.horizontal, 18)
            .frame(maxWidth: 680)
            .frame(maxWidth: .infinity)
        }
        .background(GleamBackground())
        .refreshable { await store.refresh() }
        .task {
            for row in store.outbox where row.item.direct && row.queued == nil {
                guard !Task.isCancelled else { return }
                await store.syncPrompt(row.item)
            }
        }
        .navigationTitle("Outbox")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .onChange(of: selection) { open = nil }
        .navigationDestination(item: $open) { ContentHost(item: $0) }
        .sheet(item: $editing) { FeedbackSheet(item: $0) }
        .sheet(isPresented: $compose) { NewMessage() }
        .sheet(isPresented: $archive) {
            NavigationStack {
                ScrollView {
                    LazyVStack(spacing: 16) {
                        if store.sent.isEmpty {
                            ContentUnavailableView("No sent messages", systemImage: "archivebox")
                        }
                        ForEach(store.sent, id: \.receipt) { entry in
                            MessageCard(draft: entry, editing: .constant(nil), open: .constant(nil))
                        }
                    }.padding(18)
                }
                .background(GleamBackground())
                .navigationTitle("Archive")
                .toolbar { Button("Done") { archive = false } }
            }
        }
    }
}

private struct MessageCard: View {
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

