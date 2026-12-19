-- DECISIONS D32. The request's expires_at is when its link stops taking files; each file is kept for
-- keep_for milliseconds after it arrives. delivery_id groups the files a sender sent together: a random id
-- made by the sender's browser.

ALTER TABLE requests ADD COLUMN keep_for INTEGER NOT NULL DEFAULT 0;

ALTER TABLE files ADD COLUMN delivery_id TEXT NOT NULL DEFAULT '';
ALTER TABLE files ADD COLUMN arrived_at INTEGER;
ALTER TABLE files ADD COLUMN expires_at INTEGER;

CREATE INDEX files_by_expiry ON files (expires_at);
