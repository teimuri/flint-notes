-- Main database: key envelopes, encrypted vault items, Trash and the attachment index.
-- Every `data` value is ciphertext produced on the device.

CREATE TABLE vault (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  vault_id TEXT NOT NULL,
  kdf TEXT NOT NULL,
  auth_hash TEXT NOT NULL,
  wrapped_key TEXT NOT NULL,
  recovery_auth_hash TEXT NOT NULL,
  recovery_wrapped_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE login_guard (
  bucket TEXT PRIMARY KEY,
  fails INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
) WITHOUT ROWID;

-- One row per note, folder, attachment record or settings record. The server cannot tell which is which.
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL,
  size INTEGER NOT NULL,
  blob INTEGER,
  trashed_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
-- Covers the "what changed since rev N?" scan and MAX(rev), so an idle poll reads almost nothing.
CREATE INDEX items_rev ON items (rev, size);
CREATE INDEX items_trash ON items (trashed_at) WHERE trashed_at IS NOT NULL;

CREATE TABLE shards (
  n INTEGER PRIMARY KEY,
  bytes INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0
);
INSERT INTO shards (n) VALUES (1), (2), (3), (4), (5), (6), (7), (8), (9);

-- state: 0 = uploading, 1 = stored, 2 = being deleted
CREATE TABLE blobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  shard INTEGER NOT NULL,
  chunks INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  state INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX blobs_unsettled ON blobs (created_at) WHERE state <> 1;

-- Shard totals can never drift from the blob list because the database keeps them itself.
CREATE TRIGGER blobs_added AFTER INSERT ON blobs BEGIN
  UPDATE shards SET bytes = bytes + NEW.bytes, files = files + 1 WHERE n = NEW.shard;
END;
CREATE TRIGGER blobs_removed AFTER DELETE ON blobs BEGIN
  UPDATE shards SET bytes = bytes - OLD.bytes, files = files - 1 WHERE n = OLD.shard;
END;
