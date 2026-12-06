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
    private var headerButtons: [NSButton] = []
    private var titlebarButtons: [NSButton] = []
    private let buttonKinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
    private var backend: Process?
    private let input = Pipe()
    private let handshake = Pipe()
    private var handshakeData = Data()
    private var origin: URL?
    private var stopping = false
    private var quitting = false
    private var waiters: [(Bool) -> Void] = []
    private var updater: UpdateDriver!
    private var startupTimeout: Timer?
    private let bundle = Bundle.main
    private var version: String { bundle.object(forInfoDictionaryKey:"CFBundleShortVersionString") as! String }
    private var support: URL {
        #if DIALOGUE_ACCEPTANCE
        if let dir = bundle.object(forInfoDictionaryKey:"DialogueAcceptanceRoot") as? String { return URL(fileURLWithPath:dir,isDirectory:true) }
        #endif
        return FileManager.default.urls(for:.applicationSupportDirectory,in:.userDomainMask)[0]
            .appendingPathComponent(bundle.object(forInfoDictionaryKey:"DialogueProfileName") as! String,isDirectory:true)
    }

    func applicationDidFinishLaunching(_ note: Notification) {
        installMenus()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = true
        #if DIALOGUE_ACCEPTANCE
        observeAcceptancePreview(config)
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
        installHeaderButtons(in:content)
        NSApp.activate(ignoringOtherApps:true)
        do {
            try FileManager.default.createDirectory(at:support,withIntermediateDirectories:true,
                                                    attributes:[.posixPermissions:0o700])
            updater = UpdateDriver(version:version,support:support)
            updater.publish = { [weak self] _ in self?.publishUpdate() }
            updater.prepare = { [weak self] callback in self?.stopBackend(callback) }
            try startBackend()
        } catch { showFailure(error.localizedDescription) }
    }

    // Ask AppKit for the actual window controls. Their cells, actions, symbols
    // and native sizes belong to AppKit. Only their windowed positions change.
    private func installHeaderButtons(in content: NSView) {
        let originals = buttonKinds.compactMap { window.standardWindowButton($0) }
        let buttons = buttonKinds.compactMap { NSWindow.standardWindowButton($0, for:window.styleMask) }
        guard originals.count == buttonKinds.count && buttons.count == originals.count else { return }
        titlebarButtons = originals
        headerButtons = buttons
        for (index, button) in buttons.enumerated() {
            let size = button.frame.size
            button.target = window
            button.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(button)
            NSLayoutConstraint.activate([
                button.centerXAnchor.constraint(equalTo:content.leadingAnchor, constant:38 + CGFloat(index) * 20),
                button.centerYAnchor.constraint(equalTo:content.topAnchor, constant:40),
                button.widthAnchor.constraint(equalToConstant:size.width),
                button.heightAnchor.constraint(equalToConstant:size.height)
            ])
        }
        showSystemTitlebarButtons(false)
    }

    private func showSystemTitlebarButtons(_ show: Bool) {
        guard !headerButtons.isEmpty else { return }
        for (original, button) in zip(titlebarButtons, headerButtons) {
            original.isHidden = !show
            button.isHidden = show
        }
    }

    func windowWillEnterFullScreen(_ notification: Notification) { showSystemTitlebarButtons(true) }
    func windowDidExitFullScreen(_ notification: Notification) { showSystemTitlebarButtons(false) }
    func windowDidFailToEnterFullScreen(_ window: NSWindow) { showSystemTitlebarButtons(false) }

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
        // Main-frame presentation only. There is no native script-message handler.
        let js = "if(location.origin === " + jsString(ready.origin) + "){window.dialogueAppVersion=" + jsString(version) + ";}"
        view.configuration.userContentController.addUserScript(WKUserScript(source:js,injectionTime:.atDocumentStart,forMainFrameOnly:true))
        view.configuration.websiteDataStore.httpCookieStore.setCookie(cookie) { [weak self] in
            self?.view.load(URLRequest(url:url.appendingPathComponent("projects.html")))
        }
        updater.start()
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
                updater.action()
            }
            decisionHandler(.cancel); return
        }
        if let frame = action.targetFrame, frame.isMainFrame {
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
MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = DialogueApp()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    withExtendedLifetime(delegate) { app.run() }
}
