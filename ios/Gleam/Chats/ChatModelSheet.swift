import SwiftUI

func effortLabel(_ effort: String) -> String {
    effort == "xhigh" ? "Extra high" : effort.prefix(1).uppercased() + effort.dropFirst()
}

struct ChatModelSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var selected: ChatChoice?
    let models: [ChatModel]
    let choose: (ChatChoice) -> Void

    init(models: [ChatModel], choice: ChatChoice?, choose: @escaping (ChatChoice) -> Void) {
        self.models = models
        self.choose = choose
        _selected = State(initialValue: choice)
    }

    private var agent: String {
        (selected?.model ?? models.first?.id ?? "").hasPrefix("claude:") ? "claude" : "codex"
    }
    private var multipleAgents: Bool { Set(models.map(\.agent)).count > 1 }
    private var sheetHeight: CGFloat {
        let count = max(models.filter { $0.agent == "codex" }.count, models.filter { $0.agent == "claude" }.count)
        return 224 + (multipleAgents ? 48 : 0) + CGFloat(min(5, count)) * 52
    }
    private var available: [ChatModel] { models.filter { $0.agent == agent } }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 16) {
                if multipleAgents {
                    Picker("Agent", selection: Binding(get: { agent }, set: { next in
                        let group = models.filter { $0.agent == next }
                        selected = (group.first(where: \.isDefault) ?? group.first)?.choice()
                    })) {
                        Text("Codex").tag("codex")
                        Text("Claude Code").tag("claude")
                    }
                    .pickerStyle(.segmented)
                }
                ScrollView {
                    VStack(spacing: 4) {
                        ForEach(available) { model in
                            let checked = model.id == selected?.model
                            Button {
                                selected = model.choice(selected?.effort)
                            } label: {
                                HStack {
                                    Text(model.name).foregroundStyle(.primary).fontWeight(.medium)
                                    Spacer()
                                    if checked { Image(systemName: "checkmark").bold().foregroundStyle(.tint) }
                                }
                                .padding(.horizontal, 16)
                                .frame(minHeight: 48)
                                .background(checked ? Color.accentColor.opacity(0.10) : .clear,
                                            in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(checked ? .isSelected : [])
                        }
                    }
                }
                .scrollBounceBehavior(.basedOnSize)
                if let model = available.first(where: { $0.id == selected?.model }),
                   model.efforts.count > 1 {
                    effortControl(model)
                }
            }
            .padding(.horizontal, 20).padding(.vertical, 12)
            .navigationTitle(multipleAgents ? "Model" : (agent == "claude" ? "Claude Code" : "Codex"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        if let selected { choose(selected) }
                        dismiss()
                    }
                    .disabled(!available.contains { $0.id == selected?.model })
                }
            }
        }
        .presentationDetents([.height(sheetHeight), .large])
        .presentationDragIndicator(.visible)
    }

    private func effortControl(_ model: ChatModel) -> some View {
        let levels = model.efforts
        let index = levels.firstIndex(of: selected?.effort ?? model.defaultEffort) ?? 0
        return VStack(spacing: 6) {
            HStack {
                Text("Reasoning effort").fontWeight(.medium)
                Spacer()
                Text(effortLabel(levels[index])).foregroundStyle(.secondary)
            }
            Slider(value: Binding(
                get: { Double(index) },
                set: { selected = model.choice(levels[min(levels.count - 1, max(0, Int($0.rounded())))]) }
            ), in: 0...Double(levels.count - 1), step: 1)
            .accessibilityLabel("Reasoning effort")
            .accessibilityValue(effortLabel(levels[index]))
            HStack {
                Text(effortLabel(levels[0]))
                Spacer()
                Text(effortLabel(levels[levels.count - 1]))
            }
            .font(.caption).foregroundStyle(.secondary)
        }
        .padding(16)
        .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 22, style: .continuous))
    }
}
