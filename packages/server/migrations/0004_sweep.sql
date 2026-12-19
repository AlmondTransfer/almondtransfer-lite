-- DECISIONS D46: the scheduled sweep (packages/server/src/sweep.ts).
-- drained_at: when a file's last download URL was issued. gone_at: when the bucket stopped holding
-- anything of the file. usage_daily: usage totals per UTC day, kept after the raw records go (D19).

ALTER TABLE files ADD COLUMN drained_at INTEGER;
ALTER TABLE files ADD COLUMN gone_at INTEGER;

CREATE TABLE usage_daily (
  day TEXT NOT NULL,                   -- YYYY-MM-DD, UTC
  type TEXT NOT NULL CHECK (
    type IN ('request_created', 'upload_started', 'upload_completed', 'download_issued', 'bytes_deleted')
  ),
  count INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (day, type)
) STRICT;

-- Each of the sweep's queries reads through one of these, never a whole table: D1 counts rows read.
CREATE INDEX files_complete_by_expiry ON files (expires_at) WHERE state = 'complete';
CREATE INDEX files_complete_by_drain ON files (drained_at)
  WHERE state = 'complete' AND drained_at IS NOT NULL;
CREATE INDEX files_uploading ON files (request_id) WHERE state = 'uploading';
CREATE INDEX files_to_remove ON files (id) WHERE state IN ('deleted', 'aborted') AND gone_at IS NULL;
CREATE INDEX files_by_event ON files (last_event);
CREATE INDEX requests_with_note ON requests (expires_at) WHERE sealed_note IS NOT NULL;
CREATE INDEX requests_open_by_end ON requests (expires_at + keep_for) WHERE deleted_at IS NULL;
CREATE INDEX requests_by_deletion ON requests (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX reports_by_time ON reports (at);
