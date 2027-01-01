import SwiftUI

private struct AgentUsage: Identifiable {
    let name: String
    let color: Color
    let windows: [ChatLimits.Window]
    let remaining: Int
    var id: String { name }
    var summary: String { "\(remaining)% left" }

    init?(_ name: String, _ color: Color, _ limits: ChatLimits?, at now: Date) {
        let windows = [limits?.primary, limits?.secondary].compactMap { $0 }.filter {
            guard let reset = $0.reset else { return true }
            return reset > now.timeIntervalSince1970 * 1000
        }
        guard let remaining = windows.map(\.percent).min() else { return nil }
        self.name = name
        self.color = color
        self.windows = windows
        self.remaining = remaining
    }
}

private extension ChatLimits.Window {
    var percent: Int { Int(min(100, max(0, remaining)).rounded(.up)) }

    var period: String {
        switch minutes {
        case 10080: "Weekly"
        case 1440: "Daily"
        case 60: "Hourly"
        case let minutes? where minutes > 0:
            minutes.isMultiple(of: 60) ? "\(minutes / 60) hours" : "\(minutes) min"
        default: "Limit"
        }
    }

    func countdown(at now: Date) -> String? {
        guard let reset else { return nil }
        let seconds = reset / 1000 - now.timeIntervalSince1970
        guard seconds >= 60 else { return "Resets in less than a minute" }
        guard let minutes = Int(exactly: ceil(seconds / 60)) else { return nil }
        let hours = minutes / 60
        let days = hours / 24
        if days > 0 {
            return hours % 24 == 0 ? "Resets in \(days) day\(days == 1 ? "" : "s")" : "Resets in \(days)d \(hours % 24)h"
        }
        if hours > 0 {
            return minutes % 60 == 0 ? "Resets in \(hours) hour\(hours == 1 ? "" : "s")" : "Resets in \(hours)h \(minutes % 60)m"
        }
        return minutes == 1 ? "Resets in 1 minute" : "Resets in \(minutes) minutes"
    }
}

private struct UsageRings: View {
    let agents: [AgentUsage]
    let size: CGFloat

    var body: some View {
        ZStack {
            ForEach(agents.enumerated(), id: \.element.id) { index, agent in
                let diameter = (index == 0 ? 26 : 15) * size / 32
                let width = size * 3.5 / 32
                Circle().stroke(.secondary.opacity(0.18), lineWidth: width)
                    .overlay {
                        if agent.remaining > 0 {
                            Circle().trim(from: 0, to: CGFloat(agent.remaining) / 100)
                                .stroke(agent.color, style: StrokeStyle(lineWidth: width, lineCap: .round))
                                .rotationEffect(.degrees(-90))
                        }
                    }
                    .frame(width: diameter, height: diameter)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

struct ChatUsageButton: View {
    @Environment(GleamStore.self) private var store
    @AppStorage("gleam.topAccent") private var accent = GleamAccent.blue
    @State private var showing = false
    var workspace: String?
    @State private var selected: String?
    private var workspaces: [ChatWorkspace] { ChatWorkspace.all(store) }
    private var current: ChatWorkspace? {
        let choice = (showing ? selected : nil) ?? workspace
        if let choice { return workspaces.first { $0.id == choice } }
        return workspaces.first { $0.usage != nil }
    }

    var body: some View {
        if let current, let usage = current.usage {
            TimelineView(.everyMinute) { context in
                let codex = accent == .red || accent == .orange ? GleamAccent.blue : accent
                let agents = [
                    AgentUsage("Codex", codex.color, usage.codex, at: context.date),
                    AgentUsage("Claude", .gleamColor(light: 0xd36640, dark: 0xff9d74), usage.claude, at: context.date)
                ].compactMap { $0 }
                if !agents.isEmpty {
                    Button { selected = nil; showing = true } label: {
                        UsageRings(agents: agents, size: 27)
                            .frame(width: 44, height: 44)
                            .glassEffect(.regular.interactive(), in: Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Usage limits")
                    .accessibilityValue(agents.map { "\($0.name) \($0.summary)" }.joined(separator: ", "))
                    .popover(isPresented: $showing, arrowEdge: .top) {
                        if workspaces.count > 1 {
                            Menu {
                                ForEach(workspaces) { item in
                                    Button { selected = item.id } label: { Label(item.name, image: item.iconAsset) }
                                        .disabled(item.usage == nil)
                                }
                            } label: {
                                Text(current.name)
                                Image(systemName: "chevron.down").font(.caption)
                            }.padding(.top, 12)
                        }
                        ViewThatFits(in: .vertical) {
                            details(agents, at: context.date).fixedSize(horizontal: false, vertical: true)
                            ScrollView { details(agents, at: context.date) }
                        }
                        .frame(idealWidth: 316, maxWidth: 316)
                        .presentationBackground(Color(.secondarySystemGroupedBackground).opacity(0.94))
                        .presentationCompactAdaptation(.popover)
                    }
                }
            }
        }
    }

    private func details(_ agents: [AgentUsage], at now: Date) -> some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                UsageRings(agents: agents, size: 58)
                VStack(spacing: 8) {
                    ForEach(agents) { agent in
                        HStack(spacing: 7) {
                            Image(agent.name.lowercased()).resizable().scaledToFit()
                                .frame(width: 18, height: 18).foregroundStyle(agent.color)
                                .accessibilityHidden(true)
                            Text(agent.name)
                            Spacer(minLength: 4)
                            Text(agent.summary).monospacedDigit()
                        }
                    }
                }
            }
            ForEach(agents) { agent in
                VStack(alignment: .leading, spacing: 10) {
                    Text(agent.name).accessibilityAddTraits(.isHeader)
                    ForEach(agent.windows.indices, id: \.self) { index in
                        let window = agent.windows[index]
                        VStack(spacing: 5) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(window.period)
                                Spacer(minLength: 2)
                                if let reset = window.countdown(at: now) {
                                    Text(reset).font(.caption).foregroundStyle(Color.primary.opacity(0.65))
                                }
                                Text("\(window.percent)%").fontWeight(.semibold).monospacedDigit()
                            }
                            .font(.subheadline)
                            RoundedRectangle(cornerRadius: 4).fill(Color.primary.opacity(0.09))
                                .overlay(alignment: .leading) {
                                    GeometryReader { proxy in
                                        RoundedRectangle(cornerRadius: 4).fill(agent.color)
                                            .frame(width: proxy.size.width * CGFloat(window.percent) / 100)
                                    }
                                }.frame(height: 12)
                        }
                    }
                }
            }
        }
        .font(.callout.weight(.semibold))
        .padding(20)
    }
}
