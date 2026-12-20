-- The existing composite event FK keeps one storage anchor. Additional
-- workspaces point at the same calendar and never own a copy of an event.
CREATE TABLE calendar_links (
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  PRIMARY KEY(calendar_id, workspace_id)
) STRICT;
CREATE INDEX calendar_links_workspace ON calendar_links(workspace_id);
CREATE VIEW calendar_spaces AS
 SELECT id AS calendar_id, workspace_id FROM calendars
 UNION ALL SELECT calendar_id, workspace_id FROM calendar_links;

-- Opaque placeholders prevent a same-title note from capturing a wiki link
-- after a move. The UI never receives the inaccessible destination UUID.
CREATE TABLE moved_wiki_links (
  target_id TEXT UNIQUE REFERENCES notes(id) ON DELETE SET NULL,
  alias_id TEXT PRIMARY KEY
) STRICT;
CREATE TRIGGER reserve_wiki_alias BEFORE INSERT ON notes
WHEN EXISTS(SELECT 1 FROM moved_wiki_links WHERE alias_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'reserved link identifier'); END;
