// The browser returns a short-lived code. Only the originating Mac has the exchange verifier.
import Foundation
import Network

struct WorkspaceReturnError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@MainActor
final class WorkspaceLoopback {
    typealias Reply = (code: String, port: Int)
    private var listener: NWListener?
    private var finish: CheckedContinuation<Reply, Error>?
    private var deadline: DispatchWorkItem?
    private var clients = [ObjectIdentifier: NWConnection]()
    private var accepted = false

    func wait(state: String, timeout: TimeInterval = 180, open: @escaping (Int) -> Bool) async throws -> Reply {
        guard finish == nil else { throw WorkspaceReturnError(message: "A sign-in is already open.") }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        let server = try NWListener(using: parameters)
        listener = server
        accepted = false
        return try await withCheckedThrowingContinuation { continuation in
            finish = continuation
            server.stateUpdateHandler = { [weak self, weak server] status in
                MainActor.assumeIsolated {
                    guard let self, let server, self.listener === server else { return }
                    switch status {
                    case .ready:
                        guard let port = server.port, port.rawValue >= 1024, open(Int(port.rawValue)) else {
                            self.cancel("Could not open the workspace in your browser.")
                            return
                        }
                    case .failed: self.cancel("Could not start this Mac’s sign-in listener.")
                    default: break
                    }
                }
            }
            server.newConnectionHandler = { [weak self, weak server] client in
                MainActor.assumeIsolated {
                    guard let self, let server, self.listener === server, !self.accepted,
                          self.clients.count < 8, let port = server.port else { client.cancel(); return }
                    self.clients[ObjectIdentifier(client)] = client
                    client.start(queue: .main)
                    self.read(client, buffer: Data(), port: Int(port.rawValue), state: state)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self, weak client] in
                        if let client { self?.close(client) }
                    }
                }
            }
            let timer = DispatchWorkItem { [weak self] in self?.cancel("Sign-in expired. Choose Connect this Mac to try again.") }
            deadline = timer
            DispatchQueue.main.asyncAfter(deadline: .now() + timeout, execute: timer)
            server.start(queue: .main)
        }
    }

    func cancel(_ message: String = "Sign-in was cancelled.") {
        complete(.failure(WorkspaceReturnError(message: message)))
    }

    private func complete(_ result: Result<Reply, Error>) {
        guard let waiting = finish else { return }
        finish = nil
        deadline?.cancel()
        deadline = nil
        listener?.cancel()
        listener = nil
        for client in clients.values { client.cancel() }
        clients.removeAll()
        waiting.resume(with: result)
    }

    private func close(_ client: NWConnection) {
        clients.removeValue(forKey: ObjectIdentifier(client))
        client.cancel()
    }

    private func read(_ client: NWConnection, buffer: Data, port: Int, state: String) {
        client.receive(minimumIncompleteLength: 1, maximumLength: 8192 - buffer.count) { [weak self] bytes, _, ended, error in
            MainActor.assumeIsolated {
                guard let self, self.clients[ObjectIdentifier(client)] != nil else { return }
                var data = buffer
                if let bytes { data.append(bytes) }
                let separator = Data([13, 10, 13, 10])
                if let end = data.range(of: separator),
                   let header = String(data: data[..<end.lowerBound], encoding: .utf8) {
                    self.respond(client, header: header, port: port, state: state)
                } else if ended || error != nil || data.count >= 8192 { self.close(client) }
                else { self.read(client, buffer: data, port: port, state: state) }
            }
        }
    }

    private func respond(_ client: NWConnection, header: String, port: Int, state: String) {
        let lines = header.components(separatedBy: "\r\n")
        let request = lines[0].split(separator: " ")
        let hosts = lines.dropFirst().compactMap { line -> String? in
            let field = line.split(separator: ":", maxSplits: 1)
            guard field.count == 2, field[0].lowercased() == "host" else { return nil }
            return field[1].trimmingCharacters(in: .whitespaces)
        }
        var result: Result<Reply, Error>?
        if !accepted, hosts == ["127.0.0.1:\(port)"], request.count == 3, request[0] == "GET",
           request[1].hasPrefix("/dialogue/callback?"), let url = URLComponents(string: String(request[1])),
           url.path == "/dialogue/callback", url.fragment == nil, let fields = url.queryItems,
           fields.count == 2, fields.contains(URLQueryItem(name: "state", value: state)) {
            if let code = fields.first(where: { $0.name == "code" })?.value, code.utf8.count == 43,
               code.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil {
                result = .success((code, port))
            } else if fields.contains(URLQueryItem(name: "error", value: "cancelled")) {
                result = .failure(WorkspaceReturnError(message: "Sign-in was cancelled."))
            }
        }
        if result != nil { accepted = true }
        let status = result == nil ? "400 Bad Request" : "200 OK"
        let body = result == nil ? "This sign-in link is invalid. Return to Dialogue." : "Return to Dialogue. You can close this browser tab."
        let headers = ["HTTP/1.1 " + status, "Content-Type: text/plain; charset=utf-8",
                       "Content-Length: \(body.utf8.count)", "Cache-Control: no-store", "Referrer-Policy: no-referrer",
                       "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'", "X-Content-Type-Options: nosniff",
                       "Connection: close", "", body]
        client.send(content: Data(headers.joined(separator: "\r\n").utf8), completion: .contentProcessed { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.clients[ObjectIdentifier(client)] != nil else { return }
                self.close(client)
                if let result { self.complete(result) }
            }
        })
    }
}
