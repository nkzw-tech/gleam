import CryptoKit
import SwiftUI
import WebKit

extension PreparedApp {
    private func version(_ raw:String) -> String {
        SHA256.hash(data:Data((item.key + "\n" + raw).utf8)).map {String(format:"%02x",$0)}.joined()
    }

    private func readData() async throws -> String {
        if let native {
            let saved = try await native.snapshot()
            // Only named collections of simple rows belong in a native app chat.
            guard let fields = try JSONSerialization.jsonObject(with:Data(saved.utf8)) as? [String:Any],
                  !fields.isEmpty, fields.values.allSatisfy({ $0 is [[String:Any]] })
            else { throw GleamError.invalid }
            return saved
        }
        guard let web, let raw = try await web.evaluateJavaScript("globalThis.gleamFate?.read()") as? String else { throw GleamError.invalid }
        return raw
    }

    func handle(_ job:LiveJob) async -> LiveReply {
        do {
            var raw = try await readData()
            if let change = job.change {
                guard version(raw) == job.version else {return LiveReply(id:job.id,error:"Data changed. Read it again before editing.")}
                if let native {
                    try await native.replace(change, matching:raw)
                } else if let web {
                    _ = try await web.callAsyncJavaScript("return await globalThis.gleamFate.write(expected, change)",
                        arguments:["expected":raw,"change":change],in:nil,contentWorld:.page)
                }
                raw = try await readData()
            }
            guard raw.utf8.count <= 60000 else {return LiveReply(id:job.id,error:"Data exceeds 60 KB.")}
            return LiveReply(id:job.id,version:version(raw),value:raw)
        } catch {
            return LiveReply(id:job.id,error:"This app could not read or apply the change. Check its local schema and current version.")
        }
    }
}

extension AppPool {
    func serveData(_ app:GleamItem, thread:String, api:GleamServer) async {
        var reply: LiveReply?
        var last: LiveReply?
        while !Task.isCancelled {
            do {
                let page = try await api.chat(ChatQuery(thread:thread,action:"data",app:app.id,reply:reply))
                reply = nil
                if let job = page.job, !Task.isCancelled, open.contains(app.id),
                   let running = apps[app.id], running.item.key == app.key {
                    reply = last?.id == job.id ? last : await running.handle(job)
                    last = reply
                    continue
                }
            } catch { if Task.isCancelled { return } }
            do { try await Task.sleep(for:.seconds(2)) } catch { return }
        }
    }
}
