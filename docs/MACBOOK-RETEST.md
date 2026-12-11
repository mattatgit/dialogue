# MacBook acceptance and Stage 3 retest

## Current candidate · V2.0.5 (20006)

### Focused MacBook retest, 6 December 2026

**Matt accepted V2.0.5, build 20006, for every case he exercised on his MacBook.** The installer came from commit `1b9c164c793e38d2fb19a1487c290cdee5c35d94`. Install verified that the office installer and its Dropbox copy matched SHA-256 `3fb44d763aa797ad4990a66ef6c901ede2b546ff86b45f4854c70c93b768680b` (402,351,870 bytes). Matt confirmed installation. The installed bundle version was not independently inspected on the laptop.

| Matt checked | Observed result |
| --- | --- |
| Reopen after replacing the app | The prototype, conversation, avatar and connected GPT-6.2 Sol selection were present. |
| Foreground window controls and project tiles | The native symbols appeared on hover and cleared on exit. Tiles grew slightly, showed a soft shadow and returned to their resting appearance. |
| Projects → Settings → Projects | Both transitions were clean. The Settings heading stayed out of the top bar and the account block stayed in place. |
| Add and remove an image | Selecting an image in the native chooser produced a recognisable thumbnail. The × removed it. |
| Select and Area comments | The selected headline and the content inside a large marked area stayed visible while commenting. Matt did not record whether the large Area used the sidebar. |
| Existing conversation and Settings | Dialogue replies were pale blue, user messages were neutral and the saved avatar was fully opaque. Username showed the caret. The model dropdown showed hover feedback and opened and dismissed without a blue ring. |

Build’s 216 passing automated tests and packaged fixture checks are recorded separately. Matt’s retest used the existing conversation and avatar without submitting a new model request. Live progress, stop/retry, History Restore and provider interpretation of attachments remain outside this manual result. Earlier MacBook passes for the app icon, editor navigation, History bounds and Settings scrolling still stand.

**Future polish.** Matt wants staged attachments to use Centaur’s established visual treatment. The picker, thumbnail and removal flow passed. The online update feed, signing and clean-machine distribution checks remain separate work. This acceptance covers the focused internal candidate.

### Retest procedure

1. Quit Dialogue. Open **Dialogue-2.0.5-Internal-arm64.dmg**, drag Dialogue into Applications, choose **Replace**, then reopen it.
2. Hover over each traffic light. All three native symbols should appear together and clear when you move away. Try once with Dialogue in front and again after clicking another window. Check that the controls still work at their familiar positions.
3. In Projects, move over a tile and then its neighbour. The hovered tile should grow about 3% and show a soft shadow. With Reduce Motion enabled, only the shadow should change. The tile and its menu should both still open.
4. Open your existing prototype. Your messages should be neutral and Dialogue’s replies pale blue. Click **+ → Add a file**, choose a landscape or portrait image and check that you can recognise the whole picture beside its filename. Remove it with **×**. You can do this without sending a message.
5. Open **Create** or **Rename**. Click in the name field, type a few letters, then use Tab and Shift-Tab. Text fields should show the caret. Buttons and menus should show subtle keyboard feedback. Cancel the dialog. The same focus treatment applies to Settings and the conversation and annotation inputs.
6. Switch between Projects and Settings a few times. The account block should stay in place, with your saved picture, and the top bar should stay free of a transient Settings heading.
7. In Build mode, use Select on an element and draw an Area near the lower edge. The comment should leave the target visible. A large selection can put the comment in the conversation sidebar. Try zooming or resizing with a comment open, then cancel it.
8. In Settings, move the pointer off your avatar. The saved photo should be fully visible, including after reopening Dialogue. Hovering exposes the change-photo action. Cancelling the native picker should preserve your photo.

This internal candidate keeps the existing profile and app identity. To roll back, quit and replace the app with the V2.0.4 installer.

## Previous candidate · V2.0.4 (20005)

Quit Dialogue, open **Dialogue-2.0.4-Internal-arm64.dmg**, drag **Dialogue** into **Applications** and choose **Replace**. Look for Matt’s new icon in Applications, in the Dock while Dialogue is running, and under **Dialogue → About Dialogue**. Then continue with steps 2–4 of the V2.0.3 MacBook checklist below.

The build renders the original SVG with the bundled Chromium, generates the ten standard and Retina icon representations, and registers the resulting native resource before signing. The 1024 px image extracted from the installer matched the source render pixel-for-pixel, including its transparent corners. Finder’s icon service, the running application and About Dialogue resolved the new artwork. macOS supplied its standard presentation in each case.

The internal disk image and installed bundle passed verification. All 216 application tests passed with zero skipped. The installed app and the previous V2.0.3 app each reopened the same disposable project, conversation and fixture connection. The two bundles have identical web application files, profile name, bundle identity and update settings.

Installer size is 403,098,520 bytes. SHA-256 `efa29bcd607317365b962cb1c36ebbd949c541c6639cc410043ed0d72388048c`.

