# Stage 2A · Mac WebKit compatibility gate

5 December 2026 · Dialogue Build to Architecture & Design

**Original gate verdict at 333a5c1.** Stage 2B paused here for preview isolation. Architecture subsequently accepted the gate and approved the corrections. [Completed Stage 2 and current acceptance](LOCAL-DESIGN-ACCEPTANCE.md)

 The existing web editor and interactive prototypes run in a thin AppKit/WKWebView host. Keep WebKit as the host candidate. Two inherited server behaviours need a decision before a second identity uses a saved prototype.

| Boundary | Finding from the current implementation | Proposed acceptance condition |
| --- | --- | --- |
| Browser-visible files | A static recipe may select the repository root. The preview server checks path containment and regular-file status, then serves files inside that root. It has no distinction between browser assets and private project configuration in the same directory. Separate browser origins protect the editor’s DOM, but cannot protect files served on the prototype’s own origin. [Static serving](../server/preview-proxy.js#L145) · [Runner target](../server/runner.js#L153) | Serve a verified revision’s declared browser output from a separate preview directory or asset manifest. Include a private fixture alongside legitimate assets and require that only declared assets are eligible. Keep the owner’s draft and editing files separate from teammate preview delivery. |
| Managed processes | Install and preview commands receive a copy of the application process environment. The Mac backend passes it to the worker, including its HOME and any remaining provider variables. Dialogue removes certain secrets at startup, but the child still inherits the owner’s environment by default. Exact repository admission and launchd cleanup serve different purposes. [Runner environment](../server/runner.js#L167) · [Mac worker launch](../server/macos-workers.js#L96) | Pass an explicit development-tool environment and a separate disposable or project-specific home to install and preview workers. Keep model access in the member’s agent. Retain explicit admission for executable code. These measures reduce accidental exposure. A trusted process running as the Mac user still has that user’s filesystem privileges. |

These are source-review findings. The experiment used two disposable projects and isolated provider profiles. It did not inspect personal secrets or demonstrate that an actual credential was disclosed.

### Checks on Matt’s Mac

The branch is `codex/v2-local-design`, based on `ddcf4ddd392dd5d4bd8845c67d1f374d44cc6277`. The host used system WebKit and AppKit on ARM64 macOS 26.5. The reference used the existing Chromium driver. The harness reused Dialogue’s account fixtures, actual HTTP server, trusted workers, preview proxy, runner, OMP 19.2.1 and launcher. Application runtime code was unchanged.

| Check | Result |
| --- | --- |
| Render and interact | The Projects gallery loaded with its web fonts. Both engines rendered the static and managed-server fixtures. The same button changed state and the same input received focus. The editor and preview had distinct origins. The parent could not read the iframe document, and the fixture exposed no native message handlers. |
| Comment and reload | Native WebKit input opened Select, Area and Arrow on static content. Area and Arrow worked on managed content. V1 leaves Select unavailable for managed HTML because the proxy passes that HTML through without the inspection script. Native typing reached the attached comment field. A 50-point drag stayed within two points at both tested sizes. A real file edit reloaded each preview, as did the R shortcut. |
| Compare with Chromium | At 1280 × 880, remote WebKit reported a hidden window and a CSS transition paused at time zero. Its first capture showed the canvas 8 points from the left. Finishing CSS transitions in the test host placed it at 344 points, matching Chromium with the comment sidebar visible. The original and settled captures are retained separately. Visible-window animation timing still needs Matt’s check. |
| External OAuth | A WKWebView link dispatched to an independent Chromium process with an empty profile. The local provider fixture redirected to the real OMP listener. Token exchange and automatic completion succeeded without pasting a URL. The default-handler attempt was accepted by macOS, but the loopback page received no visit while Bumpr was unattended. Live provider sign-in and inference were outside this test. |
| Quit and recover | The AppKit host owned the existing launcher via a pipe. With a real managed preview running, normal quit released both listeners and all worker registrations in 826 ms. Killing only the disposable host did so in 49 ms. A third launch acquired a new instance and quit in 74 ms. |
| Regression | The full inherited suite passed **209/209** with native launchd enabled, zero skipped. It includes account auth, model discovery, sessions, worker identity, recovery, cancellation and shutdown. The separate WebKit, external-callback and lifecycle fixtures also passed. |

[Projects screenshot](evidence/macos-webkit-gate/projects.png) · [WebKit Arrow comment, original](evidence/macos-webkit-gate/arrow-comment.png) · [WebKit, settled](evidence/macos-webkit-gate/arrow-settled.png) · [Chromium comparison](evidence/macos-webkit-gate/chromium-arrow.png) · [Machine-readable results](evidence/macos-webkit-gate/results.json)

### Hands-on check

1. Double-click [Try Dialogue WebKit.command](../scripts/webkit-gate/Try%20Dialogue%20WebKit.command) in Finder. It opens an expendable static project with the existing editor and a test identity.
2. Choose **Comment → Arrow**, drag across the preview and type in its attached box. Check that the conversation sidebar is visible. Choose **Interact**, click **Choose** and press **R**.
3. Close the WebKit window to quit the fixture and its local server. For a reproducible automated run, execute `"scripts/webkit-gate/Try Dialogue WebKit.command" --check` from the Stage 2 checkout.

### Architecture decision

Approve the two preview boundaries above for Stage 2. For managed-only projects, decide what a teammate may open when the saved revision has no independently runnable browser output. The recommended default is to expose the last verified browser output and label a managed-only revision unavailable for passive viewing until it has one. Retain the owner’s trusted live workflow. Decide whether managed Select is required before the two-person pilot or whether Area and Arrow, with clear tool availability, are sufficient.

The V2 gallery, owner and teammate editors, autosave, restore, duplication and Settings acceptance remain pending. The screenshots show the inherited UI. Once the boundary checks and Stage 2 designer workflow pass, Stage 3 can address the signed ARM64 Mac host, packaged dependencies, DMG installation and Sparkle update/rollback. Preserve the existing worker-startup observation under Documents for packaging acceptance.
