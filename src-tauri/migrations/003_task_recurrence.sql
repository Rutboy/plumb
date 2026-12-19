ALTER TABLE tasks ADD COLUMN repeat_anchor TEXT;
ALTER TABLE tasks ADD COLUMN next_generated INTEGER NOT NULL DEFAULT 0 CHECK (next_generated IN (0,1));
UPDATE tasks SET repeat_anchor=due_day,next_generated=(status='done') WHERE recurrence IS NOT NULL;
