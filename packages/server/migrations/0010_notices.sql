-- DECISIONS D75: an email to a request's owner when files arrive, if they ask for it.
-- token: 32 random bytes, in the link in each of these emails, which confirms the address or stops the
-- emails; it opens nothing else. confirmed_at: when the link in the first email was opened; until then no
-- other is sent. pending_since: when the first file they have not been told of arrived. A row, and with
-- it the address, goes when its link ends (notices.ts).
CREATE TABLE notices (
  request_id TEXT PRIMARY KEY REFERENCES requests (id),
  email TEXT NOT NULL,
  token TEXT NOT NULL,
  confirmed_at INTEGER,
  pending_since INTEGER,
  failures INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX notices_pending ON notices (pending_since) WHERE pending_since IS NOT NULL;

-- First emails a day, asked for by one visitor or sent to one address, each under the day's HMAC (D48).
ALTER TABLE visitors ADD COLUMN confirms INTEGER NOT NULL DEFAULT 0;

-- Every email to an owner, a day.
CREATE TABLE emails_daily (
  day TEXT PRIMARY KEY,                -- YYYY-MM-DD, UTC
  sent INTEGER NOT NULL
) STRICT;
