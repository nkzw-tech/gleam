import Foundation
import Network
import UniformTypeIdentifiers

/// Each app needs a stable browser origin for Fate/IndexedDB. Only listen on loopback.
/// A per-launch httpOnly cookie limits reads to the paired web view's data store.
final class LocalWebServer {
    let port: UInt16
    private let listener: NWListener
    private let queue = DispatchQueue(label: "gleam.loopback")
    private let directory: URL
    private let backend: URL?
    private let token: String
    private let secret = UUID().uuidString
    private var connections = [ObjectIdentifier: NWConnection]()
    private var onReady: ((Result<URL, Error>) -> Void)?
    private var root: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    private var cookieValue: String { "gleam=\(secret)" }
    var cookie: HTTPCookie {
        HTTPCookie(properties: [.name:"gleam", .value:secret, .domain:"127.0.0.1",
                               .path:"/", HTTPCookiePropertyKey("HttpOnly"):"TRUE"])!
    }

    init(directory: URL, appID: String, revision: String, kind: String) throws {
        self.directory = directory.resolvingSymlinksInPath()
        let origin = Pairing.server
        backend = kind == "web" ? origin?.appending(path: "v1/items/\(appID)/\(revision)") : nil
        token = Pairing.token
        let key = "originPort." + Pairing.namespace + "." + appID
        let prior = UserDefaults.standard.integer(forKey: key)
        let used = Set(UserDefaults.standard.dictionaryRepresentation().compactMap { k,v in
            k.hasPrefix("originPort.") ? v as? Int : nil
        })
        var candidate = prior
        if candidate == 0 {
            repeat { candidate = Int.random(in: 22000...48000) } while used.contains(candidate)
            UserDefaults.standard.set(candidate, forKey: key)
        }
        port = UInt16(candidate)
        let p = NWParameters.tcp
        p.allowLocalEndpointReuse = true
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue:port)!)
        listener = try NWListener(using: p)
    }

    func start(_ completion: @escaping (Result<URL,Error>) -> Void) {
        onReady = completion
        listener.stateUpdateHandler = { [weak self] state in
            guard let self, let notify = self.onReady else { return }
            switch state {
            case .ready: notify(.success(self.root))
            case let .failed(error): notify(.failure(error))
            default: return
            }
            self.onReady = nil
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { connection.cancel(); return }
            self.connections[ObjectIdentifier(connection)] = connection
            connection.stateUpdateHandler = { [weak self, weak connection] state in
                guard let connection else { return }
                switch state {
                case .failed, .cancelled: self?.connections[ObjectIdentifier(connection)] = nil
                default: break
                }
            }
            connection.start(queue: self.queue)
            self.queue.asyncAfter(deadline: .now()+25) { [weak connection] in connection?.cancel() }
            self.receive(connection, Data())
        }
        listener.start(queue: queue)
    }

    deinit {
        listener.cancel()
        connections.values.forEach { $0.cancel() }
    }

    private func receive(_ connection: NWConnection, _ prefix: Data) {
        connection.receive(minimumIncompleteLength:1, maximumLength:16384) { [weak self] bytes,_,done,error in
            guard let self, error == nil, let bytes, !bytes.isEmpty else { connection.cancel(); return }
            let data = prefix + bytes
            if data.count>32768 { connection.cancel(); return }
            guard let cut = data.range(of: Data("\r\n\r\n".utf8)) else {
                if done { connection.cancel() } else { self.receive(connection,data) }
                return
            }
            self.respond(connection, String(decoding:data[..<cut.lowerBound], as:UTF8.self))
        }
    }

    private func respond(_ connection:NWConnection, _ header:String) {
        let lines = header.components(separatedBy:"\r\n")
        var fields = [String:String]()
        for line in lines.dropFirst() {
            guard let index = line.firstIndex(of:":") else { continue }
            fields[line[..<index].lowercased()] = line[line.index(after:index)...].trimmingCharacters(in:.whitespaces)
        }
        let request = lines[0].split(separator:" ")
        guard request.count == 3, request[0] == "GET",
              fields["host"] == "127.0.0.1:\(port)",
              fields["cookie"]?.components(separatedBy:"; ").contains(cookieValue) == true,
              let components = URLComponents(string:String(request[1])), components.host == nil,
              components.scheme == nil, components.path.hasPrefix("/"),
              !components.path.contains("\\"), !components.path.contains("\0"),
              !components.path.split(separator:"/").contains("..")
        else { reply(connection,403);return }
        let path = components.path
        if path.hasPrefix("/api/"), let backend {
            var url = URLComponents(url:backend, resolvingAgainstBaseURL:false)!
            url.path += path
            url.percentEncodedQuery = components.percentEncodedQuery
            guard let endpoint = url.url else {reply(connection,400);return}
            var upstream = URLRequest(url:endpoint,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:17)
            upstream.setValue("Bearer " + token, forHTTPHeaderField:"Authorization")
            upstream.setValue(Access.token(for:endpoint),forHTTPHeaderField:"CF-Access-Token")
            GleamServer.session.dataTask(with:upstream){ [weak self] data,response,_ in
                guard let self else {return}
                if let http = response as? HTTPURLResponse, Access.challenged(http) {
                    self.reply(connection,403)
                    return
                }
                self.reply(connection,(response as? HTTPURLResponse)?.statusCode ?? 503,data ?? Data(),"application/json",stale:(response as? HTTPURLResponse)?.value(forHTTPHeaderField:"X-Happo-Stale") == "true")
            }.resume()
            return
        }
        let name = path == "/" ? "index.html" : String(path.dropFirst())
        let file = directory.appendingPathComponent(name).standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(directory.path + "/"), let bytes = try? Data(contentsOf:file,options:.mappedIfSafe) else {
            reply(connection,404);return
        }
        let mime = ["js":"text/javascript","mjs":"text/javascript","css":"text/css","html":"text/html; charset=utf-8","svg":"image/svg+xml","woff2":"font/woff2","wasm":"application/wasm"][file.pathExtension] ?? UTType(filenameExtension:file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        reply(connection,200,bytes,mime)
    }

    private func reply(_ connection:NWConnection,_ code:Int,_ data:Data=Data(),_ mime:String="text/plain",stale: Bool = false) {
        let extra = stale ? "X-Happo-Stale: true\r\n" : ""
        var response = Data("HTTP/1.1 \(code) \(code == 200 ? "OK" : "Error")\r\nContent-Type: \(mime)\r\nContent-Length: \(data.count)\r\n\(extra)Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n".utf8)
        response.append(data)
        connection.send(content:response, completion:.contentProcessed{ _ in connection.cancel() })
    }
}
