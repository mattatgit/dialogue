// Compiled only into the acceptance bundle and run with its disposable local profile.
import AppKit
import WebKit
import UniformTypeIdentifiers

@MainActor func runMacRetest(view: WKWebView, origin: URL, support: URL) async throws {
    let window = view.window!
    window.makeKeyAndOrderFront(nil)
    window.orderFrontRegardless()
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
        let last = try? await js("""
            const cards=[...document.querySelectorAll('[data-message-user]')];
            return {path:location.pathname,visible:document.visibilityState,mode:document.body.dataset.mode,
              count:cards.length, photos:cards.map(c=>{const i=c.querySelector('img');return [i?.getAttribute('src')||'',i?.complete||false,i?.naturalWidth||0]}),
              state:document.querySelector('[data-load-state]')?.textContent||'', conversation:document.querySelector('.conversation-sidebar')?.hidden ?? true};
            """)
        if let last {try save("lastWindowState",last)}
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
        if view.url?.path != "/"+name {view.load(URLRequest(url:origin.appendingPathComponent(name)))}
        try await waitFor(name) {try await js("return location.pathname === '/\(name)' && document.readyState==='complete'") as? Bool == true}
    }
    // Measure the installed window and the actual WebKit scroll viewport at two laptop sizes.
    let oldFrame = window.frame
    var chrome: [[String:Any]] = []
    for size in [NSSize(width:1100,height:650),NSSize(width:900,height:560)] {
        window.setContentSize(size)
        if let screen=window.screen {
            var rect=window.frame
            rect.origin=NSPoint(x:screen.visibleFrame.midX-rect.width/2,y:screen.visibleFrame.midY-rect.height/2)
            window.setFrame(rect,display:true)
        }
        try await page("settings.html")
        try await waitFor("Settings with profile") {try await js("return !!document.querySelector('.design-settings .design-account')") as? Bool == true}
        _ = try await js("document.querySelector('[name=gridSize]').focus();return true")
        key("\t",48)
        try await Task.sleep(for:.milliseconds(350))
        let layout = try await js("""
            const main=document.querySelector('.main'), opacity=document.querySelector('[name=gridOpacity]');

            const focusBottom=opacity.getBoundingClientRect().bottom;
            const focusTop=main.scrollTop;
            main.scrollTop=main.scrollHeight;
            const r=opacity.getBoundingClientRect(), shell=main.getBoundingClientRect();
            return {innerHeight,mainBottom:shell.bottom,lastControlBottom:r.bottom,bottomPadding:shell.bottom-r.bottom,focusBottom,focusTop,
              focused:document.activeElement.name||document.activeElement.tagName,
              keyboardReached:document.activeElement===opacity && focusBottom<=innerHeight,
              passkey:!!document.querySelector('.settings-passkey-row').getClientRects().length,
              passkeyAddEnabled:!document.querySelector('[data-add-passkey]').disabled,
              invitation:document.querySelector('.design-invite-row button')?.textContent || '',
              navRows:[...document.querySelectorAll('.design-nav-item')].map(a=>{const r=a.getBoundingClientRect();
                return {left:r.left,top:r.top,width:r.width,height:r.height,icon:a.querySelector('img').getBoundingClientRect().x,
                  label:a.lastElementChild.getBoundingClientRect().left};})};
            """) as! [String:Any]
        var facts=layout
        facts["windowWidth"]=window.frame.width
        facts["windowHeight"]=window.frame.height
        facts["fitsScreen"]=window.screen?.visibleFrame.contains(window.frame)
        facts["integrated"]=window.styleMask.contains(.fullSizeContentView) && window.titleVisibility == .hidden && window.titlebarAppearsTransparent
        facts["windowControls"]=[NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].allSatisfy{window.standardWindowButton($0)?.isEnabled==true}
        let content = window.contentView!
        let frameView = content.superview!
        var lights: [[String:Any]] = []
        for (i, kind) in [NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].enumerated() {
            let point=NSPoint(x:38+CGFloat(i)*20,y:content.bounds.height-40)
            let button=content.hitTest(point) as? NSButton
            let rect=button.map {content.convert($0.bounds,from:$0)} ?? .zero
            lights.append(["x":Double(rect.midX),"fromTop":Double(content.bounds.height-rect.midY),"size":[rect.width,rect.height],
                           "enabled":button?.isEnabled == true, "systemAction":button?.action != nil && button?.action == window.standardWindowButton(kind)?.action,
                           "oldPositionClear":!(frameView.hitTest(frameView.convert(NSPoint(x:16+CGFloat(i)*23,y:content.bounds.height-16),from:content)) is NSButton)])
        }
        facts["buttonFrames"]=content.subviews.compactMap { ($0 as? NSButton).map { b in ["frame":NSStringFromRect(b.frame),"hidden":b.isHidden] } }
        facts["nativeSlotFrames"]=[NSWindow.ButtonType.closeButton,.miniaturizeButton,.zoomButton].compactMap{window.standardWindowButton($0)}.map{ NSStringFromRect(content.convert($0.bounds,from:$0)) }
        facts["nativeButtons"]=lights
        chrome.append(facts)
        try save("laptopSettings",chrome)
    }
    let oldBuild=FileManager.default.fileExists(atPath:support.appendingPathComponent("compare-previous").path)
    _ = try await js("document.querySelector('.main').scrollTop=0; return true")
    func screenshot(_ name:String) async throws {
        let image=try await view.takeSnapshot(configuration:nil)
        guard let tiff=image.tiffRepresentation,let png=NSBitmapImageRep(data:tiff)?.representation(using:.png,properties:[:]) else {throw failure(name)}
        try png.write(to:support.appendingPathComponent(name+".png"))
    }
    try await screenshot("settings-laptop")
    window.setFrame(oldFrame,display:true)
    // Exercise the same URL as both the latest historic snapshot and the current preview.
    try await page("projects.html")
    try await waitFor("project tile") {try await js("return !!document.querySelector('.design-tile a')") as? Bool == true}
    _ = try await js("document.querySelector('.design-tile a').click()")
    try await waitFor("rounded prototype") {try await js("return document.querySelector('.review-frame-host')?.style.clipPath.includes('round') === true") as? Bool == true}
    try save("roundedPreviewReady",true)
    if !oldBuild {
        // An occluded WKWebView suspends its rendering clock. Inspect the real
        // CSS animation at three times in that case, and record which path ran.
        let sampled=try await js("""
            const e=document.querySelector('.review-canvas'), a=e.getAnimations().find(a=>a.animationName==='open-project');
            if(!document.hidden || !a || window.qaNavigation.finished) return null;
            a.pause();
            const duration=a.effect.getTiming().duration;
            const left=[0,duration/2,duration].map(t=>{a.currentTime=t;return e.getBoundingClientRect().left});
            a.finish();
            return {left,duration,easing:a.effect.getKeyframes()[0].easing};
            """)
        if let values=sampled as? [String:Any] {
            try save("occludedWebKitMotion",values)
            guard let left=values["left"] as? [Double], left.count==3, left[0]<left[1], left[1]<left[2],
                  values["duration"] as? Double==100 else {throw failure("WebKit opening geometry")}
        } else {
            try await waitFor("completed project opening motion") { try await js("return window.qaNavigation.reduced || window.qaNavigation.finished") as? Bool == true }
        }
    }
    let entry = try await js("return window.qaNavigation") as! [String:Any]
    try save("projectNavigation",entry)
    if !oldBuild {
        guard (entry["samples"] as? Int ?? 0)>0, (entry["legacy"] as? [String])?.isEmpty == true else { throw failure("Legacy controls during project navigation") }
        if entry["reduced"] as? Bool == false && results["occludedWebKitMotion"] == nil {
            guard entry["finished"] as? Bool == true, abs((entry["duration"] as? Double ?? 0)-100)<1,
                  let left=entry["left"] as? [Double], let first=left.min(), let last=left.last, first < last
            else { throw failure("Project navigation motion missing") }
        }
        for facts in chrome {
            guard let buttons=facts["nativeButtons"] as? [[String:Any]], buttons.count==3,
                  buttons.enumerated().allSatisfy({ i,b in b["x"] as? Double == Double(38+i*20) && b["fromTop"] as? Double == 40 && b["enabled"] as? Bool == true && b["systemAction"] as? Bool == true && b["oldPositionClear"] as? Bool == true }) else { throw failure("Native button geometry or target") }
        }
    }
    _ = try await js("document.querySelector('.review-header .design-primary').click(); return true")
    let controls=try await js("""
      const size=e=>{if(!e)return [];const r=e.getBoundingClientRect();return [r.width,r.height]};
      const box=q=>document.querySelector(q);
      return {share:size(box('.review-header .design-primary')),chevron:size(box('.review-header .design-primary img')),
        menu:[...document.querySelectorAll('.design-menu button')].map(b=>getComputedStyle(b).justifyContent),
        send:size(box('.conversation-composer .composer-enter-icon img')),annotationAsset:box('.review-composer .composer-enter-icon img').getAttribute('src'),
        mode:document.body.dataset.mode, canvasLeft:box('.review-canvas').getBoundingClientRect().left, railLeft:box('.conversation-sidebar').getBoundingClientRect().left, railWidth:box('.conversation-sidebar').offsetWidth,
        compact:[...document.querySelectorAll('.design-nav-item')].map(a=>size(a))};
      """) as! [String:Any]
    try save("editorControls",controls)
    try await screenshot("editor-menu")
    _ = try await js("document.body.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));return true")
    if !oldBuild {
      guard controls["chevron"] as? [Int]==[24,24], controls["share"] as? [Int]==[88,32],
            let menu=controls["menu"] as? [String], !menu.isEmpty, menu.allSatisfy({$0=="flex-start"}),
            let arrow=controls["send"] as? [Double], arrow.count==2, abs(arrow[0]-7.86)<0.2, abs(arrow[1]-10.68)<0.2
      else {throw failure("Incorrect editor control dimensions or menu placement")}
      guard let canvas=controls["canvasLeft"] as? Double, let rail=controls["railWidth"] as? Double,
            let left=controls["railLeft"] as? Double, canvas>=left+rail else {throw failure("Editor rail overlaps the canvas")}
    }
    // Save actual WebKit snapshots while the QA page holds and then releases its first layout.
    var outsidePixels: [String:Int] = [:]
    let capture = Task { @MainActor in
        var previous = ""
        while !Task.isCancelled {
            do {
                try await Task.sleep(for:.milliseconds(35))
                guard let name = try await view.evaluateJavaScript("document.documentElement.dataset.paintRequest || ''") as? String,
                      ["view-pending","view-visible","back-pending","back-visible"].contains(name), name != previous else { continue }
                let viewport = try await view.evaluateJavaScript("(()=>{const r=document.querySelector('.review-scroll').getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()") as! [Double]
                let configuration = WKSnapshotConfiguration()
                configuration.rect = CGRect(x:viewport[0],y:viewport[1],width:viewport[2],height:viewport[3])
                let image = try await view.takeSnapshot(configuration:configuration)
                guard let tiff = image.tiffRepresentation,
                      let png = NSBitmapImageRep(data:tiff)?.representation(using:.png,properties:[:]) else { throw failure("Snapshot failed") }
                try png.write(to:support.appendingPathComponent(name + ".png"))
                guard let bitmap = NSBitmapImageRep(data:png), let cg = bitmap.cgImage,
                      let srgb = CGColorSpace(name:CGColorSpace.sRGB) else {throw failure("Cannot read preview pixels")}
                let width = min(cg.width,480), height = max(1,cg.height * width / cg.width)
                var pixels = [UInt8](repeating:0,count:width * height * 4)
                try pixels.withUnsafeMutableBytes { buffer in
                    guard let context = CGContext(data:buffer.baseAddress,width:width,height:height,bitsPerComponent:8,
                        bytesPerRow:width*4,space:srgb,bitmapInfo:CGImageAlphaInfo.premultipliedLast.rawValue) else {throw failure("Cannot sample preview")}
                    context.draw(cg,in:CGRect(x:0,y:0,width:width,height:height))
                }
                var count = 0
                for offset in stride(from:0,to:pixels.count,by:4) {
                    let r=Int(pixels[offset]), g=Int(pixels[offset+1]), b=Int(pixels[offset+2])
                    if (abs(r-249)<8 && abs(g-200)<8 && b<16) || (abs(r-223)<8 && abs(g-11)<8 && abs(b-173)<8) { count += 1 }
                }
                outsidePixels[name]=count
                try save("backdropPixels",outsidePixels)
                previous = name
                _ = try await view.evaluateJavaScript("document.documentElement.dataset.paintDone='\(name)'")
            } catch { if !Task.isCancelled {try? save("snapshotError",String(describing:error))} }
        }
    }
    defer { capture.cancel() }
    let transitions = try await js("""
        const q=s=>document.querySelector(s), frame=q('[data-review-frame]'), host=q('.review-frame-host');
        const wait=async(test,label)=>{const end=Date.now()+12000;while(Date.now()<end){if(test())return;await new Promise(r=>setTimeout(r,80));}throw Error(label+' at '+document.querySelector('.conversation-sidebar').dataset.pane+'; historyHidden='+q('.design-history').hidden+'; selectionDisabled='+q('button[data-tool=selection]').disabled+'; clip='+host.style.clipPath+'; initialClip='+clip+'; url='+frame.src)};
        const shape=()=>host.style.clipPath, first=frame.src, clip=shape();
        const before=await (await fetch('/api/design/projects/'+new URL(location.href).searchParams.get('id'))).json();
        const geometry=()=>{const r=host.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(Math.round).join(',')};
        const bounds=geometry();const changes=[];
        const shots=document.documentElement.dataset;
        const capture=async name=>{shots.paintRequest=name;await wait(()=>shots.paintDone===name,'capture '+name)};
        let muted=false, messages=0, frames=0, exposed=0, sampling=false;
        const delayLayout=e=>{
          if(muted && e.source===frame.contentWindow && e.data?.type==='layout' && e.data.channel===window.DialogueWorkspace.channel){
            e.stopImmediatePropagation();messages++;
          }
        };
        const sample=()=>{
          if(!sampling)return;
          frames++;
          if(getComputedStyle(host).visibility==='visible' && getComputedStyle(host).clipPath==='none')exposed++;
          requestAnimationFrame(sample);
        };
        addEventListener('message',delayLayout,true);
        async function firstPaint(direction,oldURL) {
          await wait(()=>messages>0 && frame.src!==oldURL,'new document layout');
          if(getComputedStyle(host).visibility==='visible' && getComputedStyle(host).clipPath==='none') exposed++;
          await capture(direction+'-pending');
          muted=false;
          frame.contentWindow.postMessage({scope:'dialogue-review',type:'measure',channel:window.DialogueWorkspace.channel},new URL(frame.src).origin);
          await wait(()=>getComputedStyle(host).visibility==='visible' && shape()===clip,'measured document');
          await capture(direction+'-visible');
        }
        for(const which of ['latest','oldest']){
          q('.design-history-button').click();
          if(q('dialog[open]')||q('.conversation-messages').getClientRects().length)throw Error('History must replace conversation');
          const rows=[...document.querySelectorAll('.design-history [data-action=view]')];
          if(rows.length<2)throw Error('Fixture needs two checkpoints');
          if(which==='oldest'){muted=true;messages=0;sampling=true;sample()}
          (which==='latest'?rows[0]:rows.at(-1)).click();
          if(which==='oldest')await firstPaint('view',first);
          await wait(()=>q('[aria-current=true] [data-action=view]') && (which==='latest'||frame.src!==first) && shape()===clip,'historical shape');
          const snapshot=frame.src;
          if(which==='oldest'){muted=true;messages=0}
          q('.design-history-back').click();
          if(which==='oldest'){await firstPaint('back',snapshot);sampling=false}
          await wait(()=>q('.design-history').hidden && !q('button[data-tool=selection]').disabled && shape()===clip && (which==='latest'||frame.src!==snapshot),'return to current');
          if(geometry()!==bounds || (which==='latest' && frame.src!==first))throw Error('Returning moved or reloaded the current prototype');
          let selection;
          const receive=e=>{if(e.source===frame.contentWindow && e.data?.type==='selection' && e.data.action==='select')selection=e.data.selection};
          addEventListener('message',receive);
          try{
            q('button[data-tool=selection]').click();
            const rect=frame.getBoundingClientRect(), scale=rect.width/frame.offsetWidth;
            q('.review-hit-layer').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:rect.left+115*scale,clientY:rect.top+126*scale}));
            await wait(()=>selection && !q('[data-annotation-form]').hidden,'annotation target');
            if(selection.tag!=='h1')throw Error('Incorrect annotation target: '+selection.tag);
            q('[data-close-comment]').click();
          }finally{removeEventListener('message',receive)}
          changes.push({transition:which,clip,geometry:bounds,selected:selection.tag,sameDocument:which==='latest' && frame.src===first});
        }
        removeEventListener('message',delayLayout,true);
        changes.push({renderSamples:frames,unclippedVisibleSamples:exposed});
        const after=await (await fetch('/api/design/projects/'+new URL(location.href).searchParams.get('id'))).json();
        if(JSON.stringify(before.project.history)!==JSON.stringify(after.project.history)||before.project.latest!==after.project.latest)throw Error('History changed during view');
        return changes;
        """)
    try save("historyTransitions",transitions)
    let sample = (transitions as? [[String:Any]])?.last
    guard let frames=sample?["renderSamples"] as? Int, frames>0,
          sample?["unclippedVisibleSamples"] as? Int == 0,
          outsidePixels.count==4, outsidePixels.values.allSatisfy({ $0==0 })
    else {throw failure("Unclipped preview backdrop was visible during a History transition")}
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
    try await page("projects.html")
    try await waitFor("return to project") {try await js("return !!document.querySelector('.design-tile a')") as? Bool == true}
    _ = try await js("document.querySelector('.design-tile a').click()")
    try await waitFor("all message authors show the uploaded photo") {
        try await js("""
            const cards=[...document.querySelectorAll('[data-message-user]')];
            const url=(await (await fetch('/api/auth/session')).json()).user.avatarUrl;
            return !!url && cards.length===4 && cards.every(card=>{
              const img=card.querySelector('.message-user-photo');
              return img?.getAttribute('src')===url && img.complete && img.naturalWidth>0;
            });
            """) as? Bool == true
    }
    if !oldBuild {
        for facts in chrome {
            guard facts["fitsScreen"] as? Bool==true, facts["integrated"] as? Bool==true,
                  facts["windowControls"] as? Bool==true, facts["passkey"] as? Bool==true,
                  facts["passkeyAddEnabled"] as? Bool==false, facts["invitation"] as? String=="Invite",
                  facts["keyboardReached"] as? Bool==true,
                  (facts["lastControlBottom"] as? Double ?? .infinity)<(facts["innerHeight"] as? Double ?? 0)-8
            else {throw failure("Settings window, focus or controls failed; see laptopSettings")}
        }
    }
    if !oldBuild {
        let content = window.contentView!
        let dragPoint=NSPoint(x:content.bounds.midX,y:content.bounds.maxY-36)
        guard let drag=content.hitTest(dragPoint), String(describing:type(of:drag))=="HeaderDragArea",
              content.hitTest(NSPoint(x:content.bounds.maxX-50,y:content.bounds.maxY-40)) !== drag
        else {throw failure("Title bar drag region overlaps editor actions")}
        let minimise = content.hitTest(NSPoint(x:58,y:content.bounds.height-40)) as? NSButton
        minimise?.performClick(nil)
        try await waitFor("minimise") { window.isMiniaturized }
        window.deminiaturize(nil)
        try await waitFor("reopen minimised window") { !window.isMiniaturized }
        window.makeKeyAndOrderFront(nil)
        let green = content.hitTest(NSPoint(x:78,y:content.bounds.height-40)) as? NSButton
        let before=window.frame
        green?.performClick(nil)
        try await waitFor("green window button") { window.styleMask.contains(.fullScreen) || window.frame != before }
        if !window.styleMask.contains(.fullScreen) {
            // Respect the user's native green-button behaviour (zoom or full screen).
            window.setFrame(before,display:true)
            window.toggleFullScreen(nil)
        }
        try await waitFor("full screen") { window.styleMask.contains(.fullScreen) }
        try await Task.sleep(for:.milliseconds(900))
        window.toggleFullScreen(nil)
        try await waitFor("return from full screen") { !window.styleMask.contains(.fullScreen) }
        try await waitFor("window controls after full screen") {
            content.hitTest(NSPoint(x:38,y:content.bounds.height-40)) is NSButton && window.standardWindowButton(.closeButton)?.isEnabled == true
        }
        try save("windowLifecycle",["dragRegionHitTest":true,"minimiseAndReopen":true,"greenButtonAction":true,"fullScreenRoundTrip":true])
    }
    try save("conversationPhotosLoaded",4)
}
