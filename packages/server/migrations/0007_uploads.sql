-- DECISIONS D68: uploads that never arrive.
-- active_at: when the file was started, or its sender last asked for part URLs. The sweep cancels an
-- upload that has been quiet too long. Empty on uploads from before this column: they go when their
-- link stops, as before.
ALTER TABLE files ADD COLUMN active_at INTEGER;
CREATE INDEX files_quiet ON files (active_at) WHERE state = 'uploading';

-- files_started: every file ever started on the request, given up or not, kept by a trigger.
ALTER TABLE requests ADD COLUMN files_started INTEGER NOT NULL DEFAULT 0;
UPDATE requests SET files_started = (SELECT count(*) FROM files WHERE files.request_id = requests.id);

CREATE TRIGGER started_on_insert AFTER INSERT ON files
BEGIN
  UPDATE requests SET files_started = files_started + 1 WHERE id = NEW.request_id;
END;

-- The bytes announced by uploads under way, kept by triggers as stored_bytes is (0005).
INSERT INTO gauges (name, value)
  SELECT 'uploading_bytes', coalesce(sum(body_size), 0) FROM files WHERE state = 'uploading';

CREATE TRIGGER uploading_on_insert AFTER INSERT ON files
  WHEN NEW.state = 'uploading'
BEGIN
  UPDATE gauges SET value = value + NEW.body_size WHERE name = 'uploading_bytes';
END;

CREATE TRIGGER uploading_on_end AFTER UPDATE OF state ON files
  WHEN OLD.state = 'uploading' AND NEW.state <> 'uploading'
BEGIN
  UPDATE gauges SET value = value - OLD.body_size WHERE name = 'uploading_bytes';
END;

CREATE TRIGGER uploading_on_delete AFTER DELETE ON files
  WHEN OLD.state = 'uploading'
BEGIN
  UPDATE gauges SET value = value - OLD.body_size WHERE name = 'uploading_bytes';
END;
