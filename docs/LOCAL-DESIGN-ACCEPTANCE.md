# Dialogue V2 on Mac · Local design acceptance

5 December 2026 · Stage 2 · `codex/v2-local-design` · accepted WebKit baseline `333a5c13f94f`

The local workflow is ready for Matt and Saori to review with disposable projects. The gallery, editing conversation, checkpoint history, owner permissions and independent duplication work on one Mac. The existing web frontend, Node server, OMP integration, Git working copies and launchd workers are still the application. The Swift/AppKit host is a compatibility harness.

## Try it in your browser

1. In Finder, double-click [Try Dialogue V2.command](../scripts/Try%20Dialogue%20V2.command). On this development Mac it opens your external browser at [the local review address](http://127.0.0.1:4382). Keep the Terminal window open. Choose **Continue as Designer**.
2. In Projects, choose **Create**, name it **Dock study** and enter **Create a prototype**. When the dock appears, choose **Interact** and click **Notes**. The prototype should show **Notes selected**.
3. Switch to **Build**, choose **Area**, drag around the dock, and enter **Use blue**. The annotation should clear, the comment and reply should appear in the conversation, and the preview background should turn blue.
4. Open **History** in the conversation header. View the first checkpoint and return to the current one. Try **Introduce a failed build**. The blue preview should stay usable and History should retain the failed checkpoint. Restore the first checkpoint and check that the later ones are still listed.
5. Press Return in the launcher's Terminal window to quit. Double-click the same file again. Reopen the project and check its conversation, current design and history.
6. In **Settings → Workspace members → Manage**, switch to **Teammate**. Open Dock study. You can interact with it and read the conversation. Choose **Duplicate**, review the local trust prompt, then try **Use orange** on the copy. The original should keep its colour. The Projects tile menu offers the same Duplicate action.

The review command uses the existing launcher, its own Application Support folder (`Dialogue V2 Review Fixture`), two local identities and a scripted provider. The example phrases above are meaningful to that provider. This profile survives restarting. It needs the development checkout and its Nix environment. Matt’s existing Dialogue profile, model selection and Deui files are separate.

## What changed

- **Projects and editing.** One private Git origin, linked working copy, ownership record and conversation per V2 project. The agent receives instructions to classify an initial design as Prototype or Website. Projects include a thumbnail, creator and edit time. A comment, image or Figma reference stays in the same conversation. Cancel and retry reuse the existing request machinery. Select applies to static browser output. Managed content supports Area and Arrow.
- **Autosave.** Agent edits create private Git checkpoints. Verification uses a separate checkout of the exact commit. Chromium renders the actual published artifact, checks for page and asset errors, and captures the thumbnail before the latest verified pointer advances. A failed edit leaves the draft and previous working preview available. Restore appends a checkpoint. After an interrupted verification or a crash with changes still on disk, the next owner open reconciles the draft. No network Git publish is involved.
- **Teammate access.** The server enforces project ownership on mutations and limits teammate preview grants to the latest verified output. A managed-only project shows a passive-viewing-unavailable message and can still be duplicated from its verified source. The owner's managed preview is leased while the editor is visible.
- **Duplication and trust.** Both controls create a new origin, owner, project ID and private history from the same verified tree. The copy has a fresh conversation and records its provenance internally. Only known app-created seeds receive automatic local admission. Copies need explicit admission tied to their generated origin, filesystem identity and seed revision. Device-local receipts are kept outside Git. Legacy imports and terminal routes are unavailable in the V2 profile.
- **Settings.** Profile, passkeys, avatars, model discovery, member-specific provider connections and browser-first ChatGPT authentication reuse the existing implementations. The UI displays a human-readable development version. Invitations, updates, external sharing and export are visibly unavailable at this stage.

## Preview contract

A V2 static recipe can publish a directory, for example `{"version":1,"kind":"static","browserOutput":{"directory":"site"}}`, or an explicit list such as `{"files":["index.html","app.js","style.css"]}` inside `browserOutput`. The entry is relative to the browser output. Without a declaration a V2 static recipe exposes only its HTML entry. Keep private source, configuration, unbuilt inputs and credentials outside the public directory.

For a build, use `kind:"bundle"`, a finite `start` command such as `npm run build`, and an explicit `browserOutput` such as `{"directory":"dist"}`. For owner-only managed rendering, use `kind:"server"`, `transport:"socket"`, and an exact `browserRoutes` list including the entry. The server listens on `DIALOGUE_PREVIEW_SOCKET`. The proxy forwards declared page and asset reads and strips query data and credentials. The old TCP development-server recipe needs adaptation before V2 use. Legacy static recipes with assets loaded dynamically should declare those assets explicitly before V2 migration. Immutable browser copies remain independent of subsequent draft edits.

Install and preview workers receive development-tool environment variables and a per-project private home. OMP retains its separate member credential environment. This addresses accidental publication and credential inheritance. Trusted native programs still have the Mac user's filesystem privileges. Deliberately detached descendants and hard Mac memory limits remain outside the worker guarantee.

## Validation on the Apple Silicon Mac

| Check | Evidence |
| --- | --- |
| Full applicable suite | 214 passed, zero failed or skipped, with native launchd enabled. Covers the inherited agent, auth, conversation, worker and historical preview regressions as well as the V2 cases. |
| Preview separation | Disposable synthetic configuration alongside public assets, an undeclared source file, a replaced asset symlink, path containment, a sealed revision, a bundle, a managed Unix socket, different project homes, and missing synthetic provider markers in both install and preview processes. |
| End-to-end editing | Actual Dialogue server, Chromium, native workers and Git with a scripted OMP provider. Project creation, Area edit, real button interaction in the updated prototype, image acknowledgement, Figma chip staging, activity, stop/retry, failure recovery, history and independent copies. |
| Ownership and recovery | Two fixture identities. Server rejected teammate editing, admission, restoration, renaming, deletion and historical preview access. A teammate could read the conversation, interact and duplicate. Both copies needed local trust. A changed seed was denied admission and invalidated an existing receipt. The original survived both copy edits. After a forced server exit, the viewer saw the previous revision and the owner recovered the draft and earlier history. A managed-only viewer request created no worker. |
| Native WebKit | V2 Projects, Build and Settings rendered in the AppKit host. WebKit and Chromium agreed on interaction and focus in the static and managed fixtures. The WebKit gate exercised static Select, both canvas annotations, resized coordinates, keyboard reload and distinct preview origins. |
| Authentication and lifecycle | Real OMP completed automatic browser callback and token exchange against a disposable local provider. The native host quit, crashed and relaunched with listener release and zero remaining supported worker registrations. The review Finder command created a project and recovered it and its session after Return-to-quit and relaunch. |

No real-provider sign-in, billable inference or live Figma retrieval was used for the designer workflow. The two outstanding manual checks are visible-window animation and an external browser completing a real provider login with a separate test account. In the scripted review, **Wait for cancellation** keeps the working avatar visible until stopped. For the optional real sign-in check, run `"./scripts/Try Dialogue V2.command" --provider-review` from this checkout. It opens port 4383 with pinned native OMP and its own empty model home in `Dialogue V2 Provider Review`. In Settings choose ChatGPT, complete sign-in in the external browser with a test account, and confirm the connection updates without pasting a URL. Quit with Return. Only the tester supplies provider credentials. The original default-browser/Bumpr observation is recorded in the [native gate report](MACOS-WEBKIT-GATE.md).

The Nix development shell runs the full regression with `DIALOGUE_TEST_MAC_LAUNCHD=1 npm test`. Run `"scripts/webkit-gate/Try Dialogue WebKit.command" --check` from the checkout to reproduce the separate native gate. The fixtures create their own temporary data and model profiles.

[Projects](evidence/local-design/projects.png) · [Empty state](evidence/local-design/projects-empty.png) · [Create](evidence/local-design/create-project.png) · [Build](evidence/local-design/build.png) · [Interact](evidence/local-design/interact.png) · [History](evidence/local-design/history.png) · [Teammate](evidence/local-design/viewer.png) · [Settings](evidence/local-design/settings.png) · [Native results](evidence/local-design/native-results.json)

## Next decision

Review the local workflow and complete the two manual checks. After approval, Stage 3 can package the existing Node/OMP runtime behind the thin WebKit host, validate external authentication and clean quit on a second Mac, then test signed installation, update and rollback with user data kept separate. Include the known Documents-folder worker-startup issue in clean-machine acceptance. Real legacy migration, production workspace authentication, cross-Mac coordination, sharing and export remain later work.
