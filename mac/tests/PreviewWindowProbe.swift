// Run only on a Mac desktop during manual/packaged acceptance.
// "show" mimics the agent's WebKit screenshot helper; "watch" observes it
// from a separate process so a worker's own inability to list windows cannot pass the test.
import AppKit
import WebKit

let args = CommandLine.arguments
let marker = URL(fileURLWithPath: args[2])
if args[1] == "show" {
    try String(getpid()).write(to: marker, atomically: true, encoding: .utf8)
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let window = NSWindow(contentRect: NSRect(x: 32, y: 32, width: 230, height: 80),
                          styleMask: .borderless, backing: .buffered, defer: false)
    let view = WKWebView(frame: window.contentView!.bounds)
    window.contentView = view
    view.loadHTMLString("<title>Window check</title><p>Dialogue preview test</p>", baseURL: nil)
    window.orderFrontRegardless()
    RunLoop.current.run(until: Date().addingTimeInterval(1))
} else if args[1] == "watch" {
    let deadline = Date().addingTimeInterval(10)
    var pid: pid_t?
    while pid == nil && Date() < deadline {
        pid = (try? String(contentsOf: marker, encoding: .utf8)).flatMap(Int32.init)
        usleep(10000)
    }
    guard let pid else { exit(2) }
    let end = Date().addingTimeInterval(2)
    var visible = false
    repeat {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                   kCGNullWindowID) as? [[String:Any]], !list.isEmpty else { exit(3) }
        visible = visible || list.contains { ($0[kCGWindowOwnerPID as String] as? Int32) == pid }
        usleep(10000)
    } while Date() < end
    print(visible ? "visible" : "hidden")
} else { exit(4) }
