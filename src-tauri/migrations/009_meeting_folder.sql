ALTER TABLE folder_preferences ADD COLUMN meeting_notes INTEGER NOT NULL DEFAULT 0 CHECK(meeting_notes IN (0,1));
CREATE TRIGGER reset_meeting_folder AFTER UPDATE OF workspace_id,area ON folders
WHEN OLD.workspace_id<>NEW.workspace_id OR NEW.area<>'notes'
BEGIN
  UPDATE folder_preferences SET meeting_notes=0 WHERE folder_id=NEW.id;
END;
