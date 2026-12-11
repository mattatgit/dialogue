"""Stage 4A identity-only backup and offline recovery. Never operates on the live service in place."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
from contextlib import closing


def sha256(file):
    with file.open("rb") as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
        return digest.hexdigest()


def readonly(file):
    return closing(sqlite3.connect(file.resolve().as_uri() + "?mode=ro", uri=True))


def validate(db):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)] or db.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("The identity database failed its integrity check.")
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if not {"members", "credentials", "sessions", "grants", "app_codes", "users", "ceremonies", "audit"} <= tables:
        raise ValueError("Expected a Dialogue V2 identity database.")


def fingerprint(credential, public_key):
    return hashlib.sha256(credential.encode() + b"\0" + public_key).hexdigest()


def inventory(db):
    return {
        "credentials": [dict(user=user, fingerprint=fingerprint(cid,key), counter=count, spare=bool(spare), tested=bool(tested))
                        for user,cid,key,count,spare,tested in db.execute("SELECT user,id,public_key,counter,spare,tested FROM credentials")],
        "members": [dict(workspace=w,user=u,role=r) for w,u,r in db.execute("SELECT workspace,user,role FROM members")],
        "recovery": [dict(user=u,administrator=a) for u,a in db.execute("SELECT id,recovery_admin FROM users WHERE recovery_admin IS NOT NULL")]
    }


def reconcile(db, plan):
    # Only explicit, independently re-confirmed entries can regain access. No restored token is usable.
    before = inventory(db)
    for group in before:
        if not isinstance(plan.get(group), list):
            raise ValueError("Missing reviewed " + group)
    db.execute("PRAGMA secure_delete=ON")
    for table in ["app_codes", "ceremonies", "sessions", "limits"]:
        db.execute("DELETE FROM " + table)
    db.execute("UPDATE grants SET status='revoked' WHERE status='active'")
    db.execute("UPDATE users SET recovery_admin=NULL, generation=generation+1")
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='personal_recovery'").fetchone():
        # A restored snapshot cannot establish that a secret is still current.
        db.execute("UPDATE personal_recovery SET digest=NULL,confirmed=0")
    db.execute("DELETE FROM members")
    keep = {}
    for item in plan["credentials"]:
        ident = (item["user"],item["fingerprint"])
        old = next((c for c in before["credentials"] if (c["user"],c["fingerprint"]) == ident), None)
        if old is None or ident in keep or type(item["counter"]) is not int or not old["counter"] <= item["counter"] <= 4294967295:
            raise ValueError("Unrecognised credential or unverified signature counter.")
        if type(item.get("spare")) is not bool or type(item.get("tested")) is not bool or item["spare"] != old["spare"] or (item["tested"] and not old["tested"]):
            raise ValueError("Recovery key status must be independently verified.")
        keep[ident] = item
    for cid,user,pub in db.execute("SELECT id,user,public_key FROM credentials").fetchall():
        selected = keep.get((user,fingerprint(cid,pub)))
        if selected:
            db.execute("UPDATE credentials SET counter=?, tested=? WHERE id=?", (selected["counter"],selected["tested"],cid))
        else:
            db.execute("DELETE FROM credentials WHERE id=?", (cid,))
    users = {user for user,_ in keep}
    for member in plan["members"]:
        role = member["role"]
        old = next((m for m in before["members"] if m["user"]==member["user"] and m["workspace"]==member["workspace"]), None)
        if member["user"] not in users or not old or role not in ("member","owner") or (role=="owner" and old["role"]!="owner"):
            raise ValueError("Membership requires a retained credential and a confirmed role.")
        db.execute("INSERT INTO members(workspace,user,role) VALUES(?,?,?)",(member["workspace"],member["user"],role))
    for link in plan["recovery"]:
        if link not in before["recovery"] or link["user"] not in users or link["administrator"] not in users:
            raise ValueError("Unconfirmed recovery relationship.")
        db.execute("UPDATE users SET recovery_admin=? WHERE id=?", (link["administrator"],link["user"]))
    db.execute("INSERT INTO audit(at,event) VALUES (CAST(strftime('%s','now') AS INTEGER)*1000,'offline-restore')")


def copy_database(source, destination, plan=None):
    # Temporary private files and exclusive publication prevent interrupted restores becoming service databases.
    if destination.exists():
        raise ValueError("Choose a fresh destination outside the live service.")
    with tempfile.TemporaryDirectory(dir=destination.parent) as scratch:
        local = Path(scratch)/"identity.sqlite"
        with readonly(source) as original, closing(sqlite3.connect(local)) as db:
            original.backup(db)
            db.execute("PRAGMA journal_mode=DELETE")
            db.execute("PRAGMA foreign_keys=ON")
            validate(db)
            if plan is not None:
                if plan.get("snapshot_sha256") != sha256(source):
                    raise ValueError("The authorisation review is for another snapshot.")
                with db:
                    reconcile(db,plan)
                db.execute("VACUUM")
                validate(db)
        local.chmod(0o600)
        os.link(local,destination)


def main():
    os.umask(0o077)
    cli=argparse.ArgumentParser(description=__doc__)
    cmds=cli.add_subparsers(dest="command",required=True)
    for name in ["snapshot","inventory","restore"]:
        p=cmds.add_parser(name)
        p.add_argument("source",type=Path)
        if name != "inventory": p.add_argument("destination",type=Path)
        if name == "restore": p.add_argument("--review",type=Path,required=True)
    args=cli.parse_args()
    if args.command=="inventory":
        with readonly(args.source) as db:
            validate(db)
            print(json.dumps({"candidates":inventory(db), "review":{"snapshot_sha256":sha256(args.source),
                              "credentials":[],"members":[],"recovery":[]}},indent=2))
    else:
        plan=json.loads(args.review.read_text()) if args.command=="restore" else None
        if args.command=="restore" and not isinstance(plan,dict):
            raise ValueError("A reviewed access list is required.")
        copy_database(args.source,args.destination,plan)


if __name__=="__main__":
    main()
