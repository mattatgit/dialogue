import AppKit
import WebKit
import UniformTypeIdentifiers

// This strip occupies only the empty middle of the web header. All content controls stay in WebKit.
@MainActor
private final class HeaderDragArea: NSView {
    override func mouseDown(with event: NSEvent) {
        if event.clickCount == 2 { window?.performZoom(nil) }
        else { window?.performDrag(with:event) }
    }
}

@MainActor
final class DialogueApp: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    private var window: NSWindow!
    private var view: WKWebView!
    private var systemButtonCentres: [NSPoint] = []
    private var systemTitlebar = false
    private let buttonKinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
    private var backend: Process?
    private var input = Pipe()
    private var handshake = Pipe()
    private var handshakeData = Data()
    private var figmaConfigured = false
    private var figmaStatus = ""
    private var figmaStore: WorkspaceSessionStore {
        #if DIALOGUE_WORKSPACE_PILOT
        let account = workspaceAccount!.id // The backend starts only after workspace sign-in.
        #else
        let account = "local"
        #endif
        return WorkspaceSessionStore(service: bundle.bundleIdentifier! + ".figma", account: account)
    }
    private var origin: URL?
    private var stopping = false
    private var quitting = false
    private var waiters: [(Bool) -> Void] = []
    private var updater: UpdateDriver?
    private var startupTimeout: Timer?
    private let bundle = Bundle.main
    private var version: String { bundle.object(forInfoDictionaryKey:"CFBundleShortVersionString") as! String }
    private var buildNumber: String { bundle.object(forInfoDictionaryKey:"CFBundleVersion") as? String ?? "" }
    #if DIALOGUE_WORKSPACE_PILOT
    private let workspaceWorld = WKContentWorld.world(name:"DialogueWorkspaceSettings")
    private var entryURL:URL { bundle.resourceURL!.appendingPathComponent("WorkspaceEntry/workspace-entry.html").resolvingSymlinksInPath().standardizedFileURL }
    private func isEntry(_ url:URL?)->Bool {
        guard let url, url.isFileURL, (url.host ?? "").isEmpty, url.query==nil else {return false}
        return url.standardizedFileURL.resolvingSymlinksInPath().path==entryURL.path
    }
    private var workspaceLogin: WorkspaceSignIn?
    private var workspaceAccount: WorkspaceAccount?
    private var connectFromBrowser = false
    private var pendingBrowserJoin: (id:String, form:Bool)?
    private var pendingInvitation: String?
    private var signingIn = false
    private let workspaceStatus = NSTextField(wrappingLabelWithString: "Connecting to your workspace…")
    #endif
    #if DIALOGUE_WORKSPACE_PILOT
    private var pilotBase: URL {
        return FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
            .appendingPathComponent("Dialogue Workspace Pilot",isDirectory:true)
    }
    #endif
    private var support: URL {
        #if DIALOGUE_WORKSPACE_PILOT
        if let account = workspaceAccount {
            let original=pilotBase.appendingPathComponent(account.id,isDirectory:true)
            if account.workspace.id == account.homeWorkspace { return original }
            return original.appendingPathComponent("workspaces",isDirectory:true).appendingPathComponent(account.workspace.id,isDirectory:true)
        }
        return pilotBase
        #else
        #if DIALOGUE_ACCEPTANCE
        if let dir = bundle.object(forInfoDictionaryKey:"DialogueAcceptanceRoot") as? String { return URL(fileURLWithPath:dir,isDirectory:true) }
        #endif
        return FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
            .appendingPathComponent(bundle.object(forInfoDictionaryKey:"DialogueProfileName") as! String,isDirectory:true)
        #endif
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        installMenus()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        #if DIALOGUE_ACCEPTANCE
        observeAcceptancePreview(config)
        #endif
        #if DIALOGUE_WORKSPACE_PILOT
        config.userContentController.addScriptMessageHandler(self,contentWorld:workspaceWorld,name:"workspacePilot")
        #endif
        view = WKWebView(frame:.zero,configuration:config)
        view.navigationDelegate = self
        view.uiDelegate = self
        window = NSWindow(contentRect:NSRect(x:0,y:0,width:1280,height:840),
                          styleMask:[.titled,.closable,.resizable,.miniaturizable,.fullSizeContentView],backing:.buffered,defer:false)
        window.title = "Dialogue"
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none
        window.backgroundColor = NSColor(srgbRed:0.973,green:0.973,blue:0.973,alpha:1)
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.minSize = NSSize(width:780,height:540)
        window.isReleasedWhenClosed = false
        let content = NSView()
        window.contentView = content
        view.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(view)
        let dragArea = HeaderDragArea()
        dragArea.setAccessibilityElement(false)
        dragArea.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(dragArea)
        NSLayoutConstraint.activate([
            view.leadingAnchor.constraint(equalTo:content.leadingAnchor), view.trailingAnchor.constraint(equalTo:content.trailingAnchor),
            view.topAnchor.constraint(equalTo:content.topAnchor), view.bottomAnchor.constraint(equalTo:content.bottomAnchor),
            dragArea.leadingAnchor.constraint(equalTo:content.leadingAnchor,constant:104),
            dragArea.trailingAnchor.constraint(equalTo:content.trailingAnchor,constant:-192),
            dragArea.topAnchor.constraint(equalTo:content.topAnchor), dragArea.heightAnchor.constraint(equalToConstant:56)
        ])
        window.delegate = self
        if !window.setFrameUsingName("Dialogue Main") { window.center() }
        window.setFrameAutosaveName("Dialogue Main")
        if let visible = (window.screen ?? NSScreen.main)?.visibleFrame {
            var rect = window.frame
            rect.size.width = min(rect.width,visible.width)
            rect.size.height = min(rect.height,visible.height)
            rect.origin.x = max(visible.minX,min(rect.minX,visible.maxX-rect.width))
            rect.origin.y = max(visible.minY,min(rect.minY,visible.maxY-rect.height))
            window.setFrame(rect,display:false)
        }
        window.makeKeyAndOrderFront(nil)
        systemButtonCentres = buttonKinds.compactMap { kind in
            window.standardWindowButton(kind).map { button in
                let rect = content.convert(button.bounds, from:button)
                return NSPoint(x:rect.midX, y:content.bounds.maxY - rect.midY)
            }
        }
        positionWindowButtons()
        NSApp.activate(ignoringOtherApps:true)
        #if DIALOGUE_WORKSPACE_PILOT
        workspaceStatus.translatesAutoresizingMaskIntoConstraints = false
        workspaceStatus.alignment = .center
        content.addSubview(workspaceStatus)
        NSLayoutConstraint.activate([workspaceStatus.centerXAnchor.constraint(equalTo:content.centerXAnchor),
                                     workspaceStatus.centerYAnchor.constraint(equalTo:content.centerYAnchor),
                                     workspaceStatus.widthAnchor.constraint(lessThanOrEqualToConstant:440)])
        installWorkspaceRelay(for:entryURL)
        workspaceLogin = WorkspaceSignIn(window)
        openPilotWorkspace()
        #else
        startLocalApplication()
        #endif
    }

    private func startLocalApplication() {
        do {
            try FileManager.default.createDirectory(at:support,withIntermediateDirectories:true,
                                                    attributes:[.posixPermissions:0o700])
            if updater == nil, bundle.object(forInfoDictionaryKey:"SUFeedURL") is String,
               bundle.object(forInfoDictionaryKey:"SUPublicEDKey") is String {
                #if DIALOGUE_WORKSPACE_PILOT
                let updateRoot = pilotBase
                #else
                let updateRoot = support
                #endif
                let driver = UpdateDriver(version:version,support:updateRoot)
                driver.publish = { [weak self] _ in self?.publishUpdate() }
                driver.prepare = { [weak self] callback in self?.stopBackend(callback) }
                updater = driver
                driver.start()
            }
            try startBackend()
        } catch { showFailure(error.localizedDescription) }
    }

    #if DIALOGUE_WORKSPACE_PILOT
    func application(_ application:NSApplication, open urls:[URL]) {
        guard let url=urls.first(where:{$0.scheme=="dialogue-workspace-pilot"}) else {return}
        if url.absoluteString=="dialogue-workspace-pilot://open" {connectFromBrowser=true}
        else {
            let parts=url.pathComponents
            guard url.host=="join", url.user==nil, url.password==nil, url.port==nil, url.fragment==nil, url.query==nil,
                  parts.count==3, ["form","continue"].contains(parts[1]), parts[2].utf8.count==43,
                  parts[2].range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {return}
            pendingBrowserJoin=(parts[2],parts[1]=="form")
        }
        openPilotWorkspace()
    }
    private func installWorkspaceRelay(for document:URL) {
        guard let relay=try? String(contentsOf:entryURL.deletingLastPathComponent().appendingPathComponent("workspace-relay.js"),encoding:.utf8) else {return}
        let condition = document.isFileURL ? "location.protocol==='file:' && decodeURIComponent(location.pathname)==="+jsString(document.path)
            : "location.href.split(/[?#]/)[0]==="+jsString(document.absoluteString)
        let script="if ("+condition+") {"+relay+"}"
        view.configuration.userContentController.addUserScript(WKUserScript(source:script,injectionTime:.atDocumentStart,forMainFrameOnly:true,in:workspaceWorld))
    }
    private func showWelcome(prepared:String? = nil){
        workspaceStatus.isHidden=true
        var components=URLComponents(url:entryURL,resolvingAgainstBaseURL:false)!
        if let prepared {components.fragment="join="+prepared}
        view.loadFileURL(components.url!,allowingReadAccessTo:entryURL.deletingLastPathComponent())
    }
    @objc private func openPilotWorkspace() {
        guard let login=workspaceLogin, !signingIn else {return}
        signingIn=true
        workspaceStatus.stringValue = "Checking for a saved workspace session…"
        Task {
            defer {
                signingIn=false
                if pendingBrowserJoin != nil || connectFromBrowser {DispatchQueue.main.async { self.openPilotWorkspace() }}
            }
            let join=pendingBrowserJoin
            pendingBrowserJoin=nil
            let invitation=pendingInvitation
            pendingInvitation=nil
            do {
                let account: WorkspaceAccount
                let fromBrowser=connectFromBrowser
                connectFromBrowser=false
                if let join {
                    let existing=try await login.existing()
                    if join.form && existing==nil {showWelcome(prepared:join.id);return}
                    account=try await login.signIn(expectedUser:workspaceAccount?.id ?? existing?.id,
                      flow:[URLQueryItem(name:"flow",value:"join"),URLQueryItem(name:"prepared",value:join.id)])
                } else if invitation == nil, !fromBrowser {
                    if let existing=try await login.existing() { account=existing }
                    else if workspaceAccount == nil {showWelcome();return}
                    else {throw NSError(domain:"DialogueWorkspace",code:401,userInfo:[NSLocalizedDescriptionKey:"Sign in again from workspace Settings."])}
                }
                else {
                    workspaceStatus.stringValue = "Opening your browser for sign-in. You can cancel from the Workspace menu."
                    let existing=try await login.existing()
                    account=try await login.signIn(invitation:invitation,expectedUser:workspaceAccount?.id ?? existing?.id)
                }
                try await activateWorkspace(account)
                if pendingInvitation != nil {DispatchQueue.main.async { self.openPilotWorkspace() }}
            } catch {
                if pendingInvitation == nil { pendingInvitation=invitation }
                workspaceStatus.stringValue = "Choose Workspace → Connect this Mac to sign in."
                if workspaceAccount == nil {
                    workspaceStatus.stringValue = error.localizedDescription + "\nChoose Workspace → Connect this Mac to try again."
                } else { showFailure(error.localizedDescription) }
            }
        }
    }
    private func activateWorkspace(_ account:WorkspaceAccount) async throws {
        if let old=workspaceAccount, old.workspace.id != account.workspace.id {
            view.isHidden=true
            let closed=await withCheckedContinuation { continuation in
                stopBackend { ok in continuation.resume(returning:ok) }
            }
            guard closed else {throw NSError(domain:"DialogueWorkspace",code:2,userInfo:[NSLocalizedDescriptionKey:"Reopen Dialogue to finish switching workspaces."])}
            origin=nil;backend=nil;stopping=false;handshakeData.removeAll()
            input=Pipe();handshake=Pipe();workspaceAccount=nil;view.isHidden=false
        }
        if workspaceAccount == nil {
            workspaceStatus.removeFromSuperview()
            workspaceAccount=account
            startLocalApplication()
        } else { workspaceAccount=account }
    }
    @objc private func cancelPilotSignIn() { workspaceLogin?.cancel() }
    @objc private func managePilotWorkspace() {
        guard let origin, workspaceAccount != nil else {if !signingIn {openPilotWorkspace()};return}
        if let page=view.url, isShell(page), page.path=="/settings.html" {
            view.evaluateJavaScript("if (!document.querySelector('dialog[open]')) document.getElementById('members')?.scrollIntoView()")
        } else {
            var url=URLComponents(url:origin.appendingPathComponent("settings.html"),resolvingAgainstBaseURL:false)!
            url.fragment="members"
            view.load(URLRequest(url:url.url!))
        }
        window.makeKeyAndOrderFront(nil)
    }
    @objc private func recoverPilotWorkspace() { NSWorkspace.shared.open(WorkspaceSignIn.origin.appendingPathComponent("recover")) }
    @objc private func signOutPilotWorkspace() {
        guard let login=workspaceLogin else {return}
        Task {
            do {try await login.signOut();NSApp.terminate(nil)}
            catch {showFailure(error.localizedDescription)}
        }
    }

    func application(_ application: NSApplication, continue activity: NSUserActivity,
                     restorationHandler: @escaping ([NSUserActivityRestoring]) -> Void) -> Bool {
        guard activity.activityType==NSUserActivityTypeBrowsingWeb, let url=activity.webpageURL,
              url.scheme=="https",url.host==WorkspaceSignIn.host,url.port==nil,url.user==nil,url.password==nil,
              url.path=="/invite",let value=url.fragment,value.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil else {return false}
        pendingInvitation=value
        openPilotWorkspace()
        return true
    }
    #endif

    // Keep all three original buttons in AppKit's title bar. It owns their shared
    // rollover, accessibility roles and the green button's window-management menu.
    private func positionWindowButtons(restore: Bool = false) {
        guard restore || (!systemTitlebar && !window.styleMask.contains(.fullScreen)),
              systemButtonCentres.count == buttonKinds.count,
              let content = window.contentView, let frame = content.superview else { return }
        let buttons = buttonKinds.compactMap { window.standardWindowButton($0) }
        guard buttons.count == buttonKinds.count, let first = buttons.first, let group = first.superview,
              buttons.allSatisfy({ $0.superview === group }) else { return }

        // Locate the title-bar branch beside the full-size content view without
        // depending on a particular number of AppKit wrapper views.
        var titlebar = group
        while let parent = titlebar.superview, parent !== frame { titlebar = parent }
        guard titlebar.superview === frame, titlebar !== content else { return }

        let centres = restore ? systemButtonCentres : [NSPoint(x:38,y:40),NSPoint(x:58,y:40),NSPoint(x:78,y:40)]
        let target = content.convert(NSPoint(x:centres[0].x,y:content.bounds.maxY-centres[0].y),to:frame)
        let dy = target.y - frame.convert(first.bounds,from:first).midY
        var changed = false
        if abs(dy) > 0.01 {
            titlebar.setFrameOrigin(NSPoint(x:titlebar.frame.minX,y:titlebar.frame.minY+dy))
            changed = true
        }
        for (button, centre) in zip(buttons,centres) {
            let dx = centre.x - content.convert(button.bounds,from:button).midX
            if abs(dx) > 0.01 {
                button.setFrameOrigin(NSPoint(x:button.frame.minX+dx,y:button.frame.minY))
                changed = true
            }
        }
        // AppKit recalculates the frame's group tracking rectangle at the end
        // of a resize. Moving only the title bar otherwise leaves the old one live.
        if changed && !window.inLiveResize { frame.viewDidEndLiveResize() }
    }

    func windowDidResize(_ notification: Notification) { positionWindowButtons() }
    func windowDidUpdate(_ notification: Notification) { positionWindowButtons() }
    func windowWillEnterFullScreen(_ notification: Notification) {
        systemTitlebar = true
        positionWindowButtons(restore:true)
    }
    func windowDidExitFullScreen(_ notification: Notification) {
        systemTitlebar = false
        positionWindowButtons()
    }
    func windowDidFailToEnterFullScreen(_ window: NSWindow) {
        systemTitlebar = false
        positionWindowButtons()
    }

    private func installMenus() {
        let bar = NSMenu()
        let appItem = NSMenuItem(); bar.addItem(appItem)
        let appMenu = NSMenu(); appItem.submenu = appMenu
        appMenu.addItem(withTitle:"About Dialogue",action:#selector(NSApplication.orderFrontStandardAboutPanel(_:)),keyEquivalent:"")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle:"Quit Dialogue",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let edit = NSMenuItem(); bar.addItem(edit); let edits = NSMenu(title:"Edit"); edit.submenu = edits
        for (name, action, key) in [("Undo","undo:","z"),("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")] {
            edits.addItem(withTitle:name,action:Selector(action),keyEquivalent:key)
        }
        #if DIALOGUE_WORKSPACE_PILOT
        let workspaceItem=NSMenuItem();bar.addItem(workspaceItem)
        let workspaceMenu=NSMenu(title:"Workspace");workspaceItem.submenu=workspaceMenu
        for (label,selector) in [("Connect this Mac",#selector(openPilotWorkspace)),("Cancel sign-in",#selector(cancelPilotSignIn)),("Workspace settings",#selector(managePilotWorkspace)),("Recover a passkey",#selector(recoverPilotWorkspace)),("Sign out and quit",#selector(signOutPilotWorkspace))] {
            workspaceMenu.addItem(withTitle:label,action:selector,keyEquivalent:"").target=self
        }
        #endif
        NSApp.mainMenu = bar
    }

    private func startBackend() throws {
        let resources = bundle.resourceURL!
        let app = resources.appendingPathComponent("Application")
        let log = support.appendingPathComponent("startup.log")
        // Keep one previous bounded-lifetime startup log for recovery.
        let previous = support.appendingPathComponent("previous-startup.log")
        if FileManager.default.fileExists(atPath:log.path) {
            if FileManager.default.fileExists(atPath:previous.path) { try FileManager.default.removeItem(at:previous) }
            try FileManager.default.moveItem(at:log,to:previous)
        }
        FileManager.default.createFile(atPath:log.path,contents:nil,attributes:[.posixPermissions:0o600])
        let child = Process()
        child.executableURL = resources.appendingPathComponent("Runtime/node/bin/node")
        child.arguments = [app.appendingPathComponent("mac/backend.cjs").path,support.path,version,NSFullUserName()]
        #if DIALOGUE_WORKSPACE_PILOT
        guard let account=workspaceAccount else {throw NSError(domain:"DialogueWorkspace",code:1)}
        child.arguments = [app.appendingPathComponent("mac/backend.cjs").path,support.path,version,account.name,account.workspace.name,String(account.workspace.memberCount),account.workspace.role,pilotBase.appendingPathComponent(account.id,isDirectory:true).path]
        #endif
        child.environment = ["PATH":"/usr/bin:/bin","HOME":support.appendingPathComponent("home").path,
                             "LANG":"en_US.UTF-8","TMPDIR":NSTemporaryDirectory()]
        child.currentDirectoryURL = app
        child.standardInput = input; child.standardOutput = handshake
        child.standardError = try FileHandle(forWritingTo:log)
        child.terminationHandler = { [weak self] process in
            let success = process.terminationStatus == 0
            // Deliver closure even while a system sheet is tracking events.
            RunLoop.main.perform(inModes:[.default,.modalPanel,.eventTracking,.common]) {
                MainActor.assumeIsolated { self?.backendExited(success) }
            }
            CFRunLoopWakeUp(CFRunLoopGetMain())
        }
        handshake.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty {handle.readabilityHandler = nil}
            DispatchQueue.main.async { self?.consumeHandshake(data) }
        }
        try child.run()
        backend = child
        startupTimeout = Timer.scheduledTimer(withTimeInterval:40,repeats:false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.origin == nil else {return}
                self.showFailure("The local engine did not become ready. See the startup log.")
                self.stopBackend { _ in }
            }
        }
    }

    private func consumeHandshake(_ data: Data) {
        guard !data.isEmpty, origin == nil, !stopping else {return}
        handshakeData.append(data)
        guard handshakeData.count < 4096 else {stopBackend { _ in }; showFailure("Invalid startup response."); return}
        guard handshakeData.contains(10) else {return}
        struct Ready: Decodable { let origin, cookie, version: String }
        guard let ready = try? JSONDecoder().decode(Ready.self,from:handshakeData), ready.version == version,
              let url = URL(string:ready.origin), url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
              ready.cookie.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,
              let cookie = HTTPCookie(properties:[.name:"dialogue-session", .value:ready.cookie,.domain:"127.0.0.1",
                    .path:"/",.init("HttpOnly"):"TRUE",.sameSitePolicy:"Strict"]) else {
            showFailure("The local engine returned an invalid session."); stopBackend { _ in }; return
        }
        handshakeData.removeAll(); handshake.fileHandleForReading.readabilityHandler = nil
        startupTimeout?.invalidate()
        origin = url
        #if DIALOGUE_WORKSPACE_PILOT
        installWorkspaceRelay(for:url.appendingPathComponent("settings.html"))
        #endif
        do { try supplyFigmaToken(figmaStore.saved() ?? "") }
        catch { figmaStatus = "Keychain could not supply your Figma token. Open Settings to reconnect." }
        // Presentation data is injected only into the application main frame.
        let js = "if(location.origin === " + jsString(ready.origin) + "){window.dialogueAppVersion=" + jsString(version) + ";window.dialogueAppBuild=" + jsString(buildNumber) + ";window.dialogueUpdateEnabled=" + (updater == nil ? "false" : "true") + ";}"
        view.configuration.userContentController.addUserScript(WKUserScript(source:js,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        view.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
            self?.view.load(URLRequest(url:url.appendingPathComponent("projects.html")))
        }
    }

    // Send credentials only over the process's existing private control pipe.
    private func supplyFigmaToken(_ token: String) throws {
        var message = try JSONEncoder().encode(["figmaToken": token])
        message.append(10)
        try input.fileHandleForWriting.write(contentsOf: message)
        figmaConfigured = !token.isEmpty
        figmaStatus = ""
    }

    private func publishFigmaStatus() {
        guard let page = view.url, isShell(page), page.path == "/settings.html" else { return }
        let state = figmaStatus.isEmpty ? (figmaConfigured ? "Token saved on this Mac" : "Connect to read design links") : figmaStatus
        let js = "window.dialogueFigma=" + jsString(state) + ";window.dispatchEvent(new Event('dialogue:figma'));"
        view.evaluateJavaScript(js, completionHandler:nil)
    }

    private func manageFigma() {
        guard window.attachedSheet == nil else { return }
        let sheet = NSAlert()
        sheet.messageText = "Figma on this Mac"
        sheet.informativeText = "Paste a Figma personal access token with File content (read) permission. Dialogue saves it in your Mac Keychain."
        let field = NSSecureTextField(frame: NSRect(x:0,y:0,width:340,height:26))
        field.placeholderString = "Figma access token"
        field.setAccessibilityLabel("Figma access token")
        sheet.accessoryView = field
        sheet.window.initialFirstResponder = field
        sheet.addButton(withTitle:"Save token")
        sheet.addButton(withTitle:"Cancel")
        if figmaConfigured { sheet.addButton(withTitle:"Disconnect") }
        sheet.beginSheetModal(for:window) { response in
            defer { field.stringValue = ""; self.publishFigmaStatus() }
            do {
                if response == .alertFirstButtonReturn {
                    let token = field.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
                    guard (1...2048).contains(token.utf8.count), token.utf8.allSatisfy({ (33...126).contains($0) }) else {
                        self.figmaStatus = "Enter a valid Figma access token."
                        return
                    }
                    try self.figmaStore.save(token)
                    try self.supplyFigmaToken(token)
                } else if response == .alertThirdButtonReturn {
                    try self.figmaStore.clear()
                    try self.supplyFigmaToken("")
                }
            } catch { self.figmaStatus = "Could not update the Figma connection. Check Keychain access and try again." }
        }
    }

    private func jsString(_ s: String) -> String {
        String(decoding:try! JSONEncoder().encode(s),as:UTF8.self)
    }

    private func publishUpdate() {
        guard let url = view.url, isShell(url), let state = updater?.state,
              let data = try? JSONSerialization.data(withJSONObject:state) else {return}
        let code = "window.dialogueUpdate=" + String(decoding:data,as:UTF8.self) + ";window.dispatchEvent(new Event('dialogue:update'));"
        view.evaluateJavaScript(code, completionHandler:nil)
    }
    private func isShell(_ url: URL) -> Bool {
        guard let origin else {return false}
        return url.scheme == origin.scheme && url.host == origin.host && url.port == origin.port && url.user == nil && url.password == nil
    }
    private func trusted(_ frame: WKFrameInfo) -> Bool {
        guard let origin else {return false}
        return frame.isMainFrame && frame.securityOrigin.protocol == origin.scheme &&
          frame.securityOrigin.host == origin.host && frame.securityOrigin.port == origin.port
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else {decisionHandler(.cancel);return}
        if url.scheme == "dialogue-app" {
            if trusted(action.sourceFrame), action.targetFrame?.isMainFrame == true, url.absoluteString == "dialogue-app://update" {
                if webView.url?.path == "/settings.html" { updater?.action() }
            }
            if trusted(action.sourceFrame), action.targetFrame?.isMainFrame == true,
               action.navigationType == .linkActivated, let page = webView.url, isShell(page),
               page.path == "/settings.html", url.absoluteString == "dialogue-app://figma" {
                manageFigma()
            }
            decisionHandler(.cancel); return
        }
        if let frame = action.targetFrame, frame.isMainFrame {
            #if DIALOGUE_WORKSPACE_PILOT
            if origin==nil, workspaceAccount==nil, isEntry(url), action.sourceFrame.isMainFrame {decisionHandler(.allow);return}
            #endif
            decisionHandler(isShell(url) && action.sourceFrame.isMainFrame ? .allow : .cancel);return
        }
        if action.targetFrame == nil {
            if trusted(action.sourceFrame), url.scheme == "https", url.host != nil, url.user == nil, url.password == nil {
                NSWorkspace.shared.open(url)
            }
            decisionHandler(.cancel);return
        }
        // Subframes never navigate into a privileged page or a local file.
        let allowed = url.absoluteString == "about:blank" || url.scheme == "https" ||
            (url.scheme == "http" && url.host?.hasSuffix(".preview.localhost") == true && url.port == origin?.port)
        decisionHandler(allowed ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard trusted(frame), let page = webView.url, isShell(page), !parameters.allowsDirectories,
              window.attachedSheet == nil else { completionHandler(nil); return }
        let panel = NSOpenPanel()
        switch page.path {
        case "/settings.html":
            panel.allowedContentTypes = [.png, .jpeg, .webP]
        case "/workspace.html":
            let extensions = ["txt","md","json","csv","html","css","js","mjs","ts","tsx","jsx","yaml","yml","svg","png","jpg","jpeg","webp"]
            panel.allowedContentTypes = extensions.compactMap { UTType(filenameExtension:$0) }
        default:
            completionHandler(nil); return
        }
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = page.path == "/workspace.html" && parameters.allowsMultipleSelection
        panel.beginSheetModal(for:window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView:WKWebView,createWebViewWith configuration:WKWebViewConfiguration,
                 for action:WKNavigationAction,windowFeatures:WKWindowFeatures) -> WKWebView? {
        if action.targetFrame == nil, trusted(action.sourceFrame), let url=action.request.url,
           url.scheme == "https", url.host != nil, url.user == nil, url.password == nil {
            NSWorkspace.shared.open(url)
        }
        return nil
    }
    func webView(_ webView:WKWebView,didFinish navigation:WKNavigation!) {
        publishUpdate()
        publishFigmaStatus()
        #if DIALOGUE_ACCEPTANCE
        if let origin { runAcceptance(view:webView,origin:origin,support:support,version:version) }
        #endif
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView) {
        if let origin, !stopping {webView.load(URLRequest(url:origin.appendingPathComponent("projects.html")))}
    }
    private func showFailure(_ message:String) {
        let alert = NSAlert(); alert.messageText = "Dialogue could not start"; alert.informativeText = message
        alert.addButton(withTitle:"OK")
        if window.attachedSheet == nil {alert.beginSheetModal(for:window)}
    }
    private func stopBackend(_ callback:@escaping (Bool)->Void) {
        guard let backend, backend.isRunning else {callback(self.backend?.terminationStatus == 0);return}
        waiters.append(callback)
        if stopping {return}
        stopping = true
        try? input.fileHandleForWriting.close()
    }
    private func backendExited(_ ok:Bool) {
        startupTimeout?.invalidate()
        let callbacks = waiters;waiters.removeAll()
        if !stopping { showFailure("The local engine stopped. Reopen Dialogue. Its startup log is in Application Support.") }
        for callback in callbacks {callback(ok)}
    }
    func applicationShouldTerminate(_ sender:NSApplication) -> NSApplication.TerminateReply {
        #if DIALOGUE_WORKSPACE_PILOT
        workspaceLogin?.cancel()
        #endif
        guard backend?.isRunning == true else {return .terminateNow}
        if !quitting {
            quitting = true
            // Keep the normal AppKit run loop running while launchd workers drain.
            DispatchQueue.main.async {
                self.stopBackend { ok in
                    self.quitting = false
                    if ok { sender.terminate(nil) }
                    else { self.showFailure("The local engine reported an error while closing.") }
                }
            }
        }
        return .terminateCancel
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender:NSApplication)->Bool {true}
}
#if DIALOGUE_WORKSPACE_PILOT
extension DialogueApp: WKScriptMessageHandlerWithReply {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.webView===view, message.frameInfo.isMainFrame, message.name=="workspacePilot",
              let page=view.url, let payload=message.body as? [String:String], let action=payload["action"],
              let login=workspaceLogin else {replyHandler(nil,"Unavailable here.");return}
        let entry=isEntry(page) && isEntry(message.frameInfo.request.url) && workspaceAccount==nil && origin==nil
        let settings=isShell(page) && page.path=="/settings.html" && trusted(message.frameInfo)
            && message.frameInfo.request.url?.path=="/settings.html"
        guard entry || settings else {replyHandler(nil,"Unavailable here.");return}
        Task {
            do {
                if entry && action=="previewInvite", let raw=payload["token"], raw.utf8.count==43 {
                    replyHandler(try await login.previewInvitation(raw),nil);return
                }
                if entry && action=="authenticate" {
                    guard !signingIn, let op=payload["operation"], ["register","login"].contains(op),
                          let kind=payload["kind"], ["","team","invite"].contains(kind),
                          (op=="login" || !kind.isEmpty), (payload["name"] ?? "").count<=80,
                          (payload["workspace"] ?? "").count<=80, (payload["invite"] ?? "").utf8.count<=43 else {
                        replyHandler(nil,"Finish the current sign-in or check the workspace details.");return
                    }
                    var flow=[URLQueryItem(name:"flow",value:op),URLQueryItem(name:"kind",value:kind)]
                    for key in ["name","workspace","invite"] {if let value=payload[key],!value.isEmpty {flow.append(URLQueryItem(name:key,value:value))}}
                    if let prepared=payload["prepared"], !prepared.isEmpty {
                        guard kind=="invite",page.fragment=="join="+prepared else {replyHandler(nil,"Reopen the invitation.");return}
                        flow.append(URLQueryItem(name:"prepared",value:prepared))
                    }
                    signingIn=true;defer {signingIn=false}
                    let account=try await login.signIn(flow:flow)
                    workspaceAccount=account;workspaceStatus.removeFromSuperview()
                    replyHandler(true,nil);startLocalApplication();return
                }
                guard settings, let account=workspaceAccount else {replyHandler(nil,"Unavailable here.");return}
                if action=="select", let id=payload["id"] {
                    guard !signingIn else {replyHandler(nil,"Finish the current workspace change first.");return}
                    signingIn=true;defer {signingIn=false}
                    let next=try await login.selectWorkspace(id,account:account)
                    try await activateWorkspace(next)
                    replyHandler(true,nil);return
                }
                if action=="verify" {
                    guard !signingIn else {replyHandler(nil,"Finish the open passkey request first.");return}
                    signingIn=true;defer { signingIn=false }
                    workspaceAccount=try await login.signIn(expectedUser:account.id,expectedWorkspace:account.workspace.id,
                      flow:[URLQueryItem(name:"flow",value:"login"),URLQueryItem(name:"selected",value:account.workspace.id)])
                    replyHandler(true,nil);return
                }
                replyHandler(try await login.settingsAction(action,id:payload["id"],account:account,png:payload["png"]),nil)
            } catch {replyHandler(nil,error.localizedDescription)}
        }
    }
}
#endif

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = DialogueApp()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}
