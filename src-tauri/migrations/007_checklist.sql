ALTER TABLE notes ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(checklist) AND json_type(checklist)='array');
ALTER TABLE notes ADD COLUMN task_epoch INTEGER NOT NULL DEFAULT 0;
