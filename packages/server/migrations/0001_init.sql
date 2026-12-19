-- ARCHITECTURE.md, "Data model". Times are milliseconds since 1970. Ids are base64url of 16 random bytes.
-- last_event holds the id of the usage event written with a row's last change, so a usage record is
-- written in the same transaction as its action, and only if the action happened (DECISIONS D25).

CREATE TABLE requests (
  id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  closed_at INTEGER,
  deleted_at INTEGER,
  recipient TEXT NOT NULL,             -- the age1pq1... public key (FORMAT.md section 1)
  owner_token_hash BLOB NOT NULL,      -- SHA-256 of the owner token (FORMAT.md section 5)
  sealed_note BLOB,                    -- FORMAT.md section 3; removed on delete
  max_bytes INTEGER NOT NULL,
  max_files INTEGER NOT NULL,
  downloads_per_file INTEGER NOT NULL,
  last_event TEXT
) STRICT;

CREATE TABLE files (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES requests (id),
  created_at INTEGER NOT NULL,
  size INTEGER NOT NULL,               -- the file's own bytes, as the sender declared them
  body_size INTEGER NOT NULL,          -- the encrypted body in the bucket: bodySize(size)
  part_size INTEGER NOT NULL,
  part_count INTEGER NOT NULL,
  upload_id TEXT NOT NULL,
  upload_token_hash BLOB NOT NULL,     -- SHA-256 of the sender's upload token
  state TEXT NOT NULL CHECK (state IN ('uploading', 'complete', 'aborted', 'deleted')),
  card BLOB,                           -- FORMAT.md section 4; set on completion, removed on delete
  downloads_left INTEGER NOT NULL,
  last_event TEXT
) STRICT;

CREATE INDEX files_by_request ON files (request_id);

-- DECISIONS D19. Counts and bytes only: never an IP address, token, key or name (C8).
CREATE TABLE usage (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  type TEXT NOT NULL CHECK (
    type IN ('request_created', 'upload_started', 'upload_completed', 'download_issued', 'bytes_deleted')
  ),
  request_id TEXT NOT NULL,
  bytes INTEGER NOT NULL
) STRICT;

CREATE INDEX usage_by_time ON usage (at);
