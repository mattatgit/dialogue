# Stage 4A workspace pilot

6 December 2026 · Implemented locally on `codex/v2-workspaces` · Hosted and two-Mac acceptance pending

The separate workspace service handles passkey identity, membership and invitations. The Mac pilot opens the system browser for authentication and exchanges a short-lived code bound to the initiating session. The device credential stays in Keychain. The new target has its own app name, bundle ID, Application Support directory and per-account subdirectories. It cannot install an update from the internal V2.0.5 feed. The existing app and hosted V1 retain their identities.

## Acceptance evidence

| Check | Result |
| --- | --- |
| Sign-in and membership | SQLite and WebAuthn integration tests passed for team and solo creation, single-use invitation acceptance, cancellation, expiry, a competing acceptance, joining with an existing account, removal and persistence across service restart. The account has an opaque ID and a display name. |
| Browser workflow | Two disposable Chromium profiles used the actual onboarding pages, a virtual platform passkey and a second virtual roaming key. The owner created a workspace, registered and tested a spare, cancelled a new invitation and generated another. A second identity used that invitation and saw both members. The test consumed no model calls. |
| Recovery and devices | A personal owner signed in with the independently registered spare and recovered the same account. A designated administrator recovered another member after explicit authorisation. Old credentials and sessions stopped working. Proof-key and state checks, single exchange, expiry and per-device revocation passed. Independent physical custody still needs a human test. |
| Existing app | Full application suite on Apple Silicon, macOS 26.5, with native launchd tests enabled. **221 passed, 0 failed, 0 skipped**. The unchanged Stage 3 release remains V2.0.5/20006. [Full regression output](evidence/stage-4a-suite.txt). |
| Native app | The pilot Swift host compiled and linked as a native arm64 executable against AppKit, WebKit, AuthenticationServices, Security and the existing Sparkle framework. The default host also type-checked. The signing probe found an Apple Development identity, no matching pilot provisioning profile and no development account available to Xcode. Keychain persistence in the signed pilot and the installed app-link round trip are pending. |
| Live infrastructure | Read-only check at 17:18 Melbourne. V1 nginx was active, its last nightly backup unit reported success, the root disk had 34 GiB free and the V1 app volume had 2.1 GiB free. The proposed pilot service was inactive, with its port unused. Install verified the identity hostname at all three authoritative nameservers and Google DNS after Matt added its record. Access to the separate preview DNS zone remains pending. |
| Backup capacity | Matt reported 519.2 MB across 191 current B2 files. Account-wide retained versions, current daily download usage and the available allowance for a separate encrypted V2 backup and restore still need verification. |

[Welcome screen](evidence/stage-4a-welcome.png) · [Create workspace](evidence/stage-4a-team.png) · [Join workspace](evidence/stage-4a-join.png)

## Apple decision

The approved direct app-link route needs Associated Domains. Apple’s macOS capability matrix marks that capability for the paid Apple Developer Program and Developer ID, with no mark for the free account. Apple lists a US$99 annual fee or local equivalent. Matt approved trying his existing team and has no paid membership. Xcode returned “No Accounts” and no matching profile. Build referred the choice to Matt and Architecture. A browser-first native callback using a loopback address would be a change to the approved gate. It has not been substituted for the signed test. [Capability matrix](https://developer.apple.com/help/account/reference/supported-capabilities-macos/) · [Programme fees](https://developer.apple.com/help/account/membership/program-enrollment/) · [HTTPS app callback](https://developer.apple.com/documentation/authenticationservices/aswebauthenticationsession/callback/https(host:path:))

## Private preview DNS decision

Matt lacks access to the Route 53 zone for the approved preview wildcard. The verified identity hostname is sufficient for 4A. A wildcard sibling under `idealogue.studio` would place executable prototype content on the same browser site as accounts and V1. Build proposed that the cloud serve private, verified browser files to an authorised Mac as data. The existing per-preview local origin would render them while the owner is offline. No project development server, public link, extra domain or nameserver change is needed for that option. Architecture review is pending before 4C.

## Reproduce locally

Run the following from this branch with the pinned Node environment and installed dependencies. These commands use a new, disposable directory. The admission link printed by the second command admits one workspace owner and belongs only in the test browser.

```sh
export DIALOGUE_WORKSPACE_DATA="$(mktemp -d)"
export DIALOGUE_WORKSPACE_PORT=4291
export DIALOGUE_WORKSPACE_ORIGIN=http://localhost:4291
node workspaces/start.cjs admit
node workspaces/start.cjs
```

Open the printed link. Choose **Create a workspace** or **Use Dialogue solo**. Supply a test name and use a disposable passkey. Register and test a separately held recovery key before issuing an invitation. Choose **Invite to workspace**, then **Cancel** to revoke a trial link or **Done** to keep it active. Use a separate browser profile for the second identity. For a device test, use the isolated HTTPS origin and an eligible signed build.

The native build adds `--workspace-profile PROFILE --identity SIGNING_IDENTITY` to the existing internal build tool and uses a separate output directory. Use an Apple-issued, unexpired macOS development profile for `studio.idealogue.Dialogue.WorkspacePilot` with Associated Domains. Configure the service’s association file with the exact application identifier from the profile. Keep the Stage 3 app installed alongside the pilot.

## Install handoff and remaining gates

- Stage the loopback-only service on port 4291 with a distinct service account, Node 22.13 or newer, pinned npm packages and the selected application files. Supply `DIALOGUE_WORKSPACE_APP_ID` in the dedicated service environment. Use the [systemd unit](../infra/workspaces/dialogue-workspace-test.service) and [nginx location](../infra/workspaces/workspace-test.nginx.conf) only after the isolated mount and workspace certificate exist. The mount check, 256 MiB memory cap, zero service swap and half-CPU cap are part of the trial. Provision the separately capped 4 GiB volume outside V1. Alert at 75% and preserve at least 10 GiB of root headroom.
- The workspace service serves only its own registered assets and authenticated account endpoints. It has no project execution or preview hosting route. The private preview namespace belongs to the separate browser-output service in 4C. Preserve V1 names, mounts, credentials and release.
- Confirm actual B2 headroom and establish a separate encrypted destination with an independently held recovery key. Demonstrate isolated restoration, invalidate restored sessions and one-use grants, and reconcile later credential and membership revocations from independent records before reopening any restored service. A V1 nightly success does not cover V2. Hold live enrolment until these checks are evidenced.
- Test a real passkey across two Macs, an independently held spare, installed invitation and browser fallback, expired/revoked links, persistent device identity, and safe recovery. Use a fresh staging profile on each Mac. Stage 4B synchronisation, device editing leases and Stage 4C shared projects follow the agreed gate. The Stage 4A prototype does not synchronise local projects.
