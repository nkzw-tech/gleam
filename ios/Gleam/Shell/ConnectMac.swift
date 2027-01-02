import CryptoKit
import SwiftUI

private extension Data {
    var hex: String { map { String(format:"%02x",$0) }.joined() }
    var digest: String { Data(SHA256.hash(data:self)).hex }
}

struct ConnectMac: View {
    let link: URL?
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var check = ""
    @State private var error = ""
    @State private var pending = false
    @State private var login = false

    private var invite: (URL,String,Bool)? {
        guard let url = link ?? URL(string:text.trimmingCharacters(in:.whitespacesAndNewlines)),
              url.scheme=="gleam",url.host=="pair",
              let code=url.fragment,code.range(of:"^[a-f0-9]{32}$",options:.regularExpression) != nil,
              let items=URLComponents(url:url,resolvingAgainstBaseURL:false)?.queryItems,
              let host=items.first(where:{$0.name=="host"})?.value,
              let origin=URL(string:host), origin.scheme=="https",origin.host != nil,
              origin.path.isEmpty,origin.user==nil,origin.password==nil,origin.query==nil,origin.fragment==nil
        else {return nil}
        return (origin,code,items.contains { $0.name == "family" && $0.value == "1" })
    }

    var body: some View {
        VStack(spacing:20) {
            Image(systemName:check.isEmpty ? "qrcode.viewfinder":"iphone.and.arrow.forward.inward")
                .font(.system(size:52)).foregroundStyle(.tint).accessibilityHidden(true)
            Text(check.isEmpty ? "Connect a Mac":"Check your Mac").font(.title.bold())
            if let (host,_,_) = invite {
                Text(host.absoluteString).foregroundStyle(.secondary)
                if !check.isEmpty {
                    Text(check).font(.title.monospaced()).tracking(3)
                    Text("Confirm this code on your Mac.").foregroundStyle(.secondary)
                }
                Button(pending ? "Connecting…":"Connect") { pending=true }
                    .buttonStyle(.glassProminent).disabled(pending)
            } else if link == nil {
                Text("Scan the QR code in Gleam’s Connections settings with Camera or paste a pairing link.")
                PasteButton(payloadType:String.self){text=$0.first ?? ""}
                if !text.isEmpty {Text("Invalid pairing link.")}
            } else { Text("Invalid pairing link.") }
            if !error.isEmpty { Text(error).foregroundStyle(.secondary) }
            if link != nil { Button("Cancel") {dismiss()} }
        }
        .multilineTextAlignment(.center).padding(28)
        .sheet(isPresented:$login) {
            if let (origin,_,_) = invite {
                AccessBrowser(api:GleamServer(origin:origin,token:"")) {login=false;pending=true}
            }
        }
        .task(id:pending) {
            guard pending, let (origin,code,includeFamily)=invite else {return}
            defer {pending=false}
            error=""
            do {
                let secret=SymmetricKey(size:.bits256).withUnsafeBytes {Data($0)}
                let bearer=SymmetricKey(size:.bits256).withUnsafeBytes {Data($0)}
                let token="g1_"+bearer.hex
                var payload=secret+bearer
                if includeFamily {
                    let family = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
                    payload.append(contentsOf: family.utf8)
                }
                let key=SymmetricKey(data:SHA256.hash(data:Data(("gleam-invite-v1:"+code).utf8)))
                let box=try AES.GCM.seal(payload,using:key,authenticating:Data(("gleam-pair-v1:"+origin.absoluteString).utf8))
                guard let bytes=box.combined else {throw GleamError.invalid}
                var request=URLRequest(url:origin.appending(path:"v1/pair"),timeoutInterval:10)
                request.httpMethod="POST"
                request.setValue("application/json",forHTTPHeaderField:"Content-Type")
                request.setValue(Access.saved(origin),forHTTPHeaderField:"CF-Access-Token")
                request.httpBody=try JSONEncoder().encode(["id":Data(code.utf8).digest,"claim":bytes.base64EncodedString()])
                let (_,response)=try await GleamServer.session.data(for:request)
                guard let http=response as? HTTPURLResponse else {throw GleamError.invalid}
                if [302,303,307,403].contains(http.statusCode) {login=true;return}
                guard http.statusCode==200 else {throw GleamError.pairing}
                check=String(payload.digest.prefix(8))
                let api=GleamServer(origin:origin,token:token)
                for _ in 0..<80 {
                    try await Task.sleep(for:.milliseconds(1500))
                    if let data=try? await api.request(nil,"catalog",accessToken:Access.saved(origin)),
                       let catalog=try? JSONDecoder().decode(GleamCatalog.self,from:data),
                       (catalog.context?.version ?? 1) == 1 {
                        try Task.checkCancellation()
                        try Pairing.connect(origin,token,secret,agent:catalog.context?.agent)
                        return
                    }
                }
                throw GleamError.pairing
            } catch {check="";self.error="Couldn’t pair. Create a new invitation on your Mac."}
        }
    }
}
