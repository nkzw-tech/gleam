import SwiftUI

@MainActor
final class NativeSession: ObservableObject {
    @Published var tree: NativeNode?
    @Published var failed = false
    private var runtime: NativeRuntime?
    private var tail: Task<Void, Never>?

    @Published var sheetResult: String?
    let sheetProps: String?
    let appID: String
    let file: URL
    private let namespace = Pairing.namespace

    init(appID: String, file: URL, sheetProps: String? = nil) {
        self.sheetProps = sheetProps
        self.appID = appID
        self.file = file
    }

    func load() async {
        guard runtime == nil || failed else { return }
        failed = false
        let engine = sheetProps.map { NativeRuntime(sheetProps: $0) } ?? NativeRuntime(appID: namespace + "/" + appID)
        runtime = engine
        do {
            let source = try await Task.detached { [file] in
                try String(contentsOf: file, encoding: .utf8)
            }.value
            tree = try await engine.start(source: source)
            if sheetProps != nil { sheetResult = await engine.sheetResult }
        } catch {
            failed = true
        }
    }

    func snapshot() async throws -> String {
        await tail?.value
        guard let runtime else { throw NativeRuntime.Failure.invalidResponse }
        return try await runtime.snapshot()
    }

    func replace(_ value:String, matching expected:String) async throws {
        guard let engine = runtime else { throw NativeRuntime.Failure.invalidResponse }
        let previous = tail
        let change = Task {
            await previous?.value
            let next = try await engine.replace(value, matching:expected)
            tree = next
        }
        tail = Task { _ = try? await change.value }
        try await change.value
    }

    func send(_ node: NativeNode, _ event: String, _ value: String = "") {
        guard let engine = runtime else { return }
        // Keep taps ordered while JS and the atomic save run away from the main actor.
        let previous = tail
        tail = Task {
            await previous?.value
            guard !failed, runtime === engine else { return }
            do {
                tree = try await engine.dispatch(id: node.id, event: event, value: value)
                if sheetProps != nil { sheetResult = await engine.sheetResult }
            } catch {
                tree = nil
                failed = true
            }
        }
    }
}

struct NativeAppView: View {
    @ObservedObject var session: NativeSession
    let item: GleamItem
    let openChat: ((GleamItem) -> Void)?
    @Environment(GleamStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if session.failed {
                AppFailure(item: item, reason: .native, openChat: openChat) {
                    Task { await session.load() }
                }
            } else if let tree = session.tree {
                NativeTree(tree: tree, session: session)
                .onAppear { if openChat != nil { store.markViewed(item) } }
                .scrollDismissesKeyboard(.interactively)
                .background(Color(uiColor: .systemGroupedBackground))
            } else {
                AppIcon(item: item, size: 76)
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.14), value: session.tree != nil)
    }
}

struct NativeTree: View {
    let tree: NativeNode
    let session: NativeSession
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                ForEach(tree.children) { child in
                    NativeElement(node: child, session: session)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
    }
}

private struct NativeElement: View {
    let node: NativeNode
    let session: NativeSession

    private var title: String { node.props.title ?? "" }

    @ViewBuilder private var label: some View {
        if let symbol = node.props.symbol {
            Label(title, systemImage: symbol)
        } else {
            Text(title)
        }
    }

    @ViewBuilder var body: some View {
        switch node.kind {
        case "banner":
            NativeBanner(props: node.props)
        case "segments":
            Picker(title, selection: Binding(
                get: { node.props.value ?? "" },
                set: { session.send(node, "onChange", $0) }
            )) {
                ForEach(node.props.options ?? [], id: \.self) { option in
                    Text(option).tag(option)
                }
            }
            .pickerStyle(.segmented)
        case "section":
            VStack(alignment: .leading, spacing: 8) {
                if !title.isEmpty {
                    label.font(.headline).padding(.leading, 16)
                }
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(node.children.enumerated(), id: \.element.id) { index, child in
                        if index > 0 {
                            let previous = node.children[index - 1]
                            if previous.kind != "segments" && child.kind != "segments" {
                                Divider().padding(.leading, previous.kind == "check" ? 36 : 0)
                            }
                        }
                        NativeElement(node: child, session: session)
                            .padding(.top, child.kind == "segments" && index == 0 ? 16 : 0)
                            .padding(.bottom, child.kind == "segments" && index == node.children.count - 1 ? 16 : 0)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 16)
                .background(Color(uiColor: .secondarySystemGroupedBackground),
                            in: RoundedRectangle(cornerRadius: 22, style: .continuous))
            }
        case "label":
            HStack(spacing: 12) {
                if let symbol = node.props.symbol {
                    Image(systemName: symbol).foregroundStyle(.tint)
                        .frame(width: 28).accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).fontWeight(node.props.detail == nil ? .regular : .semibold)
                    if let detail = node.props.detail {
                        Text(detail).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
            }
            .padding(.vertical, 12)
            .frame(minHeight: 48)
        case "toggle":
            Toggle(title, isOn: Binding(
                get: { node.props.checked == true },
                set: { _ in session.send(node, "onPress") }
            ))
            .padding(.vertical, 12)
        case "button":
            if session.sheetProps != nil {
                Button { session.send(node, "onPress") } label: {
                    label.font(.headline).frame(maxWidth: .infinity)
                }
                .controlSize(.large)
                .buttonStyle(.glass)
            } else {
                Button { session.send(node, "onPress") } label: { label }
                    .buttonStyle(.bordered)
            }
        case "check":
            NativeCheck(node: node, session: session)
        case "input":
            NativeInput(node: node, session: session)
        default:
            Text("Update Gleam to use this control.").foregroundStyle(.secondary)
        }
    }
}

private struct NativeCheck: View {
    let node: NativeNode
    let session: NativeSession
    @State private var editing = false
    @State private var draft = ""

