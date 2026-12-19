CREATE TABLE settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  language TEXT CHECK (language IN ('en', 'ru')),
  theme TEXT NOT NULL DEFAULT 'system' CHECK (theme IN ('system', 'light', 'dark'))
) STRICT;
INSERT INTO settings (id) VALUES (1);

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE folders (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  parent_id TEXT,
  name TEXT NOT NULL,
  filter TEXT,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, parent_id) REFERENCES folders(workspace_id, id)
) STRICT;
CREATE INDEX folders_tree ON folders(workspace_id, parent_id);

CREATE TABLE notes (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  folder_id TEXT,
  day TEXT,
  title TEXT NOT NULL DEFAULT '',
  markdown TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT,
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, folder_id) REFERENCES folders(workspace_id, id),
  CHECK (day IS NULL OR folder_id IS NULL)
) STRICT;
CREATE UNIQUE INDEX one_daily_note ON notes(workspace_id, day) WHERE day IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX note_list ON notes(workspace_id, folder_id, deleted_at, updated_at);

CREATE TABLE note_versions (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  title TEXT NOT NULL,
  markdown TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (note_id, revision)
) STRICT;

CREATE TABLE references_index (
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('tag', 'wiki')),
  value TEXT NOT NULL,
  PRIMARY KEY (note_id, kind, value)
) STRICT;
CREATE INDEX references_by_value ON references_index(kind, value);

CREATE VIRTUAL TABLE note_search USING fts5(id UNINDEXED, title, markdown, tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER note_insert AFTER INSERT ON notes WHEN new.deleted_at IS NULL BEGIN
  INSERT INTO note_search VALUES (new.id, new.title, new.markdown);
END;
CREATE TRIGGER note_update AFTER UPDATE OF title, markdown, deleted_at ON notes BEGIN
  DELETE FROM note_search WHERE id = old.id;
  INSERT INTO note_search SELECT new.id, new.title, new.markdown WHERE new.deleted_at IS NULL;
END;
CREATE TRIGGER note_delete AFTER DELETE ON notes BEGIN
  DELETE FROM note_search WHERE id = old.id;
END;

CREATE TABLE boards (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  UNIQUE (workspace_id, id)
) STRICT;

CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  board_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('todo','doing','done','canceled')),
  due_day TEXT,
  recurrence TEXT CHECK (recurrence IN ('daily','weekly','monthly')),
  FOREIGN KEY (workspace_id, board_id) REFERENCES boards(workspace_id, id) ON DELETE CASCADE
) STRICT;
CREATE INDEX tasks_by_board ON tasks(board_id);

CREATE TABLE calendars (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  UNIQUE (workspace_id, id)
) STRICT;

CREATE TABLE events (
  id TEXT PRIMARY KEY NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  calendar_id TEXT NOT NULL,
  title TEXT NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  all_day INTEGER NOT NULL CHECK (all_day IN (0,1)),
  location TEXT NOT NULL,
  description TEXT NOT NULL,
  note_id TEXT,
  import_key TEXT,
  FOREIGN KEY (workspace_id, calendar_id) REFERENCES calendars(workspace_id, id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, note_id) REFERENCES notes(workspace_id, id),
  UNIQUE (calendar_id, import_key)
) STRICT;
CREATE INDEX event_calendar ON events(calendar_id, start);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  filename TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('file','image','audio')),
  size INTEGER NOT NULL CHECK (size > 0)
) STRICT;
