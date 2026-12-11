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
    let workspaces: [PilotWorkspace]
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
    // A successful Keychain read unlocks this app session. Only the native host
    // holds the bearer in memory. The service still checks every protected request.
    private enum SessionCache { case unread, loaded(String?) }
    private var sessionCache: SessionCache = .unread
    private var issuedInvitation: (workspace:String, id:String, link:String)?
    private let network = URLSession(configuration:.ephemeral,delegate:WorkspaceNetwork(),delegateQueue:nil)
    #if DIALOGUE_WORKSPACE_LOOPBACK
    private let loopback = WorkspaceLoopback()
    #endif
    init(_ window: NSWindow) {
        self.window = window
        super.init()
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.willSleepNotification] {
            center.addObserver(self, selector:#selector(releaseUnlockedSession), name:name, object:nil)
        }
    }
    @objc private func releaseUnlockedSession() {
        sessionCache = .unread
        issuedInvitation = nil
    }
    private func sessionToken() throws -> String? {
        if case .loaded(let value) = sessionCache { return value }
        let value = try store.saved()
        sessionCache = .loaded(value)
        return value
    }
    private func discardSession(_ token:String) throws {
        // An older request may finish after a replacement session has been saved.
        guard case .loaded(let current) = sessionCache, current == token else {return}
        sessionCache = .loaded(nil)
        issuedInvitation = nil
        try store.clear()
    }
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
        if path=="api/invite/preview" {req.setValue(Self.origin.absoluteString,forHTTPHeaderField:"Origin")}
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
        guard let token = try sessionToken() else {return nil}
        let account = try await profile(token)
        if account == nil {try discardSession(token)}
        return account
    }
    func signOut() async throws {
        if let token = try sessionToken() {
            let (_,status) = try await request("api/logout",body:[:],token:token)
            guard status == 200 || status == 401 else {throw WorkspaceIssue.message("Could not revoke the device session. Try again when connected.")}
            try discardSession(token)
        }
    }
    private static func secret() throws -> String {
        var bytes=[UInt8](repeating:0,count:32)
        guard SecRandomCopyBytes(kSecRandomDefault,32,&bytes)==errSecSuccess else {throw WorkspaceIssue.message("Could not start secure sign-in.")}
        return base64url(Data(bytes))
    }
    private static func base64url(_ bytes: Data) -> String {
        bytes.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
    }

    private func workspaceJSON(_ route: String, body: [String:Any]?, token: String?) async throws -> Any {
        let (data,status)=try await request("api/"+route,body:body,token:token)
        let value=try JSONSerialization.jsonObject(with:data)
        guard status==200 else {
            if status==401 {
                if let token {try discardSession(token)}
                throw WorkspaceIssue.message("This device session has ended. Sign in again to manage the workspace.")
            }
            let message=(value as? [String:Any])?["error"] as? String
            throw WorkspaceIssue.message(message ?? "The workspace service could not complete this action.")
        }
        return value
    }

    func previewInvitation(_ token:String) async throws -> Any {
        try await workspaceJSON("invite/preview",body:["token":token],token:nil)
    }

    func selectWorkspace(_ id:String, account:WorkspaceAccount) async throws -> WorkspaceAccount {
        guard account.workspaces.contains(where:{$0.id==id}), let token=try sessionToken() else {throw WorkspaceIssue.message("Select a workspace you belong to.")}
        _ = try await workspaceJSON("workspace/select",body:["workspace":id],token:token)
        guard let selected=try await profile(token), selected.id==account.id, selected.workspace.id==id else {
            throw WorkspaceIssue.message("Reopen Dialogue to confirm workspace access.")
        }
        issuedInvitation=nil
        return selected
    }

    // No browser-provided service URL, workspace or session credential is accepted.
    func settingsAction(_ action:String, id:String?, account:WorkspaceAccount, png:String? = nil) async throws -> Any {
        guard let token=try sessionToken() else {throw WorkspaceIssue.message("Sign in again to manage the workspace.")}
        let space=account.workspace.id, body=["workspace":space]
        switch action {
        case "workspaces":
            return account.workspaces.map { ["id":$0.id,"name":$0.name,"selected":$0.id==space] as [String:Any] }
        case "devices":
            return try await workspaceJSON("devices",body:nil,token:token)
        case "signOutDevice":
            guard let id,id.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {throw WorkspaceIssue.message("Select a device.")}
            return try await workspaceJSON("device/revoke",body:["device":id],token:token)
        case "memberPhoto":
            guard let id, id.utf8.count==43, id.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {
                throw WorkspaceIssue.message("Choose a workspace member.")
            }
            let (image,status)=try await request("api/avatar/"+id,token:token)
            if status==401 {try discardSession(token);throw WorkspaceIssue.message("Sign in again to view workspace photos.")}
            guard status==200, image.count<=262144 else {throw WorkspaceIssue.message("The workspace photo is unavailable.")}
            return "data:image/png;base64,"+image.base64EncodedString()
        case "setPhoto", "removePhoto":
            var value:Any = NSNull()
            if action=="setPhoto" {
                guard let png, !png.isEmpty, png.utf8.count<=350000 else {throw WorkspaceIssue.message("Choose a smaller workspace photo.")}
                value=png
            }
            _ = try await workspaceJSON("avatar",body:["png":value],token:token)
            return true
        case "members":
            return try await workspaceJSON("workspace/members",body:body,token:token)
        case "invitations":
            return try await workspaceJSON("workspace/invitations",body:body,token:token)
        case "invite":
            let data=try await workspaceJSON("workspace/invite",body:body,token:token)
            guard let grant=data as? [String:Any], let id=grant["id"] as? String, let raw=grant["token"] as? String,
                  raw.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {
                throw WorkspaceIssue.message("Reload the invitation list to check whether the invitation was created.")
            }
            let link=Self.origin.appendingPathComponent("invite").absoluteString+"#"+raw
            issuedInvitation=(space,id,link)
            return ["id":id,"link":link]
        case "copyInvite":
            guard let invite=issuedInvitation, invite.workspace==space, invite.id==id else {
                throw WorkspaceIssue.message("Reopen the invitation to copy its link.")
            }
            let board=NSPasteboard.general
            board.clearContents()
            guard board.setString(invite.link,forType:.string) else {throw WorkspaceIssue.message("Copy the link from the invitation field.")}
            return true
        case "revoke", "remove":
            guard let id, id.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {throw WorkspaceIssue.message("Select a current workspace item.")}
            let result=try await workspaceJSON(action=="revoke" ? "workspace/revoke":"workspace/remove",
                body:["workspace":space, action=="revoke" ? "id":"user":id],token:token)
            if issuedInvitation?.id==id {issuedInvitation=nil}
            return result
        default: throw WorkspaceIssue.message("Unknown workspace action.")
        }
    }

    func signIn(invitation: String? = nil, expectedUser: String? = nil, expectedWorkspace: String? = nil, flow: [URLQueryItem]? = nil) async throws -> WorkspaceAccount {
        guard authentication == nil else {throw WorkspaceIssue.message("Finish the open sign-in window first.")}
        let state=try Self.secret(), verifier=try Self.secret()
        let proof=Self.base64url(Data(SHA256.hash(data:Data(verifier.utf8))))
        var start=URLComponents(url:Self.origin.appendingPathComponent("connect"),resolvingAgainstBaseURL:false)!
        start.queryItems=[URLQueryItem(name:"challenge",value:proof),URLQueryItem(name:"state",value:state)]
        if let flow {
            var fragment=URLComponents()
            fragment.queryItems=flow+(expectedUser.map { [URLQueryItem(name:"expected",value:$0)] } ?? [])
            start.percentEncodedFragment=fragment.percentEncodedQuery?.replacingOccurrences(of:"+",with:"%2B")
        } else { start.fragment=invitation }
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
        if (expectedUser != nil && account.id != expectedUser) || (expectedWorkspace != nil && account.workspace.id != expectedWorkspace) {
            _ = try await request("api/logout",body:[:],token:raw)
            throw WorkspaceIssue.message("Sign out of the current workspace before switching accounts.")
        }
        let previous: String?
        do {
            previous = try sessionToken()
            try store.save(raw)
            sessionCache = .loaded(raw)
            issuedInvitation = nil
        }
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
