-- DECISIONS D48: the daily cap on new requests from one visitor. A visitor's address is never stored,
-- only an HMAC of it keyed by the day's random salt. The sweep deletes each day's salt and counts once
-- the day is over, after which a count cannot be linked to an address.
CREATE TABLE salts (day TEXT PRIMARY KEY, salt BLOB NOT NULL) STRICT;
CREATE TABLE visitors (
  day TEXT NOT NULL,                   -- YYYY-MM-DD, UTC
  key TEXT NOT NULL,                   -- HMAC-SHA-256 of the address, keyed by the day's salt
  requests INTEGER NOT NULL,
  PRIMARY KEY (day, key)
) STRICT;
