# Stage 4A workspace pilot

6 December 2026 · Implemented locally on `codex/v2-workspaces` · Hosted and two-Mac acceptance pending

The separate workspace service handles passkey identity, membership and invitations. The Mac pilot opens the system browser for authentication and exchanges a short-lived code bound to the initiating session. The device credential stays in Keychain. The new target has its own app name, bundle ID, Application Support directory and per-account subdirectories. It cannot install an update from the internal V2.0.5 feed. The existing app and hosted V1 retain their identities.

## Current loopback candidate

| Check | Result on the Mac mini |
| --- | --- |
| Pilot package | **2.1.0 / 20100**, arm64 macOS 26.5, internal ad-hoc signature. Disk-image checksum verification and strict recursive app signature verification passed. The bundle identifies as `studio.idealogue.Dialogue.WorkspacePilot`, uses its own profile and has no updater feed. |
| Installer | `Dialogue-2.1.0-WorkspacePilot-arm64.dmg`, 403,096,541 bytes. SHA-256 `1ba2b1f34c8cccaaa15f41d982a8a903c2117fe29ac073fd4c7b9000ea31a150`. |
| Browser return | The real onboarding page in Chromium automatically returned to the production Swift listener and exchanged the code. An incorrect state left the legitimate return usable. Exact-port binding, one-time exchange, cancellation, expiry and listener shutdown passed. Two disposable browser profiles completed the invitation workflow using virtual passkeys. |
| Session storage | Save, update, reopen in another process, sign out and confirm absence all passed using a disposable file-based Mac Keychain. An initial default-Keychain fixture timed out. Acceptance now isolates its store and disables interactive prompts. The installed app’s normal Keychain prompt and physical passkeys remain part of manual acceptance. |
| Recovery | The SQLite restore fixture reopened a confirmed owner with their passkey, cleared restored sessions and return codes, rejected an old invitation and withheld a removed member’s credentials and membership. A mismatched review did not produce a database. Offsite encrypted restore and independent recovery custody require Install’s evidence. |
| Full suite | **224/224 passed**, zero skips, 21.3 s, native launchd coverage enabled. The first full run passed 223/224 with an `ENOTEMPTY` error removing a runner fixture’s attempts directory. The runner suite passed 17/17 in isolation and the complete rerun passed. The default Mac host and the entitlement-backed host also type-checked. |
| Physical and hosted acceptance | Pending. This candidate is for the isolated private trial with disposable accounts after Install clears the HTTPS, resource and offsite backup checks. Stage 4B remains gated on the two physical Macs. |

## Original 4A baseline evidence

| Check | Result |
| --- | --- |
| Sign-in and membership | SQLite and WebAuthn integration tests passed for team and solo creation, single-use invitation acceptance, cancellation, expiry, a competing acceptance, joining with an existing account, removal and persistence across service restart. The account has an opaque ID and a display name. |
| Browser workflow | Two disposable Chromium profiles used the actual onboarding pages, a virtual platform passkey and a second virtual roaming key. The owner created a workspace, registered and tested a spare, cancelled a new invitation and generated another. A second identity used that invitation and saw both members. The test consumed no model calls. |
| Recovery and devices | A personal owner signed in with the independently registered spare and recovered the same account. A designated administrator recovered another member after explicit authorisation. Old credentials and sessions stopped working. Proof-key and state checks, single exchange, expiry and per-device revocation passed. Independent physical custody still needs a human test. |
| Existing app | Full application suite on Apple Silicon, macOS 26.5, with native launchd tests enabled. **221 passed, 0 failed, 0 skipped**. The unchanged Stage 3 release remains V2.0.5/20006. [Full regression output](evidence/stage-4a-suite.txt). |
| Native app | The pilot Swift host compiled and linked as a native arm64 executable against AppKit, WebKit, AuthenticationServices, Security and the existing Sparkle framework. The default host also type-checked. The signing probe found an Apple Development identity, no matching pilot provisioning profile and no development account available to Xcode. Keychain persistence in the signed pilot and the installed app-link round trip are pending. |
| Live infrastructure | Read-only check at 17:18 Melbourne. V1 nginx was active, its last nightly backup unit reported success, the root disk had 34 GiB free and the V1 app volume had 2.1 GiB free. The proposed pilot service was inactive, with its port unused. Install verified the identity hostname at all three authoritative nameservers and Google DNS after Matt added its record. The subsequently approved local-viewer decision removes the need for a preview DNS record. |
| Backup capacity | Matt reported 519.2 MB across 191 current B2 files. Account-wide retained versions, current daily download usage and the available allowance for a separate encrypted V2 backup and restore still need verification. |

[Welcome screen](evidence/stage-4a-welcome.png) · [Create workspace](evidence/stage-4a-team.png) · [Join workspace](evidence/stage-4a-join.png)

## Approved pilot return and preview decisions

