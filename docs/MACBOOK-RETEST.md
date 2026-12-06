# MacBook acceptance and Stage 3 retest

6 December 2026 · Internal V2.0.1, build 20002 · Apple Silicon, macOS 26+

## What Matt established

Matt used V2.0.0/20000 on his MacBook. Browser sign-in and GPT-6.2 Sol worked. He created a prototype, changed it with Arrow, Select and Area, saw the working avatar animate, and reopened the same design and conversation with the model still connected. The oldest verified checkpoint showed the original design. The first pale-blue Area request had no apparent effect and lacks a captured reply or diff. The subsequent explicit yellow request succeeded. Matt reported no warning opening that copy of the installer.

The detailed observations, photo and references are in the Install checkout under `infra/acceptance/2026-12-06-stage3/BUILD-HANDOFF.md` and `infra/acceptance/2026-12-06-stage2b/`.

## Focused fixes

- **File selection.** The old AppKit host provided a WebKit UI delegate with no file-panel implementation. Dragging an image and the browser automation that sets a file input directly both bypass that delegate. The Mac app now presents a native open sheet for the application's own profile and composer pages. Avatar selection allows one PNG, JPEG or WebP. Composer selection supports multiple compatible files. Cancel returns no selection. The prototype frame has no access to the picker through this delegate.
- **History.** The header control replaces the conversation contents in the existing rail. Checkpoints are newest first, with separate current-preview and viewing indicators. View inspects a revision. Restore still asks for confirmation and retains later revisions. Back to conversation returns to the current design. An unsent message stays in the composer.
- **Returning to the current preview.** Changing editor mode used to clear the measured frame bounds and corner radii, even when reusing the same document. Measurements now belong to the loaded preview channel. Returning remeasures the active document and discards obsolete preview responses. A disposable yellow-backdrop prototype exercises both same-document and older-revision returns. Matt's photograph identifies the symptom; it does not identify the exact revision originally selected.
- **Live progress.** V2 now reads the active request's bounded activity file when serving a conversation. Only known working labels reach the response. Raw tool arguments, output, model reasoning and sidecar summaries cannot become the working label. Capacity waiting and post-edit verification retain their own states. The UI continues to poll the running request and settles on completion, failure or cancellation.

## Verification of V2.0.1

- The full application suite passed all 214 tests on Apple Silicon macOS 26.5, with zero failures or skips. A slow disposable request displayed **Reading project files** and **Editing project files** before cancellation and retry.
- In an instrumented copy of the Mac app, both the latest-checkpoint return and the oldest-checkpoint return retained the same 290 × 566 host rectangle and 22 px rounded clip at the measured test window size. A selection at the same point reached the heading in each case. The latest return reused the preview URL. The older return changed documents. Viewing preserved the project history.
- The avatar click and Space key opened the native image chooser with the intended file types. Cancel kept the stored avatar. The composer opened its multiple-file chooser. A test image dropped through WebKit was stored and survived upgrading and reverting. The browser suite covers a supplied file reaching storage. Choosing a specific file in the macOS system sheet remains a manual check.
- The installed application used bundled OMP 19.2.1 with a local fixture provider to edit a project, receive all three annotation types, install dependencies, interact with a managed preview, retain a last-good build after failure, and restore a checkpoint. The disposable profile included a saved model connection, four static checkpoints and four requests. Both V2.0.1 and the previous V2.0.0 could read that project and the newly saved avatar.
- The WebKit lifecycle checks released the app and preview listeners after quit and abrupt exit, with zero worker registrations left. The runtime audit passed for 54 native files and 169 internal links. The installed app's signature verified after use.
- The signed test update installed V2.0.1/20002 over V2.0.0/20000 and relaunched. Reinstalling V2.0.0 reopened the same managed project, conversation and fixture connection. The signature check rejected the wrong archive. Both reinstalls preserved the data directory.
- The downloadable internal DMG is 402,201,608 bytes. SHA-256 `0c8c50c482504020c0ff653b97ff9463b3cb2c5a431298bd939327b28948fd6c`. All new checks used disposable profiles and local provider fixtures. Matt's real-provider observations above apply to V2.0.0.

## Quick MacBook retest

1. Quit Dialogue, open the V2.0.1 Internal DMG and drag Dialogue into Applications. Replace the earlier app. Keep the original DMG. Reopen your existing project and check that the conversation, avatar and connected model remain available.
2. In Settings → Profile, click the avatar and cancel the sheet. The avatar should stay the same. Focus the avatar with the keyboard, press Space, and select your existing avatar image if you want to keep the same photo. Verify it appears after quitting and reopening. In the composer, **+ → Add a file** opens the file picker.
3. With the rounded prototype open, choose History and view the newest checkpoint. Choose **Back to conversation**. Repeat with the oldest checkpoint. The current yellow prototype should retain its rounded edge and a Select click on the heading should target the heading. Browsing requires no Restore.
4. During your next ordinary edit, watch the working text. A longer run can show the files being read or edited. The messages reflect events, so a short request can finish between updates.

This release uses the existing internal bundle identity, Application Support location, worker trust rules and Sparkle public key. Keep the current Application Support directory when replacing or rolling back the app. The internal feed is for controlled testing. Developer ID signing, notarisation and public updates are outstanding distribution work.

## Visual findings retained for the design pass

| Area | Open work |
| --- | --- |
| Navigation and project tiles | Compare sidebar icon/text alignment with Figma and verify the tile hover is perceptible. |
| Menus and keyboard focus | Check the effective left alignment of menu items. Give the model picker, Rename and Create Name controls their designed keyboard-focus appearance. |
| Settings | Reconcile the username/passkey column and avatar layout. Polish the workspace member row and disabled invitation control. Production passkeys and invitations are deferred. |
| Editor actions | Check the Share chevron proportions, placement and dropdown alignment. |
| Design systems | Decide how its unavailable or empty state should appear. Advanced management remains deferred. |
| Test-build differences | The Stage 2 two-model list and restricted wording belonged to its scripted provider. Matt confirmed free-form editing and GPT-6.2 Sol in the installed V2.0.0 app. |

The original Figma references cover Projects 389:6183, Build 391:7387, Interact 405:7265, Settings 396:5888 and Create 396:6264. [Dialogue V2 designs](https://www.figma.com/design/YXlBjYhWIS1sfu8cffH5un/Dialogue?node-id=389-5246)
