# Dialogue V2.0.0 for Mac

6 December 2026 · Internal acceptance candidate · `codex/v2-mac-application`

## Install and try it

1. On an Apple Silicon Mac with macOS 26 or later, open **Dialogue-2.0.0-Internal-arm64.dmg**. Drag **Dialogue** to **Applications**, eject the disk image, then open Dialogue from Applications. Keep any earlier installer for rollback.
2. Open Settings, choose ChatGPT under the model connections and open the sign-in page. Complete sign-in in your usual browser, return to Dialogue, and choose an available model. The new app has a separate profile. Existing Dialogue checkouts and their provider connections keep their own data.
3. In Projects, create **Dock study**. Ask for a three-button dock that shows which button is selected. Click a button in Interact. In Build, draw an Arrow to a button and ask for a colour change. Check the preview and the conversation.
4. Choose **Dialogue → Quit Dialogue** or press **⌘Q**. Reopen from Applications. Check the conversation and open History to inspect the earlier design. Click the version beneath your name to open Settings → App.

The installer has an ad-hoc app signature. Public distribution requires a Developer ID Application certificate with its private key on the build Mac and a working notary service profile. Gatekeeper behaviour for downloaded copies is a distribution gate. Keep system security settings enabled and record any installation prompt for Install. [Apple Developer ID](https://developer.apple.com/developer-id/) · [Apple notarisation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

## What runs locally

The Finder application is a thin AppKit host using system WebKit. It starts the existing Node server on a private loopback session, opens Projects when the server is ready, and owns the server through a pipe. Backend shutdown drains supervised workers before replacement. The native window accepts update actions only from the application's top frame. Prototype content uses a separate preview origin. The installed app uses the normal OMP tool workflow and discovered provider models. The scripted provider and filesystem-driven UI controls are confined to the test harness.

| Included | Version or source |
| --- | --- |
| Node.js / npm | 24.20.0 / 11.19.0 |
| OMP | 19.2.1, Apple Silicon executable |
| Git | 2.56.1, with bundled templates and external helpers |
| Worker interpreter | CPython 3.13.18 |
| Verification browser | Chrome for Testing headless shell 153.0.8010.12 |
| Native updater | Sparkle 2.10.1 |

Runtime inputs are pinned by SHA-256 in [the build manifest](../mac/runtimes.json). npm dependencies use the existing lockfile. Dependencies and notices travel with the app. The host passes a small environment to the bundled engine. The Mac-local trust policy admits known project seeds and requires a separate trust decision for executable copies or imports. Same-user trusted execution still has the user's filesystem privileges, no hard Mac memory limit and a known deliberately detached-child cleanup limitation.

Settings, model selection, credentials, recent conversations, Git revisions and drafts live outside Applications, under `~/Library/Application Support/Dialogue Internal/`. Backend startup logs rotate there. Grid preferences are recorded per local identity so they survive a changed loopback port. No legacy data is imported. Production workspace onboarding, passkeys, synchronisation and external sharing are deferred.

## Updates and recovery

Settings → App uses Sparkle with Ed25519-signed archives. The version chip shows an available update. Settings shows bytes downloaded, extraction, installation and errors. The old backend must finish cleanup before replacement. The relaunched app compares both its version and internal build number with the pending receipt before displaying success.

This installer uses a loopback acceptance feed. With the feed offline, checking for updates will report a connection error. It does not offer public updates. The QA bundle has a different application identifier and disposable profile. The release packaging command supports a separate HTTPS feed, Developer ID signing, notarisation and stapling. These steps require Matt's signing setup and a dedicated production Sparkle key.

To roll back internally, quit Dialogue, move the current app aside in Finder, and drag the previous **Internal** app into Applications from the retained installer. Reopen it and check the project and conversation before discarding the newer app. Keep the Application Support directory. The acceptance pair exercises two releases with the same compatible data format. A future release that changes that format needs its own backward-compatibility or backup/restore test.

## Reproducing the checks

Use disposable directories and a logged-in macOS GUI session. The build machine needs the Swift toolchain. The installed application carries its runtime.

- Build with `python3 mac/build.py --cache CACHE --out OUT --version 2.0.0 --build 20000 --public-key PUBLIC_KEY --feed FEED_URL`. Omitting both distribution credentials produces the clearly labelled internal candidate. For a production candidate supply both `--identity` and `--notary-profile`.
- Run `npm test` with the pinned development environment and `DIALOGUE_TEST_MAC_LAUNCHD=1`. Run the existing WebKit gate with `scripts/webkit-gate/Try Dialogue WebKit.command --check`.
- Run `python3 mac/tests/portability.py /path/to/Dialogue.app` on the build Mac. It checks native library and runtime search paths, symlink containment, clean-environment tool versions and bundled Git helper resolution.
- Run `node mac/tests/workflow.cjs /path/to/Dialogue.app /private/tmp/FRESH_PROFILE create` on an installed copy. It uses bundled OMP with a local synthetic provider, verifies annotation context and actual writes, runs a managed project and checks recovery. Use the same arguments ending in `verify` after replacement.
- Generate a disposable signing key with `node mac/review-feed.cjs key PRIVATE_DIR`. Keep that directory separate from the app and feed. Build QA versions 2.0.0/20000 and 2.0.1/20001 with `--acceptance --acceptance-root /private/tmp/FRESH_PROFILE`, their public key and `http://127.0.0.1:46333/appcast.xml`. Run `node mac/tests/update.cjs /private/tmp/NEW_INSTALL /private/tmp/FRESH_PROFILE OLD_DMG NEW_DMG PRIVATE_DIR /path/to/Sparkle/bin/sign_update`. It stages a real installation, serves a signed update, verifies the relaunched application, and reinstalls the older bundle before checking the data again.

## Baseline and acceptance

Stage 2 ended at `codex/v2-local-design`, `9c4452a0e6917b000e5eef94bc3b36c03a79af50`, with 214/214 tests passing and zero skipped. Matt and Architecture deferred comprehensive visual acceptance. The Stage 2 Finder review used a scripted provider with a limited vocabulary. Managed previews support Area and Arrow; Select requires static browser output. [Stage 2 record](LOCAL-DESIGN-ACCEPTANCE.md)

Stage 3 acceptance ran on an Apple M4 Pro Mac mini with macOS 26.5. The package was installed from its verified DMG into a disposable Applications folder. The standalone workflow used an empty profile, a system-only input PATH, and the tools inside the app. A fresh macOS installation on a second machine remains a manual release check.

| Check | Evidence |
| --- | --- |
| Regression | 214 passed, zero failed or skipped, including native launchd, trust and recovery. |
| Installed environment | All six command-line tools reported their pinned versions or bundled npm version. All 169 symlinks stayed inside the app. Native load commands and runtime search paths across 54 binaries passed the portability audit. |
| Real worker execution with a fixture provider | The bundled OMP wrote files for a new dock and three anchored edits. Actual npm installation, managed preview interaction, a failed build, restoration and independent Chromium verification exercised the installed runtime. The original working preview survived the failed build. |
| Browser authentication | The inherited native OMP browser flow redeemed a synthetic code through the loopback callback in the external browser fixture. No URL paste. No paid inference or personal account access. A fresh ChatGPT login in the installed app and a small live edit remain manual. |
| WebKit and worker lifecycle | Projects, Build and Settings loaded. The standalone WebKit lifecycle check released the application and preview listeners with zero owned registrations remaining in 2,382 ms on quit, 97 ms on abrupt exit, and 84 ms on the following quit. |
| Update and rollback | The installed QA app opened a managed dock with the fixture provider offline and clicked its button in WKWebView. Sparkle installed the signed V2.0.1 QA DMG and confirmed the new build and version chip. Rollback reinstated V2.0.0. Both launches preserved the same six requests, seven checkpoints, latest revision, selected model, fixture login and saved grid. The wrong-archive signature failed verification and the app signatures verified after use. |

The installed-window test exposed a transport restriction that the standalone WebKit harness and Chromium did not reproduce. The bundle now permits HTTP for the generated subdomains of `preview.localhost`. External provider pages still require HTTPS. An earlier candidate also demonstrated that deferred AppKit termination could strand a window after the backend had exited. Quit now drains the backend in the normal run loop and requests termination again after completion. The portability audit caught Git looking for helpers at the filesystem root; the bundled Git entry point now resolves both helpers and templates relative to itself. The packaged worker interpreter disables bytecode caching to preserve the signed app contents. The Mac backend checks model readiness on sign-in, explicit check or edit; opening an existing project no longer competes with an automatic model probe for the installation worker slot.

For the subsequent MacBook findings, V2.0.1 fixes, test coverage and retest steps, see the [MacBook retest](MACBOOK-RETEST.md).

## Release and next decision

Internal DMG SHA-256: `db404b076776d022af3bf7efc05fc4aec9acfc4463146859ebebcccb4808bb12` (400,405,160 bytes). Keep the installer and evidence together. The update test uses a disposable profile and preserves the application signature after workload execution. The final installed workflow also checks that the saved managed preview opens while its provider is offline.

After Install and Matt accept the Finder launch, browser callback, canvas interaction and a live edit, Architecture can consider Stage 4: invitation-based, passkey-first workspace identities and membership, followed by two-device project synchronisation with owner-only editing and conflict recovery. Validate those with disposable workspaces on both Macs before moving any real work.

## Preview windows in 2.0.7 (build 20008)

On 10 December 2026 the affected project’s OMP tool trace showed Swift commands creating a WKWebView in an NSWindow, bringing it in front and capturing its contents. The stock verifier in 2.0.6 already used the bundled headless Chromium and a private debugging pipe. A packaged replay without the agent-created helper produced no Chromium window.

Packaged Mac project agents, installs and development servers now run with a narrow macOS profile denying the desktop services used to present windows and open applications. Project instructions direct the agent to leave visual verification to Dialogue. The app, provider sign-in and Dialogue’s own headless verifier keep their existing launch paths. Device-local project admission is still required. This policy addresses normal project jobs on the supported Mac and provides no general confinement guarantee.

The canvas keeps its last verified revision during an edit. The owner’s managed server runs from a frozen worktree when the budget permits. On constrained configurations an already displayed document stays on the canvas while its server is paused. Cancel or quit interrupts a pending checkpoint browser and waits for worker cleanup. A successful managed revision has its own preview origin.

| Office Mac acceptance | Result |
| --- | --- |
| Native window reproducer | An external WindowServer observer saw the control helper's WKWebView window. The identical helper presented zero windows inside the packaged agent, install and preview workers. |
| Real build and edit | Two authorised GPT-6 Sol requests through a disposable packaged AppKit/WKWebView QA build. The first produced an interactive Signal desk card. The follow-up changed its heading, button and colour. The button responded before and after. The canvas retained the old frame in all 1,648 sampled animation frames before switching once. Both revisions verified. |
| Desktop and cleanup | Metadata sampling detected no Swift, Chromium or agent window during either edit. The foreground monitor during the edit observed Dialogue. Both live verification browsers completed and the temporary worker registry was empty after quit. |
| Final internal package | The local provider fixture exercised actual OMP writes, npm, a managed server, all three comment tools, a failed render, restore, cancellation during browser verification and quit during browser verification. The managed preview URL remained available during the pending revision. All nine browser records settled and all transient worker registrations were removed. App signature and disk image verified. |
| Regression suite | 225 passed, zero failed or skipped. Interactive provider sign-in was covered by inherited tests. A fresh human login and a second physical Mac were outside this test. |

To repeat the packaged checks on a Mac desktop, run the following with a fresh disposable profile under `/private/tmp`. The second command deliberately shows one small control window for one second.

```sh
node mac/tests/workflow.cjs "$APP" "$PROFILE" preview-lifecycle
node mac/tests/background-windows.cjs "$APP" "$PROFILE"
```

### Prototype viewport

Local previews use the canvas width and height in CSS pixels for responsive layout. Canvas zoom magnifies that layout without changing its media queries. At 100%, one prototype CSS pixel occupies one canvas CSS pixel. Oversized artboards can be scrolled.

For a fixed artboard, set an optional `"viewport": {"width": 1440, "height": 900}` in the revision’s `.dialogue/preview.json`. Use the intended device or design-frame size. A modal can keep its own intrinsic dimensions inside a responsive page. Existing recipes use responsive layout automatically.

Dialogue sends the viewport to the agent and verifies each checkpoint with the same logical dimensions captured at submission, applying a new artboard size if the revision declares one. Responsive previews follow subsequent window resizes. Headless requests without a canvas use a 1280 × 800 desktop viewport. Artboard settings travel with the revision through History and duplication.

Internal build 2.0.8 (20009) was checked with the packaged runtime, a disposable model provider and an instrumented AppKit/WKWebView window. The saved Figma modal measured 408 CSS pixels across both window sizes. A 320 × 568 phone and a 1440 × 900 desktop retained their artboards. A website changed from two columns in an 843px canvas to one at 637px. All four were checked at 50%, 100% and 150%. Native Select, Area and Arrow submissions preserved their viewport coordinates. The bundled agent’s context and headless PNG dimensions matched for follow-up edits in all four projects.

## Agent conversation acceptance, 10 December 2026

Dialogue Internal 2.0.9 (20010) uses the bundled OMP 19.2.1. The starting point was 2.0.8 (20009), commit `1c9c1f8`, including the device-local Figma reader, headless verification and per-revision canvas viewport.

The editor acknowledges a submission before model preparation or Figma retrieval. One working reply shows phases from Figma retrieval, OMP message and tool events, the managed runner, and checkpoint verification. The labels use a small public vocabulary. Discussion streams assistant prose as it becomes available. File-changing requests show their final response after Dialogue has checked the revision. A failed verification preserves the draft and the previous verified preview.

The public phase mapping, progress-card lifecycle, cancellation during preparation and discussion response conventions adapt Centaur's integrated V0.4.3 implementation. Dialogue retains its own OMP command, web conversation and native preview. [Centaur activity mapping](https://github.com/mattatgit/Centaur/blob/237106a5a9e61ba871f2adc5f85c444e3bf289e1/gtk4/embedding/agent_activity.py) · [Centaur discussion conventions](https://github.com/mattatgit/Centaur/blob/237106a5a9e61ba871f2adc5f85c444e3bf289e1/prompts/tasks/discussion-and-history.md)

Design questions with recognised conversational phrasing get the existing read-only tool policy. Ambiguous requests use the agent's normal intent instructions. OMP restores the working directory recorded in a session. Dialogue resumes a matching session and supplies recent public conversation and saved reference locations when changing working directories. This handover is bounded to sixteen turns and 32 KB. Streamed thoughts and tool arguments are excluded. Progress events can be shorter than a display refresh.

### Designer check

1. Quit Dialogue, open **Dialogue-2.0.9-Internal-arm64.dmg** and drag **Dialogue** to **Applications**. Open the app and create a disposable project.
2. Attach a reference image and a Figma frame. Ask which action should have the most emphasis. Watch the working reply, then check History for an unchanged project.
3. Ask Dialogue to implement one suggestion. Compare the final reply with the verified canvas and try the changed interaction.
4. Stop another request, then use Retry on the stopped message. Quit and reopen to check the conversation and latest verified revision.

The automated acceptance used the packaged OMP, WebKit canvas and local provider and Figma fixtures. The linked candidate record separates those results from real-account testing. This is an internal ad-hoc build for Apple Silicon on macOS 26 or later. The separate Workspace Pilot 2.1.0 (20100) remains the candidate for the two-Mac authentication and recovery gate.