Matt and Architecture approved browser-first sign-in for the private pilot on 6 December. The app opens the default browser at the workspace origin. After the user chooses Connect, the browser returns a one-minute code to a short-lived listener bound to numeric IPv4 loopback on that Mac. A random state identifies the attempt. The service binds the code to the fresh browser session, the S256 proof and the exact callback port. Only the initiating app holds the verifier. The app exchanges the code over HTTPS and saves the revocable device session in the local macOS Keychain. The listener closes on completion, cancellation, timeout or app exit. A pilot distributed through the existing internal ad-hoc route may prompt for Keychain access after an app replacement. This needs observation on the two physical Macs. [IETF native app recommendations](https://www.rfc-editor.org/rfc/rfc8252.html#section-7.3) · [Apple on Mac keychains](https://developer.apple.com/documentation/technotes/tn3137-on-mac-keychains)

The signed Universal Link route and its provisioning-profile checks remain available for release validation. Developer ID distribution, signed link handling, the online updater and clean-machine validation remain release gates. The pilot’s separate bundle, profile and account directories protect the accepted internal app.

The sole hosted V2 origin is `workspace-test.idealogue.studio`. No further DNS records are required for the pilot. Stage 4C will store verified browser output privately. An authorised viewer’s Mac must download only inert output, validate its manifest and digests, then render on a local origin isolated by project and revision from other previews, native APIs and privileged endpoints. Passive viewing must work with the owner offline. A project without suitable output shows that passive viewing is unavailable. Public sharing and its separate browser site remain Stage 5 work.

## Reproduce the local checks

The full suite uses the pinned development environment, disposable identities, two browser profiles and the Mac launchd test flag. The workspace test runs the same Swift listener and session-store code compiled into the app. Browser fixtures exercise real WebAuthn operations with virtual authenticators. The native Keychain fixture uses a newly created private test keychain across separate processes.

For an unhosted browser-only fixture, set the following variables in a disposable directory. The admission link printed by the second command should stay in the test browser.

```sh
export DIALOGUE_WORKSPACE_DATA="$(mktemp -d)"
export DIALOGUE_WORKSPACE_PORT=4291
export DIALOGUE_WORKSPACE_ORIGIN=http://localhost:4291
node workspaces/start.cjs admit
node workspaces/start.cjs
```

Build the separate private app with `python3 mac/build.py --workspace-loopback --version 2.1.0 --build 20100 --cache CACHE --out FRESH_DIRECTORY`. The installed app always opens the fixed HTTPS pilot origin. The independently provisioned release test can still use `--workspace-profile PROFILE --identity SIGNING_IDENTITY`.

## Two-Mac acceptance with Install

**Preflight.** Install verifies the exact service revision and lockfile, the dedicated TLS certificate, isolated service account/port/storage, resource caps, V1 health, actual B2 headroom, independent recovery custody and an offsite restore with revocations reconciled. An isolated identity restore procedure and reproducible fixture are included. [Operator recovery procedure](../infra/workspaces/RECOVERY.md)

1. With enrolment open for the disposable trial, install **Dialogue Workspace Pilot** beside the existing Dialogue app on both Macs. Record OS versions, app build and default browsers.
2. On Mac A, open a disposable admission link in the default browser, create a personal or team workspace, register a passkey, and add and test the independently held recovery key. Launch the pilot and choose **Connect** in the browser. The app should open the account automatically.
3. Quit and reopen the app. Confirm that it opens the same account. Try cancelling a new sign-in and retrying from the Workspace menu on a fresh staging profile.
4. On Mac B, sign in to that same disposable account with an authorised passkey. Confirm automatic return and the second device session. Sign the second device out from Mac A and verify it asks for authentication on reopening. Keep independent custody of the recovery key.
5. Exercise the second disposable identity in a separate OS/browser profile. Open an invitation and dismiss it before accepting. Check that previewing leaves it usable, Cancel revokes a newly issued link, Done keeps it active, and a successful enrolment consumes it exactly once. Confirm expired, revoked and used-link messages and the two identities’ different membership permissions.
6. Exercise personal-owner recovery with the independently held spare and member recovery with the designated administrator. Verify that earlier credentials, invitations and device sessions affected by recovery are denied. Record outcomes without codes, tokens or personal credentials.

**Stage gate.** Physical passkey use, persistent sign-in, cancellation, invitation enrolment, revocation and recovery must be evidenced on two Macs before 4B begins. The owner-offline passive viewing test belongs to 4C.

## Figma references across Macs

The Mac reader has a separate internal candidate and a live-provider acceptance record. For Stage 4B, synchronise the canonical Figma URL and display label with the message. On Mac B, open the synced project with no Figma token and check the chip, conversation and previously verified preview. A new read on an authorised editor must use that user's own device credential. Inspect the transfer manifest for exclusion of credentials, local Figma attachments and temporary access URLs. Reopen on both Macs and check the reference still points to the original node. This cross-device check remains outstanding. [Mac Figma acceptance](STAGE-4-FIGMA.md)
