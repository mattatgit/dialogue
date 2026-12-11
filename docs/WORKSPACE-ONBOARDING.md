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
