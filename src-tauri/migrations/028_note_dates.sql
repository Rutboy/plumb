-- Earlier libraries did not record source dates separately from updated_at.
ALTER TABLE notes ADD COLUMN created_at TEXT CHECK (created_at IS NULL OR (
  day IS NULL AND created_at NOT LIKE '0000%'
  AND created_at IS strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+0 seconds')
));
ALTER TABLE notes ADD COLUMN modified_at TEXT CHECK (modified_at IS NULL OR (
  day IS NULL AND modified_at NOT LIKE '0000%'
  AND modified_at IS strftime('%Y-%m-%dT%H:%M:%fZ', modified_at, '+0 seconds')
));
