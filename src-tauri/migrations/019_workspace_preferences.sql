-- A stale optional preference must not prevent opening a library or backup.
-- The store validates writes and clears the preference when deleting its target.
CREATE TABLE workspace_preferences (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  default_workspace_id TEXT NOT NULL
) STRICT;
