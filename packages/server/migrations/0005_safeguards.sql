-- DECISIONS D47: the service-wide safeguards (D19) read two small things before each costly action:
-- the bytes stored now, kept in gauges by triggers on files, and today's totals, kept in usage_daily by
-- a trigger on usage. alerts records each alert sent, so each is sent once a day.

CREATE TABLE gauges (name TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT;
INSERT INTO gauges (name, value)
  SELECT 'stored_bytes', coalesce(sum(body_size), 0) FROM files WHERE state IN ('uploading', 'complete');

CREATE TRIGGER stored_on_insert AFTER INSERT ON files
  WHEN NEW.state IN ('uploading', 'complete')
BEGIN
  UPDATE gauges SET value = value + NEW.body_size WHERE name = 'stored_bytes';
END;

CREATE TRIGGER stored_on_end AFTER UPDATE OF state ON files
  WHEN OLD.state IN ('uploading', 'complete') AND NEW.state NOT IN ('uploading', 'complete')
BEGIN
  UPDATE gauges SET value = value - OLD.body_size WHERE name = 'stored_bytes';
END;

CREATE TRIGGER stored_on_delete AFTER DELETE ON files
  WHEN OLD.state IN ('uploading', 'complete')
BEGIN
  UPDATE gauges SET value = value - OLD.body_size WHERE name = 'stored_bytes';
END;

-- The raw records not yet in usage_daily (the sweep of 0004 added those it removed), then each new one.
INSERT INTO usage_daily (day, type, count, bytes)
  SELECT strftime('%Y-%m-%d', at / 1000, 'unixepoch') AS day, type, count(*), sum(bytes)
  FROM usage WHERE true GROUP BY day, type
  ON CONFLICT (day, type) DO UPDATE
    SET count = usage_daily.count + excluded.count, bytes = usage_daily.bytes + excluded.bytes;

CREATE TRIGGER usage_daily_on_insert AFTER INSERT ON usage
BEGIN
  INSERT INTO usage_daily (day, type, count, bytes)
    VALUES (strftime('%Y-%m-%d', NEW.at / 1000, 'unixepoch'), NEW.type, 1, NEW.bytes)
    ON CONFLICT (day, type) DO UPDATE
      SET count = usage_daily.count + 1, bytes = usage_daily.bytes + excluded.bytes;
END;

CREATE TABLE alerts (
  day TEXT NOT NULL,                   -- YYYY-MM-DD, UTC
  name TEXT NOT NULL,                  -- the safeguard
  level INTEGER NOT NULL,              -- 80 or 100
  PRIMARY KEY (day, name, level)
) STRICT;
