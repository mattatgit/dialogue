// Compiled only into the acceptance bundle and run with its disposable local profile.
import AppKit
import WebKit
import UniformTypeIdentifiers

@MainActor func runMacRetest(view: WKWebView, origin: URL, support: URL) async throws {
    let window = view.window!
    let record = support.appendingPathComponent("retest.json")
    var results: [String:Any] = [:]
    func save(_ key: String, _ value: Any) throws {
        results[key] = value
        try JSONSerialization.data(withJSONObject:results,options:[.prettyPrinted,.sortedKeys]).write(to:record,options:.atomic)
    }
    func failure(_ message: String) -> NSError {
        NSError(domain:"Mac acceptance",code:1,userInfo:[NSLocalizedDescriptionKey:message])
    }
    func js(_ code:String) async throws -> Any {
        try await withCheckedThrowingContinuation { continuation in
            view.callAsyncJavaScript(code,arguments:[:],in:nil,in:.page) {result in continuation.resume(with:result)}
        }
    }
    func waitFor(_ name:String, attempts:Int = 120,_ condition: @MainActor () async throws -> Bool) async throws {
        for _ in 0..<attempts {
            if (try? await condition()) == true {return}
            try await Task.sleep(for:.milliseconds(120))
        }
        throw failure("Timed out waiting for " + name)
    }
    func key(_ text:String,_ code:UInt16) {
        for type in [NSEvent.EventType.keyDown,.keyUp] {
            if let event = NSEvent.keyEvent(with:type,location:.zero,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,characters:text,charactersIgnoringModifiers:text,isARepeat:false,keyCode:code) {
                if type == .keyDown {view.keyDown(with:event)} else {view.keyUp(with:event)}
            }
        }
    }
    func click(_ selector:String) async throws {
        try await waitFor("visible "+selector) {try await js("return !!document.querySelector('\(selector)')?.getClientRects().length") as? Bool == true}
        let rect = try await js("const e=document.querySelector('\(selector)');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]") as! [Double]
        let point = NSPoint(x:rect[0],y:view.bounds.height-rect[1])
        for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
            let e=NSEvent.mouseEvent(with:type,location:point,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1)!
            if type == .leftMouseDown {view.mouseDown(with:e)} else {view.mouseUp(with:e)}
        }
        try await Task.sleep(for:.milliseconds(180))
    }
    func panel() async throws -> NSOpenPanel {
        try await waitFor("native chooser") {window.attachedSheet is NSOpenPanel}
        return window.attachedSheet as! NSOpenPanel
    }
    func page(_ name:String) async throws {
        view.load(URLRequest(url:origin.appendingPathComponent(name)))
        try await waitFor(name) {try await js("return location.pathname === '/\(name)' && document.readyState==='complete'") as? Bool == true}
    }
    // Exercise the same URL as both the latest historic snapshot and the current preview.
    try await page("projects.html")
    try await waitFor("project tile") {try await js("return !!document.querySelector('.design-tile a')") as? Bool == true}
    _ = try await js("document.querySelector('.design-tile a').click()")
    try await waitFor("rounded prototype") {try await js("return document.querySelector('.review-frame-host')?.style.clipPath.includes('round') === true") as? Bool == true}
    try save("roundedPreviewReady",true)
    let transitions = try await js("""
        const q=s=>document.querySelector(s), frame=q('[data-review-frame]'), host=q('.review-frame-host');
        const wait=async(test,label)=>{const end=Date.now()+12000;while(Date.now()<end){if(test())return;await new Promise(r=>setTimeout(r,80));}throw Error(label+' at '+document.querySelector('.conversation-sidebar').dataset.pane)};
        const shape=()=>host.style.clipPath, first=frame.src, clip=shape();
        const before=await (await fetch('/api/design/projects/'+new URL(location.href).searchParams.get('id'))).json();
        const geometry=()=>{const r=host.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round).join(',')};
        const bounds=geometry();const changes=[];
        for(const which of ['latest','oldest']){
          q('.design-history-button').click();
          if(q('dialog[open]')||q('.conversation-messages').getClientRects().length)throw Error('History must replace conversation');
          const rows=[...document.querySelectorAll('.design-history [data-action=view]')];
          if(rows.length<2)throw Error('Fixture needs two checkpoints');
          (which==='latest'?rows[0]:rows.at(-1)).click();
          await wait(()=>q('[aria-current=true] [data-action=view]') && (which==='latest'||frame.src!==first) && shape()===clip,'historical shape');
          const snapshot=frame.src;
          q('.design-history-back').click();
          await wait(()=>q('.design-history').hidden && !q('[data-tool=selection]').disabled && shape()===clip && (which==='latest'||frame.src!==snapshot),'return to current');
          if(geometry()!==bounds || (which==='latest' && frame.src!==first))throw Error('Returning moved or reloaded the current prototype');
          let selection;
          const receive=e=>{if(e.source===frame.contentWindow && e.data?.type==='selection' && e.data.action==='select')selection=e.data.selection};
          addEventListener('message',receive);
          try{
            q('[data-tool=selection]').click();
            const rect=frame.getBoundingClientRect(), scale=rect.width/frame.offsetWidth;
            q('.review-hit-layer').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:rect.left+115*scale,clientY:rect.top+126*scale}));
            await wait(()=>selection && !q('[data-annotation-form]').hidden,'annotation target');
            if(selection.tag!=='h1')throw Error('Incorrect annotation target: '+selection.tag);
            q('[data-close-comment]').click();
          }finally{removeEventListener('message',receive)}
          changes.push({transition:which,clip,geometry:bounds,selected:selection.tag,sameDocument:which==='latest' && frame.src===first});
        }
        const after=await (await fetch('/api/design/projects/'+new URL(location.href).searchParams.get('id'))).json();
        if(JSON.stringify(before.project.history)!==JSON.stringify(after.project.history)||before.project.latest!==after.project.latest)throw Error('History changed during view');
        return changes;
        """)
    try save("historyTransitions",transitions)
    _ = try await js("document.querySelector('[data-add-attachment]').click()")
    _ = try await js("document.querySelector('[data-add-file]').focus()")
    key(" ",49)
    let attachments=try await panel()
    guard attachments.allowsMultipleSelection, !attachments.canChooseDirectories else {throw failure("Composer chooser configuration")}
    attachments.cancel(nil)
    try save("composerPanel",true)
    try await page("settings.html")
    try await waitFor("profile") {try await js("return !!document.querySelector('.design-settings [data-avatar-upload]') && !!document.querySelector('#account-name').value") as? Bool == true}
    try await click("[data-avatar-upload]")
    let imagePanel=try await panel()
    guard !imagePanel.allowsMultipleSelection, Set(imagePanel.allowedContentTypes)==Set([UTType.png,.jpeg,.webP]) else {throw failure("Avatar file filter")}
    imagePanel.cancel(nil)
    try save("avatarMouseCancel",true)
    _ = try await js("document.querySelector('[data-avatar-upload]').focus()")
    let originalAvatar = try await js("return (await (await fetch('/api/auth/session')).json()).user.avatarUrl || ''") as? String
    key(" ",49)
    let keyboardPanel=try await panel()
    try save("avatarKeyboardPanel",true)
    if FileManager.default.fileExists(atPath:support.appendingPathComponent("manual-file-choice").path) {
        // A tester may use this optional run to select a real PNG in the system sheet.
        try await waitFor("user selection", attempts:1000) {window.attachedSheet !== keyboardPanel}
        try await waitFor("selected image upload") {
            let saved = try await js("const url=(await (await fetch('/api/auth/session')).json()).user.avatarUrl;return url && document.querySelector('[data-avatar-image]').src.includes(url) ? url : ''") as? String
            return saved?.isEmpty == false && saved != originalAvatar
        }
        try save("nativeFileSelected",true)
    } else {
        keyboardPanel.cancel(nil)
    }
    let avatar = try await js("""
        const canvas=document.createElement('canvas');canvas.width=canvas.height=20;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#ffcc00';ctx.fillRect(0,0,20,20);
        ctx.fillStyle='#'+Array.from(crypto.getRandomValues(new Uint8Array(3)),n=>n.toString(16).padStart(2,'0')).join('');
        ctx.fillRect(0,0,4,4);
        const before=(await (await fetch('/api/auth/session')).json()).user.avatarUrl;
        const blob=await new Promise(r=>canvas.toBlob(r));
        const data=new DataTransfer();data.items.add(new File([blob],'dropped.png',{type:'image/png'}));
        document.querySelector('[data-avatar-upload]').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:data}));
        for(let i=0;i<100;i++) {
          const now=(await (await fetch('/api/auth/session')).json()).user.avatarUrl;
          if(now && now!==before && document.querySelector('[data-avatar-image]').src.includes(now)) return now;
          await new Promise(r=>setTimeout(r,100));
        }
        throw Error('Dropped avatar was not saved');
        """)
    try save("droppedAvatar",avatar)
    try await click("[data-avatar-upload]")
    (try await panel()).cancel(nil)
    let retained=try await js("return (await (await fetch('/api/auth/session')).json()).user.avatarUrl")
    guard avatar as? String == retained as? String else {throw failure("Cancel replaced avatar")}
    try save("cancelPreservedAvatar",true)
}
