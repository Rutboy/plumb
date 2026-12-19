ALTER TABLE events ADD COLUMN updated_at TEXT;
UPDATE events SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
ALTER TABLE notes ADD COLUMN area TEXT NOT NULL DEFAULT 'notes' CHECK (area IN ('notes','archive','templates'));
