-- DECISIONS D41. Reports of a request used for phishing, malware, copyright infringement or other abuse.
-- name and message are the request's name and message as the reporter's browser read them: the server
-- cannot read a request's note, so it cannot check them. email is the reporter's, if they gave one.

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  request_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('phishing', 'malware', 'copyright', 'other')),
  details TEXT NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  message TEXT NOT NULL
) STRICT;

CREATE INDEX reports_by_request ON reports (request_id);
