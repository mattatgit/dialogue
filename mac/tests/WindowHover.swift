// Acceptance only. Deliver window-local enter/exit events to AppKit's installed
// tracking areas so a background run never moves the designer's physical pointer.
import AppKit

private final class TrackingEvent: NSEvent {
    let area: NSTrackingArea, point: NSPoint, kind: NSEvent.EventType, host: NSWindow
    init(_ area: NSTrackingArea, at point: NSPoint, type: NSEvent.EventType, in window: NSWindow) {
        self.area = area; self.point = point; self.kind = type; self.host = window
        super.init()
    }
    required init?(coder: NSCoder) { return nil }
    override var type: NSEvent.EventType { kind }
    override var window: NSWindow? { host }
    override var windowNumber: Int { host.windowNumber }
    override var locationInWindow: NSPoint { point }
    override var trackingArea: NSTrackingArea { area }
    override var trackingNumber: Int { 0 }
    override var eventNumber: Int { 0 }
    override var timestamp: TimeInterval { ProcessInfo.processInfo.systemUptime }
    override var modifierFlags: NSEvent.ModifierFlags { [] }
    override var userData: UnsafeMutableRawPointer? { nil }
}

@MainActor func measureWindowHover(_ window: NSWindow, directory: URL) async throws -> [String:Any] {
    func failure(_ message: String) -> NSError {
        NSError(domain:"Window hover",code:1,userInfo:[NSLocalizedDescriptionKey:message])
    }
    guard let content = window.contentView, let root = content.superview else { throw failure("Missing window") }
    let buttons = [NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].compactMap(window.standardWindowButton)
    guard buttons.count == 3 else { throw failure("Missing system buttons") }
    func paint() throws -> [Data] {
        try buttons.map { b in
            b.displayIfNeeded()
            guard let image = b.bitmapImageRepForCachingDisplay(in:b.bounds) else {throw failure("Missing bitmap")}
            b.cacheDisplay(in:b.bounds,to:image)
            guard let data = image.representation(using:.png,properties:[:]) else {throw failure("Cannot read native glyph")}
            return data
        }
    }
    func route(_ x: CGFloat, _ y: CGFloat, _ type: NSEvent.EventType) {
        let point = content.convert(NSPoint(x:x,y:content.bounds.maxY-y),to:nil)
        var views = [root]
        while let view = views.popLast() {
            guard !view.isHiddenOrHasHiddenAncestor else {continue}
            views += view.subviews
            for area in view.trackingAreas where area.options.contains(.mouseEnteredAndExited)
                && area.rect.contains(view.convert(point,from:nil)) && area.owner is NSResponder {
                window.sendEvent(TrackingEvent(area,at:point,type:type,in:window))
            }
        }
    }
    let resting = try paint()
    for (x,y,expected) in [(38,40,true),(58,40,true),(78,40,true),(48,40,true),(16,16,false)] {
        route(CGFloat(x),CGFloat(y),.mouseEntered)
        try await Task.sleep(for:.milliseconds(200))
        let entered = try paint()
        let changed = zip(entered,resting).map { $0 != $1 }
        if x == 38 {
            for i in buttons.indices {
                try resting[i].write(to:directory.appendingPathComponent("window-rest-\(i).png"))
                try entered[i].write(to:directory.appendingPathComponent("window-hover-\(i).png"))
            }
        }
        guard changed.allSatisfy({ $0 == expected }) else {throw failure("Rollover at \(x),\(y): \(changed)")}
        route(CGFloat(x),CGFloat(y),.mouseExited)
        try await Task.sleep(for:.milliseconds(200))
        guard try paint() == resting else {throw failure("Rollover did not clear at \(x),\(y)")}
    }
    return ["symbolsOnAllThree":true,"gapTracksGroup":true,"formerPositionClear":true,"exitRestores":true,
            "active":NSApp.isActive,"keyWindow":window.isKeyWindow,"visible":window.occlusionState.contains(.visible)]
}
