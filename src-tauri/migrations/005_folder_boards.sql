ALTER TABLE folders ADD COLUMN area TEXT NOT NULL DEFAULT 'notes' CHECK(area IN ('notes','archive'));

CREATE TABLE folder_preferences (
  folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
  expanded INTEGER NOT NULL DEFAULT 1 CHECK(expanded IN (0,1)),
  view_mode TEXT NOT NULL DEFAULT 'LIST' CHECK(view_mode IN ('LIST','BOARD'))
) STRICT;

CREATE TABLE kanban_columns (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  UNIQUE(folder_id,id)
) STRICT;

CREATE TABLE card_positions (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  column_id TEXT,
  position REAL NOT NULL,
  FOREIGN KEY(folder_id,column_id) REFERENCES kanban_columns(folder_id,id) ON DELETE CASCADE
) STRICT;
CREATE INDEX card_order ON card_positions(folder_id,column_id,position);
CREATE TRIGGER reset_card AFTER UPDATE OF folder_id ON notes
WHEN OLD.folder_id IS NOT NEW.folder_id
BEGIN
  DELETE FROM card_positions WHERE note_id=NEW.id;
END;
