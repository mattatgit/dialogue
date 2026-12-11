# Workspace Pilot onboarding

The private pilot uses the default browser for passkeys and the existing one-time return to the Mac. A valid device session opens Projects directly. Create and Join identify a workspace first, then let the designer create a passkey or choose an existing one. Signing in from Welcome opens the existing account. An owner can invite after saving their personal recovery code. A hardware spare remains available in workspace settings.

The operator’s Get started link authorises one workspace creation. Open it in the same browser used by Dialogue. The Create screen asks for the workspace name and the designer’s name. A guest only needs the workspace invitation, and a returning designer only needs their own saved passkey. Opening an invitation shows its workspace name. Registration or authenticated joining consumes it. Normal sign-in does not replace the personal recovery code.

The hosted service and the app must be tested as a pair. Deploy the onboarding service to the isolated pilot first. Keep a consistent pre-upgrade database snapshot and the previous service artifact. New tables bind the original local profile to its workspace and each device session to its selected workspace. The app keeps existing projects and model settings at the original profile path. Other workspaces of the same account use separate project directories. No project data moves between devices in this milestone.

To roll back the native app, retain the user’s Application Support directory and device session. An old client predates workspace selection and should only reopen its original workspace. Close enrolment before any server rollback. Do not pair the older service with a database that has accepted new onboardings or revocations. Preserve that database, reconcile access and follow the offline recovery procedure before reopening; a snapshot rollback alone could revive revoked access. For a client installation rollback, keep the corrected hosted recovery policy in place.

## Two-Mac acceptance with Install

1. Use a dedicated test identity. Install prepares the private pilot and supplies its Get started link. On the first Mac, create a workspace and save the new Dialogue passkey in the 1Password vault available on both Macs. Copy the recovery code into that test entry. Keep both private.
2. Complete setup and confirm Projects opens. Quit and reopen. The workspace should reappear without a browser prompt.
3. On the second physical Mac using a clean pilot profile, open Welcome, choose Sign in and then Use this passkey. In 1Password select the original test entry. Confirm the same workspace opens and survives quit/reopen. This is the test for returning to one account from a second device. Saori subsequently joins as herself using a separate invitation and personal passkey.
4. Exercise a fresh invitee, an existing-account invite, dismissal/retry and disposable account recovery. Revoke only the disposable second device and confirm it requests sign-in again. Record app build, browsers and outcomes without publishing credentials, recovery codes or links.

## Mac first launch and Settings in 2.1.2

On a fresh Mac, Welcome opens over an inert Projects shell. The app shows the name and invitation fields and the passkey choice locally. Selecting the passkey action opens the default browser for the protected ceremony. New accounts still confirm saving their recovery code during that ceremony. Projects starts after the native session and membership are confirmed. An existing device session goes directly to Projects.

Use the sidebar Settings item or Workspace → Workspace settings. The signed-in owner can create and copy an invitation there. Done keeps it active. Cancel or Escape revokes the invitation created by that dialog. The same section lists members and outstanding invitations and supports removing a member, revoking an invitation and switching between existing workspaces. Signed-in devices can be managed under Account. A sensitive action can ask for an explicit passkey verification. The old hosted management page remains available at its explicit address for compatible clients and exceptional account administration.

This pair uses the existing hosted membership APIs. The revised hosted sign-in page understands the passkey action selected in the app. Pair the service before testing fresh sign-in. This change introduces no schema or profile migration. Device credentials stay in the native Keychain. The app forwards a fixed set of actions from its main Settings document through a private WebKit content world. The packaged first-launch document has separate, unauthenticated actions. Project frames receive neither relay.

## Private invitation links

On 11 December, Install observed that opening an HTTPS invitation on the second Mac reached the correct workspace’s join form in the browser. The same invitation can be pasted into Join a workspace in the app. Matt would like clicking the link to open that modal directly.

In the 2.1.4 candidate, **Open in Dialogue** on the invitation opens the native Join form for a fresh profile. Submitting the browser Join form instead carries its name into the app’s browser passkey flow. Both start the Mac’s proof-bound return before enrolment. Confirming recovery returns the guest to Projects. With an existing account the user confirms the intended membership before joining.

The custom launch URL carries only a random lookup ID and the requested screen. For ten minutes, the original browser can resolve the invitation via a separate HttpOnly cookie. The server checks the invitation again. Opening, preparing or resolving it does not consume it. If the app cannot open, the original tab offers browser-only enrolment. If the app uses a different browser, paste the original invitation into that browser or reopen the link there. Signed Universal Links remain a distribution requirement.

Account Settings includes **Manage sessions**. It identifies This Mac and distinguishes browser sessions from other Mac app sessions. An explicit confirmation precedes signing out another session. The workspace member list uses authorised profile photos and falls back to initials. Selecting a new photo shares it with the workspace and updates the local profile. Removing it clears both. Someone with an existing local-only photo can choose **Use my current photo in the workspace**. Opening Settings does not automatically publish a local picture.
