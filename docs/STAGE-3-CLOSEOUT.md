# Dialogue V2.0.5 Mac closeout

6 December 2026 · Internal Apple Silicon pilot · Ready for isolated Stage 4 work

Matt accepted every case he exercised on his MacBook. Build found no open functional blocker to beginning the workspace pilot. The working installation and the local-only edition remain recoverable independently of that pilot. [Matt’s acceptance record](MACBOOK-RETEST.md)

## Recoverable baseline

| Item | Verified value |
| --- | --- |
| Internal release | V2.0.5, build 20006, macOS 26 or later |
| Release branch and source | `codex/mac-acceptance-fixes` at `1b9c164c793e38d2fb19a1487c290cdee5c35d94` |
| Accepted branch tip | `2ef40b9ce3b1900a75a8c083f7620c71073772bd`. Its only change from the release is the MacBook acceptance document. The checkout was clean. |
| Retained installer | `Dialogue-2.0.5-Internal-arm64.dmg`, 402,351,870 bytes. Build rechecked SHA-256 `3fb44d763aa797ad4990a66ef6c901ede2b546ff86b45f4854c70c93b768680b`. |
| Rollback | With Dialogue quit, replace the app with the retained V2.0.4 internal installer. Both editions reopened the same disposable profile in packaging checks. Keep the Application Support profile when replacing the app. |

The installer, candidate manifest, signature checks and installed-workflow logs are together in the office Mac’s [release evidence](</Users/DI_matt/Documents/Codex/Dialogue V2.0.5 Mac acceptance 2026-12-06/Evidence/candidate.json>). The [Install handback](</Users/DI_matt/Repositories/dialogue-integration/infra/acceptance/2026-12-06-stage3/RETEST-2.0.5-HANDOFF.md>) records transfer verification and the limits of laptop observations.

## What passed

| Requirement | Evidence |
| --- | --- |
| Normal agent and preview workflow | Matt used real ChatGPT and GPT-6.2 Sol in the installed app during the Stage 3 series to create a prototype, make visible Select, Area and Arrow edits, and continue the conversation. On V2.0.5 he confirmed the prototype, conversation, avatar and connection survived replacement. The V2.0.5 packaged workflow used bundled OMP 19.2.1 and a local provider fixture for edits, npm install and managed-preview interaction. |
| Preview and worker boundaries | The suite exercised browser-output containment, symlinks, revision separation, restricted worker environments and trusted worker admission. Passive viewers receive verified browser output. Managed-only projects without suitable output cannot start a viewer-side development server. Mac workers retain same-user privileges. Deliberately detached grandchildren remain a documented cleanup limit. |
| Autosave, history and duplication | Tests recovered a draft and last good preview after failure, restored a checkpoint while retaining later history, reopened the conversation, and exercised two identities and both Duplicate entry points. Matt viewed an older checkpoint on his MacBook and returned to the current prototype. |
| Install, update and rollback | Matt installed the replacement DMG and reopened his work. The release artifact and ad-hoc bundle signature passed office checks. Earlier signed Sparkle test-feed updates and rejection of an incorrectly signed archive exercised the updater. The V2.0.5 packaging check exercised rollback compatibility. |
| Fresh regression run | On the accepted branch tip, Apple Silicon macOS 26.5, the pinned development environment ran the complete `npm test` suite in a disposable home with native launchd tests enabled. **216 passed, 0 failed, 0 skipped, 0 cancelled**, exit 0. The packaged-release run also passed 216/216. [Fresh run](evidence/stage-3-closeout.txt) |

## Carry forward

- **Distribution.** Public update delivery, Developer ID signing and notarisation, and formal clean-machine acceptance are outstanding. The existing internal update feed was tested under controlled conditions. Qualify the Stage 4 test identity and associated-domain entitlement before claiming Universal Links work on an installed Mac.
- **Manual coverage.** Live progress, stop/retry, actual Restore and provider interpretation of an attachment were outside Matt’s final manual check. The fresh run used disposable fixtures. Matt’s MacBook report confirms installation and use; independent installed-bundle inspection on that laptop remains outstanding.
- **Visual polish.** Matt wants the staged attachment to adopt Centaur’s visual treatment. Native picking, thumbnail display and removal passed. This can follow the workspace work.

Stage 4 testing should use a separate app identity, profile and service. Matt’s laptop project, his office Deui draft and both existing provider connections stay in their original profiles.