    var body: some View {
        let title = node.props.title ?? ""
        let checked = node.props.checked == true
        Button {
            session.send(node, "onPress")
        } label: {
            HStack(spacing: 12) {
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                    .fill(.tint.opacity(checked ? 1 : 0))
                    .overlay {
                        if checked {
                            Image(systemName: "checkmark").font(.system(size: 13, weight: .bold))
                                .foregroundStyle(.white)
                        } else {
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .strokeBorder(Color.secondary.opacity(0.45), lineWidth: 1.6)
                        }
                    }
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                Text(title).foregroundStyle(checked ? .secondary : .primary)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 10)
            .frame(minHeight: 51)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(checked ? .isSelected : [])
        .contextMenu {
            if node.props.onRename == true {
                Button("Rename", systemImage: "pencil") {
                    draft = title
                    editing = true
                }
            }
            if node.props.onRemove == true {
                Button("Remove", systemImage: "trash", role: .destructive) {
                    session.send(node, "onRemove")
                }
            }
        }
        .alert("Rename item", isPresented: $editing) {
            TextField("Name", text: $draft)
            Button("Cancel", role: .cancel) {}
            Button("Save") { session.send(node, "onRename", draft) }
                .disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }
}

private struct NativeInput: View {
    let node: NativeNode
    let session: NativeSession
    @State private var draft = ""
    @FocusState private var focused: Bool

    private func submit() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { focused = true; return }
        session.send(node, "onSubmit", text)
        draft = ""
    }

    var body: some View {
        let title = node.props.title ?? ""
        HStack(spacing: 13) {
            Button(action: submit) {
                Image(systemName: node.props.symbol ?? "plus.circle.fill")
                    .font(.system(size: 22))
                    .frame(width: 24)
                    .padding(10)
                    .contentShape(Rectangle())
            }
            .padding(.horizontal, -10)
            .accessibilityLabel(title)
            TextField(title, text: $draft)
                .focused($focused)
                .submitLabel(.done)
                .onSubmit(submit)
        }
        .frame(minHeight: 52)
    }
}

private struct NativeBanner: View {
    let props: NativeNode.Props
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let progress = min(1, max(0, props.progress ?? 0))
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading))
            : AnyLayout(HStackLayout())
        layout {
            VStack(alignment: .leading, spacing: 6) {
                if let symbol = props.symbol {
                    Image(systemName: symbol).font(.title).symbolRenderingMode(.hierarchical)
                        .padding(.bottom, 6).accessibilityHidden(true)
                }
                Text(props.title ?? "").font(.largeTitle.bold())
                if let detail = props.detail {
                    Text(detail).font(.subheadline.weight(.medium)).monospacedDigit()
                }
            }
            if !typeSize.isAccessibilitySize { Spacer() }
            ZStack {
                Circle().stroke(.white.opacity(0.24), lineWidth: 10)
                Circle().trim(from: 0, to: progress)
                    .stroke(.white, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                Text(progress.formatted(.percent.precision(.fractionLength(0))))
                    .font(.title3.bold().monospacedDigit()).minimumScaleFactor(0.5).lineLimit(1)
                    .padding(9)
            }
            .frame(width: 86, height: 86)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(22)
        .foregroundStyle(.white)
        .background {
            ZStack {
                LinearGradient(colors: [Color(red: 0.25, green: 0.27, blue: 0.66),
                                        Color(red: 0.38, green: 0.39, blue: 0.86),
                                        Color(red: 0.43, green: 0.62, blue: 0.93)],
                               startPoint: .bottomLeading, endPoint: .topTrailing)
                Circle().fill(.white.opacity(0.08)).scaleEffect(2.7).offset(x: 160, y: 96)
                Circle().fill(.white.opacity(0.12)).scaleEffect(2.2).offset(x: 206, y: 158)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 28, style: .continuous))
    }
}
