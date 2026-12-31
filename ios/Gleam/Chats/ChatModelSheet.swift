import SwiftUI

func effortLabel(_ effort: String) -> String {
    effort == "xhigh" ? "Extra high" : effort.prefix(1).uppercased() + effort.dropFirst()
}

extension ChatModel {
    var family: String {
        name.replacingOccurrences(of: #"^(Claude |GPT-[\d.]+[- ])"#, with: "", options: [.regularExpression, .caseInsensitive])
    }

    static func latest(_ group: [ChatModel]) -> [ChatModel] {
        let ranked = group.sorted { $0.id.localizedStandardCompare($1.id) == .orderedDescending }
        var seen = Set<String>()
        let families = ranked.filter { seen.insert($0.family.lowercased()).inserted }
        let order = ["astra", "sol", "fable", "opus", "sonnet", "haiku"]
        return families.sorted {
            (order.firstIndex(of: $0.family.lowercased()) ?? order.count) <
            (order.firstIndex(of: $1.family.lowercased()) ?? order.count)
        }
    }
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

    private var model: ChatModel? { models.first { $0.id == selected?.model } }
    private var agent: String { model?.agent ?? models.first?.agent ?? "codex" }
    private var multipleAgents: Bool { Set(models.map(\.agent)).count > 1 }

    private func select(_ next: ChatModel) {
        selected = next.choice(selected?.effort, fast: selected?.fast == true)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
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
                    modelControl
                    if let model, model.efforts.count > 1 { effortControl(model) }
                    if agent == "codex" {
                        Toggle(isOn: Binding(get: { selected?.fast == true }, set: { selected?.fast = $0 })) {
                            Label("1.5× speed", systemImage: selected?.fast == true ? "bolt.fill" : "bolt")
                        }
                        .disabled(model?.fast != true)
                    }
                }
                .padding(.horizontal, 22).padding(.vertical, 12)
            }
            .scrollBounceBehavior(.basedOnSize)
            .navigationTitle(multipleAgents ? "Chat model" : (agent == "claude" ? "Claude Code" : "Codex"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        if let selected { choose(selected) }
                        dismiss()
                    }.disabled(model == nil)
                }
            }
        }
        .presentationDetents([.height(multipleAgents ? 400 : (agent == "claude" ? 290 : 350)), .large])
        .presentationDragIndicator(.visible)
    }

    private var modelControl: some View {
        let available = ChatModel.latest(models.filter { $0.agent == agent })
        let limit = agent == "claude" ? 4 : 2
        var visible = Array(available.prefix(limit))
        if let model, !visible.contains(model) {
            visible.removeAll { $0.family == model.family }
            visible = Array(visible.prefix(limit - 1)) + [model]
        }
        let more = available.filter { !visible.contains($0) }
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Model").fontWeight(.medium)
                Spacer()
                if let model, model.agent == "codex" { Text(model.name).foregroundStyle(.secondary) }
            }
            HStack(spacing: 4) {
                ForEach(visible) { item in
                    let checked = item.id == selected?.model
                    Button { select(item) } label: {
                        Text(item.family).font(.subheadline.weight(.medium))
                            .lineLimit(1).minimumScaleFactor(0.8)
                            .frame(maxWidth: .infinity, minHeight: 38)
                            .background(checked ? Color(uiColor: .systemBackground) : .clear,
                                        in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                            .shadow(color: .black.opacity(checked ? 0.08 : 0), radius: 3, y: 1)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(checked ? .isSelected : [])
                }
                if !more.isEmpty {
                    Menu {
                        ForEach(more) { item in Button(item.name) { select(item) } }
                    } label: {
                        Image(systemName: "ellipsis").frame(width: 44, height: 38)
                    }
                    .accessibilityLabel("More models")
                    .tint(.primary)
                }
            }
            .padding(4)
            .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 17, style: .continuous))
        }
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
                set: { selected?.effort = levels[Int($0.rounded())] }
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
    }
}
