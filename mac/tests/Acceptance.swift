// Included only in the uniquely identified QA bundle. The normal candidate has
// no test commands, environment overrides or filesystem-to-WebKit interface.
import AppKit
import WebKit

// The QA bundle records the result of clicking a known disposable prototype.
@MainActor func observeAcceptancePreview(_ configuration: WKWebViewConfiguration) {
    let navigationProbe = """
    if(['/settings.html','/projects.html'].includes(location.pathname) && sessionStorage.getItem('probe-shell')==='1') {
      const realFetch=window.fetch.bind(window);
      let ready;
      const gate=new Promise(resolve=>ready=resolve);
      const trace=window.qaPageChrome={samples:0,frames:0,violations:[],released:false};
      window.qaReleaseProfile=()=>{trace.released=true;ready()};
      window.fetch=async(input,options)=>{
        if(new URL(input instanceof Request?input.url:input,location.href).pathname==='/api/auth/session')await gate;
        return realFetch(input,options);
      };
      const sample=()=>{
        if(!document.body || !document.querySelector('.design-nav') || !document.styleSheets.length) return;
        const nav=document.querySelector('.design-account'), r=nav?.getBoundingClientRect();
        if(!r || !r.width) return;
        trace.samples++;
        if([...document.querySelectorAll('.page-head,.sidebar')].some(e=>e.getClientRects().length))trace.violations.push('legacy chrome');
        if(document.querySelectorAll('.design-account').length!==1 || !nav.querySelector('img')) trace.violations.push('missing saved profile');
        if(trace.first && (r.x!==trace.first[0] || r.y!==trace.first[1]))trace.violations.push('account moved');
        trace.first??=[r.x,r.y];
      };
      const observer=new MutationObserver(sample);
      observer.observe(document,{childList:true,subtree:true});
      const frame=()=>{trace.frames++;sample();if(!trace.released) requestAnimationFrame(frame)};
      requestAnimationFrame(frame);
      window.qaSampleChrome=sample;
    }
    if(location.pathname === '/workspace.html') {
      const trace = window.qaNavigation = {samples:0,legacy:[],left:[],duration:0,finished:false,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches};
      const sample = () => {
        if(!document.querySelector('.review-header')) return;
        trace.samples++;
        const canvas=document.querySelector('.review-canvas');
        if(canvas && trace.left.length<100) trace.left.push(canvas.getBoundingClientRect().left);
        for(const selector of ['.review-header .review-mode-switch','.review-crumb','.review-home','.review-top-actions','.review-canvas > .grid-toggle']) {
          if(document.querySelector(selector)?.getClientRects().length && !trace.legacy.includes(selector)) trace.legacy.push(selector);
        }
        if(document.querySelector('[data-load-state]')?.innerText === 'Loading workspace…') trace.legacy.push('loading text');
      };
      const observer = new MutationObserver(()=>{if(document.readyState !== 'loading') sample()});
      observer.observe(document,{childList:true,attributes:true,subtree:true});
      const frames = () => {sample();if(performance.now()<2000) requestAnimationFrame(frames)};
      requestAnimationFrame(frames);
      setTimeout(()=>observer.disconnect(),2000);
      addEventListener('animationend',event=>{
        if(event.animationName==='open-project'){trace.duration=event.elapsedTime*1000;trace.finished=true;sample()}
      });
    }
    """
    configuration.userContentController.addUserScript(WKUserScript(source:navigationProbe,injectionTime:.atDocumentStart,forMainFrameOnly:true))
    let probe = """
    if (window === top) {
      addEventListener('message', e => {
        if (e.data?.dialogueQA === 'frame-state') document.documentElement.dataset.qaFrame = e.data.label;
        if (e.source === document.querySelector('iframe')?.contentWindow && e.data?.dialogueQA === 'managed-button') {
          document.documentElement.dataset.qaManaged = e.data.label;
        }
      });
    } else if (location.hostname.endsWith('.preview.localhost')) {
      parent.postMessage({dialogueQA:'frame-state',label:document.title+' '+document.body?.innerText.slice(0,75)}, '*');
      const button = document.querySelector('button');
      if (document.querySelector('h1')?.textContent === 'Managed dock' && button) {
        button.click(); parent.postMessage({dialogueQA:'managed-button',label:button.textContent}, '*');
      }
    }
    """
    configuration.userContentController.addUserScript(WKUserScript(source:probe,injectionTime:.atDocumentEnd,forMainFrameOnly:false))
}

@MainActor private var observing = false

@MainActor func runAcceptance(view: WKWebView,origin: URL,support: URL,version: String) {
    guard !observing else {return}; observing = true
    Task {
        let commandFile = support.appendingPathComponent("test-command.json")
        let reportFile = support.appendingPathComponent("native-status.json")
        var last: [String:String] = [:]
        var phases: [String] = []
        var initiated = false
        while true {
            try? await Task.sleep(for:.milliseconds(250))
            guard let url = view.url, url.host == origin.host, url.port == origin.port else {continue}
            do {
                let page = try await view.evaluateJavaScript("""
                  (()=>({path:location.pathname,version:window.dialogueAppVersion||'',phase:window.dialogueUpdate?.phase||'',
                    detail:window.dialogueUpdate?.text||'',project:document.querySelector('.design-tile')?.innerText||'',
                    managed:document.documentElement.dataset.qaManaged||'',frame:document.documentElement.dataset.qaFrame||'',
                    editor:document.body.className, ready:String(window.DialogueWorkspace?.ready??''), load:document.querySelector('[data-load-state]')?.innerText||'',
                    embedded:String(!!document.querySelector('iframe')?.getAttribute('src')),chip:document.querySelector('.design-account small')?.textContent||''}))()
                  """) as? [String:String] ?? [:]
                let command = (try? JSONDecoder().decode([String:String].self,from:Data(contentsOf:commandFile))) ?? [:]
                if let phase = page["phase"], phases.last != phase {phases.append(phase)}
                if page != last {
                    var report: [String:Any] = page;report["phases"]=phases;report["process"]=ProcessInfo.processInfo.processIdentifier
                    try JSONSerialization.data(withJSONObject:report).write(to:reportFile,options:.atomic)
                    last=page
                }
                guard command["version"] == version else {continue}
                if command["operation"] == "editor", page["path"] == "/projects.html" {
                    _ = try await view.evaluateJavaScript("document.querySelector('.design-tile a')?.click();true")
                }
                if command["operation"] == "retest" {
                    try? FileManager.default.removeItem(at:commandFile)
                    do { try await runMacRetest(view:view,origin:origin,support:support) }
                    catch { try? String(describing:error).write(to:support.appendingPathComponent("retest-error.txt"),atomically:true,encoding:.utf8) }
                }
                if command["operation"] == "close-window", let close=view.window?.standardWindowButton(.closeButton) {
                    close.performClick(nil)
                    return
                }
                if command["operation"] == "quit" { NSApp.terminate(nil);return }
                if command["operation"] == "update" {
                    if page["path"] != "/settings.html" {
                        view.load(URLRequest(url:origin.appendingPathComponent("settings.html"))); continue
                    }
                    let ready = try await view.evaluateJavaScript("!!document.querySelector('.mac-update-row button:not(:disabled)')") as? Bool
                    if ready == true, page["phase"] == "available" || (!initiated && ["idle","current","failure"].contains(page["phase"] ?? "")) {
                        initiated=true
                        _ = try await view.evaluateJavaScript("document.querySelector('.mac-update-row button').click();true")
                    }
                }
            } catch { continue }
        }
    }
}
