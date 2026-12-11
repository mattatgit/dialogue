PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, recovery_admin TEXT REFERENCES users(id),
  generation INTEGER NOT NULL DEFAULT 1, avatar BLOB, avatar_hash TEXT
);
CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS members (
  workspace TEXT NOT NULL REFERENCES workspaces(id), user TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL CHECK(role IN ('owner','member')), PRIMARY KEY(workspace,user)
);
CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id), public_key BLOB NOT NULL,
  counter INTEGER NOT NULL, transports TEXT NOT NULL, spare INTEGER NOT NULL,
  tested INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id), device TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('web','mac')), authenticated INTEGER NOT NULL, expires INTEGER NOT NULL, credential TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, workspace TEXT REFERENCES workspaces(id),
  subject TEXT REFERENCES users(id), issuer TEXT REFERENCES users(id), expires INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','used','revoked'))
);
CREATE INDEX IF NOT EXISTS workspace_grants ON grants(workspace,kind,status);
CREATE TABLE IF NOT EXISTS ceremonies (id TEXT PRIMARY KEY, kind TEXT NOT NULL, expires INTEGER NOT NULL, data TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ceremony_expiry ON ceremonies(expires);
CREATE TABLE IF NOT EXISTS app_codes (
  digest TEXT PRIMARY KEY, session TEXT NOT NULL REFERENCES sessions(hash) ON DELETE CASCADE,
  proof TEXT NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL, return_port INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, event TEXT NOT NULL, actor TEXT, subject TEXT, workspace TEXT);

CREATE TABLE IF NOT EXISTS personal_recovery (
  user TEXT PRIMARY KEY REFERENCES users(id), digest TEXT UNIQUE, confirmed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS profile_workspaces (
  user TEXT PRIMARY KEY REFERENCES users(id), workspace TEXT NOT NULL REFERENCES workspaces(id)
);
CREATE TABLE IF NOT EXISTS session_workspaces (
  session TEXT PRIMARY KEY REFERENCES sessions(hash) ON DELETE CASCADE, workspace TEXT NOT NULL REFERENCES workspaces(id)
);
