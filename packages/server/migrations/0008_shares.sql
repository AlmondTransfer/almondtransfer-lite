-- DECISIONS D71: shares. A share is a request whose files come from the browser that made it, and whose
-- one link opens them. manage_token_hash: SHA-256 of the token that adds and deletes its files, which
-- only that browser has (FORMAT.md section 1b); empty for a request that asks for files.
ALTER TABLE requests ADD COLUMN manage_token_hash BLOB;

-- New shares a day from one visitor, counted apart from their requests (D48).
ALTER TABLE visitors ADD COLUMN shares INTEGER NOT NULL DEFAULT 0;
