ALTER TABLE events ADD COLUMN time_zone TEXT;
CREATE TABLE meeting_series(
  id TEXT PRIMARY KEY,
  calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
  definition TEXT NOT NULL CHECK(json_valid(definition) AND json_type(definition)='object'),
  revision INTEGER NOT NULL DEFAULT 1,
  until_date TEXT
) STRICT;
CREATE TABLE meeting_slots(
  series_id TEXT NOT NULL REFERENCES meeting_series(id) ON DELETE CASCADE,
  slot TEXT NOT NULL,
  event_id TEXT UNIQUE REFERENCES events(id) ON DELETE SET NULL,
  exception INTEGER NOT NULL DEFAULT 0 CHECK(exception IN(0,1)),
  PRIMARY KEY(series_id,slot)
) STRICT;

CREATE TABLE meeting_notes(
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  PRIMARY KEY(event_id,note_id)
) STRICT;
INSERT INTO meeting_notes SELECT id,note_id FROM events WHERE note_id IS NOT NULL;
UPDATE events SET note_id=NULL;
CREATE TRIGGER mark_meeting_exception AFTER UPDATE OF start,end,title,details ON events
BEGIN
  UPDATE meeting_slots SET exception=1 WHERE event_id=NEW.id;
END;
