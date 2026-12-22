-- DECISIONS D73: abuse reports (docs/TAKEDOWN.md).
-- takedown_at: when the sweep takes it down. kept_at: when the operator read a report and kept it.
-- held_until: locked for the police, and its files kept, until then. notified_at: the day they were told.
ALTER TABLE requests ADD COLUMN takedown_at INTEGER;
ALTER TABLE requests ADD COLUMN kept_at INTEGER;
ALTER TABLE requests ADD COLUMN held_until INTEGER;
ALTER TABLE requests ADD COLUMN notified_at INTEGER;
CREATE INDEX requests_to_take_down ON requests (takedown_at) WHERE takedown_at IS NOT NULL;
CREATE INDEX requests_held ON requests (held_until) WHERE held_until IS NOT NULL;

-- A locked link's file: 0 while it is still under files/ in the bucket, 1 once it is under held/. Empty
-- for every other file. Its expires_at is its request's held_until.
ALTER TABLE files ADD COLUMN held INTEGER;
CREATE INDEX files_to_hold ON files (held) WHERE held = 0;

-- More reasons to report. SQLite cannot change a CHECK, so the table is made again.
CREATE TABLE reports_new (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'phishing', 'malware', 'harassment', 'violence', 'private-images', 'child-abuse', 'copyright', 'other'
  )),
  details TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  message TEXT NOT NULL
) STRICT;
INSERT INTO reports_new (id, at, request_id, reason, details, email, name, message)
  SELECT id, at, request_id, reason, details, email, name, message FROM reports;
DROP TABLE reports;
ALTER TABLE reports_new RENAME TO reports;
CREATE INDEX reports_by_request ON reports (request_id);
CREATE INDEX reports_by_time ON reports (at);
