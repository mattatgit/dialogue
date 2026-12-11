#if DIALOGUE_WORKSPACE_PILOT
import AppKit
import AuthenticationServices
import CryptoKit
import Security

struct PilotWorkspace: Decodable {
    let id: String
    let name: String
    let role: String
    let memberCount: Int
}
struct WorkspaceAccount: Decodable {
    let workspace: PilotWorkspace
    let homeWorkspace: String
    let needsRecoveryCode: Bool
    let id: String
    let name: String
}

private enum WorkspaceIssue: LocalizedError {
    case message(String)
    var errorDescription: String? { if case .message(let text) = self { return text }; return nil }
}

private final class WorkspaceNetwork: NSObject, URLSessionTaskDelegate {
    // Bearer credentials and proof keys are only sent to the configured workspace service.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@MainActor
final class WorkspaceSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let host = "workspace-test.idealogue.studio"
    static let origin = URL(string:"https://" + host)!
    private let window: NSWindow
    private var authentication: ASWebAuthenticationSession?
    private let store = WorkspaceSessionStore(service: "studio.idealogue.Dialogue.WorkspacePilot.session", account: WorkspaceSignIn.host)
    private let network = URLSession(configuration:.ephemeral,delegate:WorkspaceNetwork(),delegateQueue:nil)
    #if DIALOGUE_WORKSPACE_LOOPBACK
    private let loopback = WorkspaceLoopback()
    #endif
    init(_ window: NSWindow) { self.window = window }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { window }
    func cancel() {
        #if DIALOGUE_WORKSPACE_LOOPBACK
        loopback.cancel()
        #else
        authentication?.cancel()
        #endif
    }
    private func request(_ path: String, body: [String:Any]? = nil, token: String? = nil) async throws -> (Data,Int) {
        var req = URLRequest(url:Self.origin.appendingPathComponent(path))
        req.timeoutInterval = 15
        if let body {req.httpMethod="POST"; req.setValue("application/json",forHTTPHeaderField:"Content-Type");req.httpBody=try JSONSerialization.data(withJSONObject:body)}
        if let token {req.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")}
        let (data,response) = try await network.data(for:req)
        guard let http = response as? HTTPURLResponse else {throw WorkspaceIssue.message("Could not reach the pilot workspace.")}
        return (data,http.statusCode)
    }
    private func profile(_ token: String) async throws -> WorkspaceAccount? {
        let (data,status) = try await request("api/account",token:token)
        if status == 401 { return nil }
        guard status == 200 else {throw WorkspaceIssue.message("The pilot workspace is unavailable. Your local files are still on this Mac.")}
        struct Access: Decodable { let workspace: PilotWorkspace?; let needsRecoveryCode: Bool }
        let access=try JSONDecoder().decode(Access.self,from:data)
        guard access.workspace != nil, !access.needsRecoveryCode else {
            _ = try await request("api/logout",body:[:],token:token)
            return nil
        }
        guard let account = try? JSONDecoder().decode(WorkspaceAccount.self,from:data) else {
            throw WorkspaceIssue.message("This Mac has no confirmed workspace. Open the current pilot service and check your membership, then retry.")
        }
        guard !account.needsRecoveryCode,
              [account.id, account.homeWorkspace, account.workspace.id].allSatisfy({ $0.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil }) else {throw WorkspaceIssue.message("The service returned an invalid account.")}
        return account
    }
    func existing() async throws -> WorkspaceAccount? {
        guard let token = try store.saved() else {return nil}
        let account = try await profile(token)
        if account == nil {try store.clear()}
        return account
    }
    func signOut() async throws {
        if let token = try store.saved() {
            let (_,status) = try await request("api/logout",body:[:],token:token)
            guard status == 200 || status == 401 else {throw WorkspaceIssue.message("Could not revoke the device session. Try again when connected.")}
        }
        try store.clear()
    }
    private static func secret() throws -> String {
        var bytes=[UInt8](repeating:0,count:32)
        guard SecRandomCopyBytes(kSecRandomDefault,32,&bytes)==errSecSuccess else {throw WorkspaceIssue.message("Could not start secure sign-in.")}
        return base64url(Data(bytes))
    }
    private static func base64url(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
    }

    func signIn(invitation: String? = nil, expectedUser: String? = nil) async throws -> WorkspaceAccount {
        guard authentication == nil else {throw WorkspaceIssue.message("Finish the open sign-in window first.")}
        let state=try Self.secret(), verifier=try Self.secret()
        let proof=Self.base64url(Data(SHA256.hash(data:Data(verifier.utf8))))
        var start=URLComponents(url:Self.origin.appendingPathComponent("connect"),resolvingAgainstBaseURL:false)!
        start.queryItems=[URLQueryItem(name:"challenge",value:proof),URLQueryItem(name:"state",value:state)]
        start.fragment=invitation
        var exchange: [String:Any] = ["state":state,"verifier":verifier]
        #if DIALOGUE_WORKSPACE_LOOPBACK
        let reply = try await loopback.wait(state: state) { port in
            start.queryItems?.append(URLQueryItem(name:"port",value:String(port)))
            return NSWorkspace.shared.open(start.url!)
        }
        exchange["code"] = reply.code
        exchange["port"] = reply.port
        #else
        defer { authentication=nil }
        let returned: URL = try await withCheckedThrowingContinuation { continuation in
            let session=ASWebAuthenticationSession(url:start.url!,callback:.https(host:Self.host,path:"/connected")) { url,error in
                if let url {continuation.resume(returning:url)} else {continuation.resume(throwing:error ?? WorkspaceIssue.message("Sign-in was cancelled."))}
            }
            authentication=session
            session.presentationContextProvider=self
            if !session.start() {continuation.resume(throwing:WorkspaceIssue.message("The browser could not open Dialogue sign-in."))}
        }
        guard returned.scheme=="https",returned.host==Self.host,returned.port==nil,returned.path=="/connected",let fragment=returned.fragment else {
            throw WorkspaceIssue.message("Unexpected sign-in response.")
        }
        var fields=URLComponents();fields.percentEncodedQuery=fragment
        let values=fields.queryItems ?? []
        let codes=values.filter{$0.name=="code"}
        guard values.filter({$0.name=="state"}).map({$0.value}) == [state], codes.count==1, let code=codes[0].value else {
            throw WorkspaceIssue.message("That sign-in belongs to another request.")
        }
        exchange["code"] = code
        #endif
        let (data,status)=try await request("api/app/exchange",body:exchange)
        struct Exchange: Decodable {let token:String}
        guard status==200 else {throw WorkspaceIssue.message("Sign-in expired. Try again.")}
        let raw=try JSONDecoder().decode(Exchange.self,from:data).token
        guard let account=try await profile(raw) else {throw WorkspaceIssue.message("The device session was revoked.")}
        if let expectedUser, account.id != expectedUser {
            _ = try await request("api/logout",body:[:],token:raw)
            throw WorkspaceIssue.message("Sign out of the current workspace before switching accounts.")
        }
        let previous = try store.saved()
        do { try store.save(raw) }
        catch {
            _ = try? await request("api/logout",body:[:],token:raw)
            throw error
        }
        if let previous, previous != raw { _ = try? await request("api/logout",body:[:],token:previous) }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        return account
    }
}
#endif
