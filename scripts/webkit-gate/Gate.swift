import AppKit
import WebKit

// Disposable test host. It installs no message handlers or injected scripts.
@MainActor final class Probe: NSObject, WKNavigationDelegate, WKUIDelegate, NSWindowDelegate {
    var external: URL?
    var shellOrigin: URL?
    var openedExternal = false
    var fixtureBrowser: URL?
    var browserProcess: Process?
    var presentation: String?

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        let frame = navigationAction.sourceFrame
        if let allowed=external, let origin=shellOrigin, !openedExternal,
           frame.isMainFrame, frame.securityOrigin.protocol == origin.scheme,
           frame.securityOrigin.host == origin.host, frame.securityOrigin.port == origin.port,
           navigationAction.targetFrame == nil, navigationAction.request.url == allowed {
            if let executable=fixtureBrowser {
                let process=Process()
                process.executableURL=executable
                process.arguments=["--headless","--disable-gpu","--no-first-run","--user-data-dir="+output.appendingPathComponent("browser-profile").path,allowed.absoluteString]
                process.standardOutput=FileHandle.nullDevice
                process.standardError=FileHandle.nullDevice
                do {try process.run();browserProcess=process;openedExternal=true} catch {openedExternal=false}
            } else {
                openedExternal = NSWorkspace.shared.open(allowed)
            }
        }
        return nil
    }
    let view: WKWebView
    let window: NSWindow
    let output: URL
    var pending: CheckedContinuation<String, Never>?
    var serial = 0

    init(output: URL) {
        self.output = output
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 880), configuration: config)
        window = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        super.init()
        view.navigationDelegate = self
        view.uiDelegate = self
        window.title = "Dialogue · disposable WebKit check"
        window.contentView = view
        window.isReleasedWhenClosed = false
        window.delegate = self
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        window.makeFirstResponder(view)
    }

    func finish(_ status: String) {
        let continuation = pending
        pending = nil
        continuation?.resume(returning: status)
    }

    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish("loaded") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        finish("\(e.domain) \(e.code): \(e.localizedDescription)")
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish((error as NSError).localizedDescription)
    }

    func visit(_ url: URL) async -> String {
        serial += 1
        let generation = serial
        return await withCheckedContinuation { continuation in
            pending = continuation
            view.load(URLRequest(url: url))
            Task { try? await Task.sleep(for: .seconds(10))
                if self.serial == generation && self.pending != nil { self.finish("timed out") }
            }
        }
    }

    func annotate(_ tool: String) async throws -> [String: Any] {
        let enabled = try await view.evaluateJavaScript("""
            (()=>{document.querySelector('[data-mode-button=comment]').click();const b=document.querySelector('button[data-tool=\(tool)]');if(b.disabled)return false;b.click();return true})()
            """) as? Bool ?? false
        if !enabled { return ["enabled":false] }
        try await Task.sleep(for:.milliseconds(220))
        let rect = try await view.evaluateJavaScript("""
            (()=>{const r=document.querySelector('[data-prototype-frame]').getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()
            """) as! [Double]
        let start = NSPoint(x: rect[0]+rect[2]*0.35, y: rect[1]+rect[3]*0.22)
        let end = NSPoint(x:start.x+50,y:start.y+35)
        mouse(.leftMouseDown, start)
        try await Task.sleep(for:.milliseconds(75))
        if tool != "selection" { mouse(.leftMouseDragged, end) }
        try await Task.sleep(for:.milliseconds(75))
        mouse(.leftMouseUp, tool == "selection" ? start : end)
        try await Task.sleep(for:.milliseconds(240))
        let report = try await view.evaluateJavaScript("""
            (()=>{const f=document.querySelector('[data-annotation-form]'), box=document.querySelector('[data-selection-rect]'),line=document.querySelector('[data-selection-arrow]');return {open:!f.hidden,label:f.querySelector('[data-anchor-label]').textContent,focused:document.activeElement?.id,areaWidth:Number(box.getAttribute('width')),arrowDelta:Math.abs(Number(line.getAttribute('x2'))-Number(line.getAttribute('x1')))}})()
            """) as? [String: Any] ?? [:]
        // Deliver ordinary keyboard events to this window only.
        if report["open"] as? Bool == true {
            key("a",0)
        }
        try await Task.sleep(for:.milliseconds(100))
        let typed = try await view.evaluateJavaScript("document.querySelector('#annotation-comment').value") as? String ?? ""
        var result = report
        if tool == "arrow", report["open"] as? Bool == true, view.url?.query?.contains("id=static") == true {
            try await screenshot("arrow-comment")
            if let presentation {
                result["presentation"] = try await view.evaluateJavaScript(presentation)
                result["visibility"] = try await view.evaluateJavaScript("({page:document.visibilityState,focused:document.hasFocus(),transitions:document.querySelector('.review-canvas').getAnimations().map(a=>({state:a.playState,time:a.currentTime}))})")
                result["windowVisibleToUser"] = window.occlusionState.contains(.visible)
                // Read the settled layout separately when a background WindowServer
                // session suspends animations. Retain the unmodified measurement.
                _ = try await view.evaluateJavaScript("document.getAnimations().filter(a=>a instanceof CSSTransition).forEach(a=>a.finish());true")
                result["settledPresentation"] = try await view.evaluateJavaScript(presentation)
                try await screenshot("arrow-settled")
            }
        }
        _ = try await view.evaluateJavaScript("document.querySelector('[data-close-comment]').click();true")
        return result.merging(["enabled":true, "typed":typed=="a", "frameWidth":rect[2]]) { a,_ in a }
    }

    func mouse(_ type: NSEvent.EventType, _ css: NSPoint) {
        let position = NSPoint(x:css.x, y:view.bounds.height-css.y)
        if let e = NSEvent.mouseEvent(with:type,location:position,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1) {
            switch type {
            case .leftMouseDown: view.mouseDown(with:e)
            case .leftMouseDragged: view.mouseDragged(with:e)
            default: view.mouseUp(with:e)
            }
        }
    }

    func key(_ text: String, _ code: UInt16) {
        for type in [NSEvent.EventType.keyDown,.keyUp] {
            if let e=NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,characters:text,charactersIgnoringModifiers:text,isARepeat:false,keyCode:code) {
                if type == .keyDown { view.keyDown(with:e) } else { view.keyUp(with:e) }
            }
        }
    }

    func checkReload(_ marker: URL) async throws -> [String: Any] {
        _ = try await view.evaluateJavaScript("""
            window.gateFrames=[];window.addEventListener('message',e=>{if(e.source===document.querySelector('iframe').contentWindow && e.data?.kind==='gate-render')window.gateFrames.push(e.data.title)});true
            """)
        try Data().write(to: marker)
        var reloaded = false
        for _ in 0..<70 {
            try await Task.sleep(for:.milliseconds(100))
            if try await view.evaluateJavaScript("window.gateFrames.includes('Changed fixture')") as? Bool == true { reloaded = true; break }
        }
        // The shortcut is suppressed while entering text.
        _ = try await view.evaluateJavaScript("document.querySelector('[data-mode-button=test]').click();document.activeElement?.blur();true")
        let before = try await view.evaluateJavaScript("window.gateFrames.length") as? Int ?? 0
        key("r",15)
        for _ in 0..<60 {
            try await Task.sleep(for:.milliseconds(100))
            if let n=try await view.evaluateJavaScript("window.gateFrames.length") as? Int, n>before {return ["diskChange":reloaded,"shortcut":true]}
        }
        return ["diskChange":reloaded,"shortcut":false]
    }

    // For lifecycle acceptance only. The fixture owns one temporary profile.
    func ownLauncher(_ settings: [String:String]) throws {
        let launcher = Process(), pipe = Pipe()
        launcher.executableURL = URL(fileURLWithPath:settings["node"]!)
        launcher.arguments = [settings["launcher"]!,settings["profile"]!]
        launcher.standardInput = pipe
        launcher.environment = ProcessInfo.processInfo.environment.merging(["OPEN":"0"]) { _,v in v }
        try launcher.run()
        // Retain the write end for the application's lifetime. An abrupt host
        // exit also closes it, triggering the existing launcher's EOF path.
        Task { @MainActor in
            let quit = output.appendingPathComponent("quit").path
            while !FileManager.default.fileExists(atPath:quit) {
                if !launcher.isRunning { exit(1) }
                try? await Task.sleep(for:.milliseconds(50))
            }
            try? pipe.fileHandleForWriting.close()
            NSApp.terminate(nil)
        }
    }

    func screenshot(_ name: String) async throws {
        let shot = try await view.takeSnapshot(configuration:nil)
        guard let tiff=shot.tiffRepresentation, let pixels=NSBitmapImageRep(data:tiff),
              let png=pixels.representation(using:.png,properties:[:]) else {
            throw NSError(domain:"GateScreenshot",code:1)
        }
        try png.write(to:output.appendingPathComponent(name+".png"))
    }

    func run(_ config: [String: Any]) async throws {
        let origin = URL(string: config["origin"] as! String)!
        shellOrigin = origin
        presentation = config["presentation"] as? String
        if let url = config["external"] as? String { external = URL(string:url) }
        if let bin = config["fixtureBrowser"] as? String { fixtureBrowser = URL(fileURLWithPath:bin) }
        let cookie = HTTPCookie(properties: [.name: "dialogue-session", .value: config["cookie"] as! String,
            .domain: origin.host!, .path: "/", .init("HttpOnly"): "TRUE"])!
        await view.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
        if let url = config["manual"] as? String {
            _ = await visit(URL(string:url)!)
            while window.isVisible { try await Task.sleep(for:.seconds(1)) }
            return
        }
        var results = [[String: Any]]()
        for item in config["pages"] as! [[String: String]] {
            let name = item["name"]!
            let url = URL(string: item["url"]!)!
            let state = await visit(url)
            var row: [String: Any] = ["name": name, "navigation": state]
            if state == "loaded" {
                try await Task.sleep(for: .milliseconds(650))
                let js = item["check"] ?? "document.title"
                do {
                    row["check"] = try await view.evaluateJavaScript(js)
                    if name == "oauth" {
                        let point = try await view.evaluateJavaScript("(()=>{const r=document.querySelector('#auth').getBoundingClientRect();return [r.x+5,r.y+5]})()") as! [Double]
                        mouse(.leftMouseDown,NSPoint(x:point[0],y:point[1]))
                        mouse(.leftMouseUp,NSPoint(x:point[0],y:point[1]))
                        try await Task.sleep(for:.seconds(3))
                        row["handoffAccepted"] = openedExternal
                        row["externalHandler"] = fixtureBrowser == nil ? "default" : "disposable Chromium"
                        if let process=browserProcess, process.isRunning { process.terminate(); process.waitUntilExit() }
                    }
                    if name.hasSuffix("-editor") {
                        var tools = [String:Any]()
                        for tool in ["selection","area","arrow"] { tools[tool] = try await annotate(tool) }
                        row["annotations"] = tools
                        row["frameBoundary"] = try await view.evaluateJavaScript("(()=>{const f=document.querySelector('[data-prototype-frame]');return {separateOrigin:new URL(f.src).origin!==location.origin,documentUnavailable:f.contentDocument===null}})()")
                        window.setContentSize(NSSize(width:1040,height:660))
                        try await Task.sleep(for:.milliseconds(300))
                        row["smallCanvas"] = try await annotate("area")
                        window.setContentSize(NSSize(width:1280,height:880))
                        try await Task.sleep(for:.milliseconds(200))
                        row["reload"] = try await checkReload(output.appendingPathComponent("change-"+name))
                    }
                    try await screenshot(name)
                } catch { row["checkError"] = error.localizedDescription }
            }
            results.append(row)
            print(name, state)
        }
        try JSONSerialization.data(withJSONObject: results, options: [.prettyPrinted,.sortedKeys]).write(to: output.appendingPathComponent("webkit.json"))
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let folder = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
Task { @MainActor in
    do {
        let probe = Probe(output: folder)
        let config = try JSONSerialization.jsonObject(with: Data(contentsOf: folder.appendingPathComponent("input.json"))) as! [String: Any]
        if let settings = config["launcher"] as? [String:String] {
            try probe.ownLauncher(settings)
            return
        }
        try await probe.run(config)
        NSApp.terminate(nil)
    } catch { fputs("WebKit gate failed: \(error)\n", stderr); exit(1) }
}
app.run()
