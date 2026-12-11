# Private pilot identity recovery

The service owner takes a consistent SQLite snapshot on the separate V2 mount. The backup operator encrypts it in the dedicated V2 restic repository on B2. Keep credentials for that repository with the operator and independently retain its recovery password. Use a separate private scratch directory on the capped mount for each job. Preserve 10 GiB of host headroom. Record snapshot ID, time, duration, size and available host and B2 capacity. Keep credentials, account inventories and invitation URLs out of logs.

## Nightly backup

1. On the pilot host, run the following with the V2 identity path and a fresh, private staging directory. The helper includes committed WAL transactions and validates referential integrity.
2. Back up the completed snapshot with the V2-only restic configuration. Run a repository check and alert on a missed backup. Rehearse restoration before issuing the first disposable admission link. Verify the actual B2 storage and daily download allowances first.
3. Record the memberships, credential changes, recovery delegations and revocations independently of this backup. Both designers and the recovery custodian must be able to confirm current access after losing the host. Protect these records as account data.

```sh
python3 infra/workspaces/recover.py snapshot "$V2_IDENTITY_DB" "$V2_STAGE/identity.sqlite"
restic backup --tag dialogue-workspace-identity "$V2_STAGE/identity.sqlite"
```

Run restic with the dedicated operator environment. Provisioning, retention, offsite checks and the restore drill belong to Install. The SQLite helper covers the Stage 4A identity service. Revision blobs and manifests enter the backup set with Stage 4B.

## Restore drill and reopening

1. Keep the restored service offline. Restore the encrypted snapshot to a new private directory. Check restic integrity and the independently recorded snapshot identity. Keep the source snapshot immutable.
2. Generate an access inventory. It lists candidate credential fingerprints, signature counters, memberships and recovery relationships. The separate review object starts empty. The inventory is confidential.
3. Review each proposed permission against current, independently held records, including all changes since the snapshot and the latest known signature counter for each retained key. Verify custody of each recovery key. Copy only individually confirmed entries into the review object. A role may be downgraded. A fresh admission and a new passkey can establish a disposable account when continuity of an old account cannot be verified. Hold any disputed original account offline for administrator-assisted recovery.
4. Supply the reviewed object as a private JSON file. The helper binds it to this snapshot’s digest, removes every old browser and device session, pending ceremony and return code, revokes outstanding grants, drops unconfirmed credentials and memberships and clears unconfirmed recovery designations. It writes a validated new database exclusively. A failed run leaves the requested destination absent.
5. In an isolated service, verify a fresh login for a confirmed holder, denial for a removed member/key, failure of an old session and an old invitation, and the expected recovery relationship. Confirm V1 remained healthy during the restore. Record elapsed time, source snapshot and results before explicitly reopening the pilot.

```sh
umask 077
python3 infra/workspaces/recover.py inventory "$RESTORED_SNAPSHOT" > "$V2_STAGE/inventory.json"
python3 infra/workspaces/recover.py restore "$RESTORED_SNAPSHOT" "$FRESH_DIR/workspace-v2.sqlite" --review "$V2_STAGE/review.json"
```

A restored account roster alone cannot establish who still has authority. If independent evidence is incomplete, leave the affected entries out of the review. If the team cannot establish authority for an administrator, keep enrolment closed. An independently held and tested second passkey remains necessary for personal workspace recovery.

## Personal recovery codes in the onboarding pilot

Only the digest of a personal recovery code is stored. A successful personal recovery replaces the account’s passkeys, revokes its previous sessions and outstanding recovery grants, and requires saving a fresh code. The offline restore helper invalidates every restored personal-code digest. A user with an independently reconfirmed passkey signs in and saves a new code. A user without a reconfirmed credential needs the separately reviewed recovery process. Keep codes, passkeys and invitation links out of evidence.
