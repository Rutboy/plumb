-- The editor shortcut belongs to a document, even after unlink or trash.
CREATE TABLE pending_audio_entries (
  note_id TEXT PRIMARY KEY REFERENCES notes(id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER finish_audio_entry AFTER UPDATE OF markdown ON notes
WHEN OLD.markdown <> NEW.markdown
BEGIN
  DELETE FROM pending_audio_entries WHERE note_id = NEW.id;
END;

-- KakDela validOccurrence: keep physical slots (including links) across
-- rule changes. Only the original civil slot participates in the rule.
CREATE VIEW active_events AS
WITH rules AS (
  SELECT s.event_id, s.slot, r.until_date,
         json_extract(r.definition,'$.rule.startDate') AS anchor,
         json_extract(r.definition,'$.rule.interval') AS step,
         json_extract(r.definition,'$.rule.unit') AS unit
  FROM meeting_slots s JOIN meeting_series r ON r.id = s.series_id
  WHERE s.exception = 0 AND s.event_id IS NOT NULL
), periods AS (
  SELECT *, (strftime('%Y',slot)-strftime('%Y',anchor))*12
            + strftime('%m',slot)-strftime('%m',anchor) AS months
  FROM rules
)
SELECT e.* FROM events e WHERE NOT EXISTS (
  -- Pre-20 anchors were stored without the explicit exception bit.
  SELECT 1 FROM periods p WHERE p.event_id = e.id AND slot <> anchor AND (
    p.slot < anchor OR p.slot > until_date OR NOT CASE unit
      WHEN 'DAY' THEN (julianday(slot)-julianday(anchor)) % step = 0
      WHEN 'WEEK' THEN (julianday(slot)-julianday(anchor)) % (7*step) = 0
      WHEN 'WEEKDAY' THEN strftime('%w',slot) BETWEEN '1' AND '5'
      ELSE months % (step * iif(unit = 'YEAR',12,1)) = 0
        AND slot = date(anchor, months || ' months', 'floor')
    END
  )
);