## Previous candidate · V2.0.3 (20004)

This internal build follows Matt’s MacBook retest of V2.0.2 at `d8c42c7399e7752ad9381e56b29ec202e08b1cd0`.

### What to check on the MacBook

1. Quit Dialogue with Command-Q. Open **Dialogue-2.0.3-Internal-arm64.dmg**, drag **Dialogue** into **Applications**, choose **Replace**, and reopen it.
2. In Projects, click the existing Laptop test tile. The white panel should move smoothly into the editor. Watch the top bar for the old text or mode switch. Repeat once. With macOS Reduce Motion enabled, the editor should open directly.
3. Check the red, yellow and green controls in the integrated header. Try dragging the empty middle of the header, minimising, and going into and out of full screen. The system manages the controls in full screen.
4. View the oldest checkpoint in History and choose **Back to conversation**. The preview should keep its rounded boundary. Close the window with the red button and reopen Dialogue. Your project, conversation and photo should be there. These checks need no model request.

### Changes and evidence

- Project opening uses the Figma tile’s click timing of 100 ms with ease-out. The prototype link has no destination frame assigned in Figma. We used the existing Projects panel and editor canvas as the two layout positions. This entry animation runs once per editor document and respects Reduce Motion. [Projects in Figma](https://www.figma.com/design/YXlBjYhWIS1sfu8cffH5un/Dialogue?node-id=389-6183)
- The local server now sends the editor’s appearance in the initial HTML. The shared canvas and conversation listeners load before the editor announces the project. This also fixes a startup race reproduced on the second project open during native testing.
- The new first-frame regression reproduced legacy breadcrumbs, the mode switch and toolbar controls in V2.0.2. Chromium rendered the complete 100 ms transition in V2.0.3 with no legacy controls detected. Under Reduce Motion the canvas stayed still. Blocking the editor module produced a retry instruction and kept the hosted controls hidden.
- In the packaged WKWebView, the test Mac’s window was occluded and WebKit suspended its animation clock. Sampling the actual animation at 0, 50 and 100 ms gave canvas left edges of 216, 298.16 and 336 pt. The visible MacBook check above covers how the transition feels.
- AppKit supplies the window buttons and their actions. At 1100 × 650 and 900 × 560 pt, native hit testing found their centres at (38, 40), (58, 40) and (78, 40) from the content’s top left. The OS supplies 14 × 14 pt controls. The old locations were clear. Minimise/reopen, the green-button action, full-screen round trip, header drag-area hit testing, and red-button close with process exit passed.
- Current and oldest History transitions retained their clipping and heading selection. Four WKWebView snapshots across View and Back had zero yellow backdrop pixels outside the rounded prototype. The reopened project loaded the author’s photo on all four disposable messages.
- The full application suite passed 216/216, with zero skipped. The native WebKit gate passed. The installed app and bundled OMP 19.2.1 passed static and managed edits, Select/Area/Arrow context, offline dependency installation, preview interaction, failed-build recovery, restore and reopen with a local fixture provider. Matt’s last observed real-provider edit remains the earlier Notes → Sketch change. Working-progress text remains manually unobserved.
- Disk-image verification, strict bundle signature verification and bundled-tool portability checks passed. The test update feed took V2.0.2 to V2.0.3 and back to V2.0.2 with the disposable managed project and fixture connection intact.

The internal Apple Silicon installer for macOS 26+ is 402,965,928 bytes. SHA-256 `61cca02b07eb96666a7823785cc62d18b90fcefdfd7c2010f4fa8e476da06e0b`.

## Earlier candidate · V2.0.2 (20003)

6 December 2026. The baseline was V2.0.1/20002 at `0ed7fc4415643d8584d5a5bff068416f059d9479`. Matt verified on his MacBook that his project, conversation, avatar and GPT-6.2 Sol connection survived replacement. He selected a photo in the native chooser and made a successful Notes → Sketch edit. He confirmed that History replaced the conversation and that the oldest and current states were correct. He saw a brief backdrop flash on View and Back to conversation. He did not use Restore. His new chat message still showed initials. He did not notice the progress text during the edit.

### What changed

- Conversation reads now resolve each author’s current photo by stable member ID and project workspace. Existing and new messages reflect photo changes. A removed photo falls back to initials. A missing or former member keeps the recorded author attribution. Reading the conversation and fetching the image still require the existing permissions.
- The canvas measures each incoming static preview before revealing it. Managed previews appear on load. A static page that prevents measurement offers **Show full page**. Notices and navigation use the active preview channel. Select now always enables or disables the toolbar button, even when the annotation layer also carries the selected tool name.
- Expanded navigation uses a 32 pt icon slot and a common label edge. The compact editor uses the same slots. The Figma Share chevron has its own 24 pt slot. The original Send arrow points up, at its designed proportions in a 32 pt button, in both composers. App menus align their entries to the left. The native menu controls keep system presentation.
- Settings includes the Passkey row alongside the avatar, the stored key count, and an explanation of local Mac sign-in. The local app’s startup session comes from the Mac. Shared account passkey enrolment and workspace invitations remain unavailable here. The invitation row uses the Figma icon and identifies the actual workspace.
- The scrollable Settings panel now fits the visible height. The native window integrates its title bar with the web header, keeps the system window buttons and has a draggable header region clear of the actions. Startup also fits the saved window to the available screen.

### Evidence

| Check | Result |
| --- | --- |
| Full application suite | 215 passed. Zero failures or skips. Includes worker supervision, account access, chat photo changes/removal, live activity, pointer and keyboard submission, and browser wheel scrolling. |
| Chat, installed runtime | Four existing messages displayed the test user's uploaded photo in actual WebKit. The installed runtime reopened the profile and returned the correct image for each author. Two members with the same name, a missing ID, a removed member and a different workspace were also exercised. |
| History, native paint comparison | With first layout deliberately delayed, V2.0.1 showed 9,527 sampled backdrop pixels on View and 8,849 on Back to conversation. The corrected candidate showed zero in both pending snapshots and both first measured snapshots. Both settled transitions preserved the 22 pt radius and Select targeted the same heading. Browsing preserved the checkpoint list. |
| Settings on a laptop-sized native window | At 1100 × 650 and 900 × 560, the old final control extended 16 pt past the visible window at maximum scroll. In the new build its lower edge was 68 pt above the window bottom at both sizes. Native Tab reached Grid opacity at both sizes. The Chromium wheel-input check reached it at 900 × 560. |
| Native window and controls | Genuine close, minimise and zoom buttons were enabled. Resize, minimise/reopen and a full-screen round trip passed. Hit testing confirmed the drag region excludes the editor action. The compact rail and canvas did not overlap at 900 pt wide. |
| Interface dimensions | Native WebKit measured Share at 88 × 32 pt, chevron at 24 × 24 pt and the upright send glyph at approximately 7.86 × 10.67 pt. All Share menu entries aligned to the leading edge. Expanded navigation labels shared x = 64 pt. |
| Installed workflow | Bundled OMP 19.2.1 with a disposable provider created a project, edited via Select, Area and Arrow, installed dependencies, ran a managed preview, recovered from a failed build and restored a checkpoint. Managed interaction and reopening passed. |
| Installer and updater | DMG checksum and post-use app signature verified. The signed local test feed updated V2.0.1 to V2.0.2, then the previous app reopened the same managed project, conversation and fixture connection after rollback. |

The installer is an internal Apple Silicon macOS 26+ build, 402,818,222 bytes. SHA-256 `971e2fa36e333772de041996d0f4ca65ca9bc4e8d2b5b8c8cfbcf42cf7cb632f`. Developer ID signing and notarisation remain distribution work. No new real-provider request was made. Working-status evidence comes from the slow fixture. Screen captures that come from WebKit contain the web content area; AppKit window behavior was checked separately.

### Matt’s short retest

1. Quit Dialogue. Open **Dialogue-2.0.2-Internal-arm64.dmg**, drag Dialogue into Applications and choose **Replace**. Open your existing project. Your photo should now appear on the message where you asked to rename Notes to Sketch. You can check it without sending another message or uploading the image again.
2. Open History, view the oldest checkpoint, then choose **Back to conversation**. Watch the outside edge during both transitions. The colored backdrop should stay inside the prototype.
3. Compare the left navigation in Projects, Settings and the editor. Open the project tile menu and the Share dropdown. Check the chevron and text alignment. Type a few letters to see the upward send arrow, then clear the input. The same arrow appears on a canvas comment.
4. Open Settings and resize the window to your usual laptop size. Check the Passkey row and workspace invitation row. Use the trackpad to reach Grid opacity and the space below it. Drag the integrated header and try the normal Mac window controls.

The remaining design queue includes the project-tile hover, picker/Rename/Create focus styling, and the Design systems empty or unavailable state. The earlier V2.0.1 record below is retained for provenance. Its deferred list describes that earlier candidate.

## Earlier candidate · V2.0.1 (20002)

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
| Model connection dialogs | Matt requested a future visual and interaction polish pass after using Workspace Pilot 2.1.2 on 11 December. Review the connection screens together. He reported no specific sign-in failure. |
| Editor actions | Check the Share chevron proportions, placement and dropdown alignment. |
| Design systems | Decide how its unavailable or empty state should appear. Advanced management remains deferred. |
| Test-build differences | The Stage 2 two-model list and restricted wording belonged to its scripted provider. Matt confirmed free-form editing and GPT-6.2 Sol in the installed V2.0.0 app. |

The original Figma references cover Projects 389:6183, Build 391:7387, Interact 405:7265, Settings 396:5888 and Create 396:6264. [Dialogue V2 designs](https://www.figma.com/design/YXlBjYhWIS1sfu8cffH5un/Dialogue?node-id=389-5246)
