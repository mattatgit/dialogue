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
    func key(_ text:String,_ code:UInt16,_ modifiers:NSEvent.ModifierFlags = []) {
        for type in [NSEvent.EventType.keyDown,.keyUp] {
            if let event = NSEvent.keyEvent(with:type,location:.zero,modifierFlags:modifiers,timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,characters:text,charactersIgnoringModifiers:text,isARepeat:false,keyCode:code) {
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
              existingPhotoOpacity:getComputedStyle(document.querySelector('[data-avatar-image]')).opacity,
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
            let button=frameView.hitTest(frameView.convert(point,from:content)) as? NSButton
            let rect=button.map {content.convert($0.bounds,from:$0)} ?? .zero
            lights.append(["x":Double(rect.midX),"fromTop":Double(content.bounds.height-rect.midY),"size":[rect.width,rect.height],
                           "enabled":button?.isEnabled == true, "systemAction":button?.action != nil && button?.action == window.standardWindowButton(kind)?.action,
                           "oldPositionClear":!(frameView.hitTest(frameView.convert(NSPoint(x:16+CGFloat(i)*23,y:content.bounds.height-16),from:content)) is NSButton)])
        }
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
    try await click("#account-name")
    guard try await js("const f=document.activeElement,s=getComputedStyle(f);return f.id==='account-name' && s.outlineStyle==='none' && s.boxShadow==='none'") as? Bool == true else {throw failure("Settings text focus")}
    window.setFrame(oldFrame,display:true)
    // Exercise the same URL as both the latest historic snapshot and the current preview.
    try await page("projects.html")
    try await waitFor("project tile") {try await js("return !!document.querySelector('.design-tile a')") as? Bool == true}
    let tilePoint = try await js("const r=document.querySelector('.design-tile').getBoundingClientRect();return [r.x+25,r.y+25]") as! [Double]
    let hoverPoint = view.convert(NSPoint(x:tilePoint[0],y:view.isFlipped ? tilePoint[1] : view.bounds.height-tilePoint[1]),to:nil)
    let move = NSEvent.mouseEvent(with:.mouseMoved,location:hoverPoint,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:0,pressure:0)!
    view.mouseMoved(with:move)
    try await Task.sleep(for:.milliseconds(300))
    let tileStyle = try await js("""
        const tile=document.querySelector('.design-tile'), link=tile.querySelector('a');
        if(!tile.matches(':hover') && document.hidden)return {windowOccluded:true,mouseMovementDelivered:false};
        for(const a of tile.getAnimations())a.finish();
        const style=getComputedStyle(tile), bounds=tile.getBoundingClientRect(), surface=document.querySelector('.design-surface').getBoundingClientRect();
        const reduced=matchMedia('(prefers-reduced-motion:reduce)').matches;
        const scale=style.transform==='none'?1:new DOMMatrixReadOnly(style.transform).a;
        if((reduced ? scale!==1 : !(scale>=1.02 && scale<=1.05)) || style.boxShadow==='none' ||
           bounds.left<surface.left || bounds.top<surface.top || !link.contains(document.elementFromPoint(bounds.x+25,bounds.y+25)))throw Error('Tile hover: '+JSON.stringify([scale,style.boxShadow,reduced]));
        return {scale,shadow:style.boxShadow,reduced,layoutWidth:tile.offsetWidth,paintedWidth:bounds.width};
        """)
    try save("tileHover",tileStyle)
    try await click("#create")
    try await click("#create-project [name=name]")
    key("x",7)
    key("\t",48)
    try await waitFor("Tab to prompt") {try await js("const e=document.activeElement;return e.name==='prompt' && getComputedStyle(e).outlineStyle==='none'") as? Bool == true}
    key("\u{19}",48,.shift)
    try await waitFor("Shift-Tab to name") {try await js("const e=document.activeElement;return e.name==='name' && e.value==='x' && getComputedStyle(e).boxShadow==='none'") as? Bool == true}
    try await click("#create-project [data-close]")
    _ = try await js("document.querySelector('.design-more').click();return true")
    let menuFocus=try await js("const b=document.activeElement;return b.matches('.design-menu button') && getComputedStyle(b).outlineStyle==='none'")
    guard menuFocus as? Bool==true else {throw failure("Tile menu focus")}
    _ = try await js("[...document.querySelectorAll('.design-menu button')].find(b=>b.textContent==='Rename').click();return true")
    try await waitFor("Rename field with caret") {try await js("const e=document.activeElement;return e.matches('dialog[open] input') && getComputedStyle(e).outlineStyle==='none' && getComputedStyle(e).boxShadow==='none'") as? Bool==true}
    _ = try await js("document.querySelector('dialog[open]').close();return true")
    try save("focusNavigation",["settingsPointer":true,"createTyped":true,"tabToPrompt":true,"shiftTabToName":true,"rename":true,"tileMenu":true])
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
            const form=q('[data-annotation-form]').getBoundingClientRect(), mark=q('[data-selection-rect]').getBoundingClientRect();
            if(!(form.right+7<=mark.left || mark.right+7<=form.left || form.bottom+7<=mark.top || mark.bottom+7<=form.top))throw Error('Select comment covers its target');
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
    let editorFrame=window.frame
    window.setContentSize(NSSize(width:820,height:560))
    var placements: [[String:Any]]=[]
    for (label,zoom,coords) in [("centre","1",[0.38,0.35,0.6,0.56]),("bottom corner","0.75",[0.76,0.77,0.98,0.97]),("large","1.5",[0.01,0.01,0.99,0.99])] {
        _ = try await js("const z=document.querySelector('.design-canvas-controls select');z.value='\(zoom)';z.dispatchEvent(new Event('change'));document.querySelector('[data-tool=area]').click();return true")
        try await Task.sleep(for:.milliseconds(120))
        let bounds=try await js("""
            const r=document.querySelector('[data-review-frame]').getBoundingClientRect(),v=document.querySelector('.review-scroll').getBoundingClientRect(),t=document.querySelector('.review-tools').getBoundingClientRect();
            return [Math.max(r.left,v.left)+3,Math.max(r.top,v.top)+3,Math.min(r.right,v.right)-3,Math.min(r.bottom,v.bottom,t.top)-3];
            """) as! [Double]
        func point(_ i:Int)->NSPoint {
            let x=bounds[0]+(bounds[2]-bounds[0])*coords[i],y=bounds[1]+(bounds[3]-bounds[1])*coords[i+1]
            return view.convert(NSPoint(x:x,y:view.isFlipped ? y : view.bounds.height-y),to:nil)
        }
        for (type,p) in [(NSEvent.EventType.leftMouseDown,point(0)),(.leftMouseDragged,point(2)),(.leftMouseUp,point(2))] {
            let event=NSEvent.mouseEvent(with:type,location:p,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:window.windowNumber,context:nil,eventNumber:0,clickCount:1,pressure:1)!
            switch type {case .leftMouseDown:view.mouseDown(with:event);case .leftMouseDragged:view.mouseDragged(with:event);default:view.mouseUp(with:event)}
            try await Task.sleep(for:.milliseconds(60))
        }
        try save("areaInput",try await js("return { zoom:document.body.dataset.zoom,tool:document.querySelector('.review-hit-layer').dataset.tool,open:!document.querySelector('[data-annotation-form]').hidden,frame:document.querySelector('[data-review-frame]').getBoundingClientRect().toJSON() }"))
        try await waitFor("Area draft "+label) {try await js("return !!document.querySelector('[data-annotation-form]:not([hidden])')") as? Bool==true}
        let measure="""
            const q=s=>document.querySelector(s),form=q('[data-annotation-form]'),r=form.getBoundingClientRect(),a=q('[data-selection-rect]').getBoundingClientRect();
            if(!(r.right+7<=a.left || a.right+7<=r.left || r.bottom+7<=a.top || a.bottom+7<=r.top))throw Error('Overlapping Area draft');
            if(![q('[data-close-comment]'),form.querySelector('[type=submit]'),q('#annotation-comment')].every(b=>{const p=b.getBoundingClientRect();return b.contains(document.elementFromPoint(p.x+p.width/2,p.y+p.height/2))}))throw Error('Unreachable annotation control');
            return {docked:!!form.closest('.conversation-sidebar'),width:r.width,height:r.height,focused:document.activeElement===q('#annotation-comment')};
            """
        var result=try await js(measure) as! [String:Any]
        result["case"]=label;result["zoom"]=zoom
        placements.append(result)
        try save("areaPlacement",placements)
        if label=="large" {
            guard result["docked"] as? Bool==true else {throw failure("Large target did not exercise dock")}
            _ = try await js("const f=document.querySelector('[data-annotation-form]');f.style.minHeight='180px';return true")
            window.setContentSize(NSSize(width:900,height:590))
            try await Task.sleep(for:.milliseconds(200))
            var growth=try await js(measure) as! [String:Any]
            growth["case"]="growth and resize";placements.append(growth)
            _ = try await js("document.querySelector('[data-annotation-form]').style.minHeight='';return true")
        }
        try await click("[data-close-comment]")
    }
    try save("areaPlacement",placements)
    window.setFrame(editorFrame,display:true)
    _ = try await js("const z=document.querySelector('.design-canvas-controls select');z.value='1';z.dispatchEvent(new Event('change'));return true")
    _ = try await js("document.querySelector('[data-add-attachment]').click()")
    _ = try await js("document.querySelector('[data-add-file]').focus()")
    key(" ",49)
    let attachments=try await panel()
    guard attachments.allowsMultipleSelection, !attachments.canChooseDirectories else {throw failure("Composer chooser configuration")}
    if FileManager.default.fileExists(atPath:support.appendingPathComponent("manual-attachment-choice").path) {
        try await waitFor("native attachment choice",attempts:1000) {window.attachedSheet !== attachments}
        try await waitFor("native attachment thumbnail") {try await js("return document.querySelector('.composer-file-preview')?.naturalWidth>0") as? Bool==true}
        try save("nativeAttachmentSelected",true)
        try await click("[data-remove-file]")
    } else {
        attachments.cancel(nil)
    }
    try save("composerPanel",true)
    let staged = try await js("""
        const input=document.querySelector('[data-file-input]'), data=new DataTransfer();
        const canvas=document.createElement('canvas');canvas.width=90;canvas.height=34;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#9ac';ctx.fillRect(0,0,90,34);ctx.fillStyle='#987';ctx.fillRect(0,0,32,24);
        data.items.add(new File([await new Promise(r=>canvas.toBlob(r))],'landscape.png',{type:'image/png'}));
        data.items.add(new File(['design notes'],'notes.txt',{type:'text/plain'}));
        input.files=data.files;input.dispatchEvent(new Event('change',{bubbles:true}));
        const q=s=>document.querySelector(s);
        for(let i=0;i<60&&!q('.composer-file-preview')?.naturalWidth;i++)await new Promise(r=>setTimeout(r,60));
        const image=q('.composer-file-preview'), chips=[...document.querySelectorAll('.composer-file')];
        if(!image || image.naturalWidth!==90 || image.naturalHeight!==34 || getComputedStyle(image).objectFit!=='contain' ||
           chips.length!==2 || chips[1].querySelector('img') || chips[1].textContent!=='notes.txt×') throw Error('Image/text staging');
        const user=q('.conversation-message.is-user'), reply=q('.conversation-message.is-dialogue');
        if(getComputedStyle(user).backgroundColor!=='rgb(250, 250, 250)' || getComputedStyle(reply).backgroundColor!=='rgb(238, 248, 252)')throw Error('Conversation colours');
        return {dimensions:[image.naturalWidth,image.naturalHeight],fit:getComputedStyle(image).objectFit,plainText:true,
                remove:chips[0].querySelector('button').getAttribute('aria-label'),completedReplyColour:getComputedStyle(reply).backgroundColor};
        """)
    try await click("[data-remove-file]")
    try await click("[data-remove-file]")
    guard try await js("return !document.querySelector('.composer-file')") as? Bool==true else {throw failure("Remove staged file")}
    try save("stagedAttachments",staged)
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
    guard try await js("return getComputedStyle(document.querySelector('[data-avatar-image]')).opacity==='1'") as? Bool==true else {throw failure("Saved avatar still dim")}
    try save("savedAvatarOpacity",1)
    try save("cancelPreservedAvatar",true)
    // Hold the asynchronous account lookup and compare actual WebKit renders
    // of the signed-in navigation before and after it, on both destinations.
    _ = try await js("sessionStorage.setItem('probe-shell','1');return true")
    var chromeSnapshots: [[String:Any]] = []
    for (index, destination) in ["projects","settings","projects","settings"].enumerated() {
        try await click(".design-nav-item[href=\"/\(destination).html\"]")
        try await waitFor("first "+destination+" navigation") {
            try await js("return location.pathname==='/\(destination).html' && !!window.qaPageChrome && !!document.querySelector('.design-account img')?.naturalWidth") as? Bool==true
        }
        let early=try await js("""
            qaSampleChrome();
            const box=document.querySelector('.design-account img').getBoundingClientRect();
            return {x:box.x,y:box.y,w:box.width,h:box.height,released:qaPageChrome.released};
            """) as! [String:Any]
        guard early["released"] as? Bool==false, let x=early["x"] as? Double,let y=early["y"] as? Double,
              let width=early["w"] as? Double,let height=early["h"] as? Double,width==40,height==40 else {throw failure("Early account geometry")}
        let config=WKSnapshotConfiguration()
        config.rect=CGRect(x:x,y:y,width:width,height:height)
        func captureAvatar(_ name:String) async throws -> Data {
            let image=try await view.takeSnapshot(configuration:config)
            guard let data=image.tiffRepresentation,let rep=NSBitmapImageRep(data:data),
                  let png=rep.representation(using:.png,properties:[:]) else {throw failure("Avatar snapshot")}
            try png.write(to:support.appendingPathComponent(name+".png"))
            return png
        }
        let first=try await captureAvatar("chrome-\(index)-early")
        _ = try await js("qaReleaseProfile();return true")
        if destination=="settings" {
            try await waitFor("Settings binding") {try await js("return !!document.querySelector('#account-name')?.value") as? Bool==true}
        } else {try await waitFor("Projects tile") {try await js("return !!document.querySelector('.design-tile')") as? Bool==true}}
        let last=try await captureAvatar("chrome-\(index)-settled")
        let trace=try await js("qaSampleChrome();return qaPageChrome") as! [String:Any]
        guard first==last, (trace["samples"] as? Int ?? 0)>0, (trace["violations"] as? [String])?.isEmpty==true else {throw failure("Changing \(destination) navigation: \(trace)")}
        chromeSnapshots.append(["page":destination,"photoSame":true,"trace":trace,"rect":[x,y,width,height]])
        try save("pageNavigation",chromeSnapshots)
    }
    _ = try await js("sessionStorage.removeItem('probe-shell');return true")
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
        let chromeRoot = content.superview!
        let actionPoint = chromeRoot.convert(NSPoint(x:content.bounds.maxX-56,y:content.bounds.maxY-40),from:content)
        guard let drag=chromeRoot.hitTest(chromeRoot.convert(dragPoint,from:content)), String(describing:type(of:drag))=="HeaderDragArea",
              let actionHit=chromeRoot.hitTest(actionPoint), actionHit === view || actionHit.isDescendant(of:view)
        else {throw failure("Title bar drag region overlaps editor actions")}
        let minimise = window.standardWindowButton(.miniaturizeButton)
        minimise?.performClick(nil)
        try await waitFor("minimise") { window.isMiniaturized }
        window.deminiaturize(nil)
        try await waitFor("reopen minimised window") { !window.isMiniaturized }
        window.makeKeyAndOrderFront(nil)
        let green = window.standardWindowButton(.zoomButton)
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
            guard let root=content.superview else {return false}
            return root.hitTest(root.convert(NSPoint(x:38,y:content.bounds.height-40),from:content)) === window.standardWindowButton(.closeButton)
        }
        try save("windowHover",try await measureWindowHover(window, directory:support))
        try save("windowLifecycle",["dragRegionHitTest":true,"minimiseAndReopen":true,"greenButtonAction":true,"fullScreenRoundTrip":true])
    }
    try save("conversationPhotosLoaded",4)
}
