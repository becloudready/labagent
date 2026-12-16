-- Console settings an admin can change on a page. The first one is the SSH key GPU launches log in with.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- When a launch is known to have left no machine behind (the runner deleted it, or never rented one). NULL means not known: the
-- console then sends its own destroy straight away. Only GPU sessions use it so far.
ALTER TABLE instances ADD COLUMN released_at TEXT;
