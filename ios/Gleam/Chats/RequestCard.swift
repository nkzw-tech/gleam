import SwiftUI

struct RequestCard: View {
    let request: ChatRequest
    let timeline: ChatTimeline
    let thread: String
    let refresh: () -> Void
    @State private var answers = [String: String]()
    @State private var confirm = false

    private func respond(_ approval: Bool? = nil, dismiss: Bool = false) {
        let query = ChatQuery(
            thread: thread, action: "respond", requestID: request.id,
            dismiss: dismiss, approve: approval, answers: approval == nil && !dismiss ? answers : nil)
        Task { if await timeline.perform(query) { refresh() } }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if request.kind == "approval" {
                Label("Approval required", systemImage: "hand.raised").font(.headline)
                Text(request.text).textSelection(.enabled).font(.callout.monospaced())
                HStack {
                    Button("Decline") { respond(false) }
                    Spacer()
                    Button("Approve") { confirm = true }
                }.buttonStyle(.glass)
                    .confirmationDialog(
                        "Approve this request on your Mac?", isPresented: $confirm, titleVisibility: .visible
                    ) {
                        Button("Approve once") { respond(true) }
                    }
            } else {
                ForEach(request.questions) { question in
                    HStack(alignment: .top) {
                        Text(question.text).font(.headline)
                        Spacer()
                        if question.id == request.questions.first?.id {
                            Button { respond(dismiss: true) } label: {
                                Image(systemName: "xmark").frame(width: 32, height: 32)
                            }
                            .buttonStyle(.plain)
                            .foregroundStyle(.secondary)
                            .accessibilityLabel(request.questions.count == 1 ? "Dismiss question" : "Dismiss questions")
                        }
                    }
                    ForEach(question.options.indices, id: \.self) { index in
                        let option = question.options[index]
                        Button {
                            answers[question.id] = option
                        } label: {
                            HStack {
                                Image(
                                    systemName: answers[question.id] == option
                                        ? "checkmark.circle.fill" : "circle"
                                )
                                .foregroundStyle(.tint)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(option)
                                    if let descriptions = question.descriptions,
                                        descriptions.indices.contains(index),
                                        let text = descriptions[index]
                                    {
                                        Text(text).font(.footnote).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                            }.contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                    TextField(
                        "Your answer…",
                        text: Binding(
                            get: { answers[question.id] ?? "" }, set: { answers[question.id] = $0 }),
                        axis: .vertical
                    )
                    .textFieldStyle(.roundedBorder)
                }
                Button("Send answers") { respond() }.buttonStyle(.glass)
                    .disabled(
                        request.questions.contains {
                            (answers[$0.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                        })
            }
        }
        .disabled(timeline.busy || timeline.offline)
        .padding(18).background(
            .tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }
}
