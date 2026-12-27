-- Only the native parser produces document. A backup never replays pending jobs.
CREATE TABLE calendar_imports (
 id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL, filename TEXT NOT NULL, zone TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('parsing','ready','queued','completed','cancelled','failed')),
 body TEXT, document TEXT, summary TEXT, destination TEXT, result TEXT,
 created INTEGER NOT NULL DEFAULT (unixepoch()), dismissed INTEGER NOT NULL DEFAULT 0,
 CHECK(body IS NULL OR length(CAST(body AS BLOB))<=33554432),
 CHECK(document IS NULL OR (json_valid(document) AND length(CAST(document AS BLOB))<=83886080))
) STRICT;
CREATE UNIQUE INDEX one_pending_import ON calendar_imports(workspace) WHERE state IN ('parsing','ready','queued');

-- Share VTIMEZONE definitions across UID groups, independently of job retention.
CREATE TABLE ics_files(
 id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
 zones TEXT NOT NULL CHECK(json_valid(zones) AND length(zones)<=524288),
 UNIQUE(id,calendar_id)
) STRICT;
CREATE TABLE ics_items(
 id TEXT PRIMARY KEY, calendar_id TEXT NOT NULL, file_id TEXT NOT NULL,
 uid TEXT NOT NULL, fingerprint TEXT NOT NULL, recurring INTEGER NOT NULL,
 definition TEXT NOT NULL CHECK(json_valid(definition) AND length(definition)<=16777216),
 deleted INTEGER NOT NULL DEFAULT 0,
 until_date TEXT,
 FOREIGN KEY(file_id,calendar_id) REFERENCES ics_files(id,calendar_id) ON DELETE CASCADE,
 UNIQUE(calendar_id,uid)
) STRICT;
CREATE TABLE ics_instances(
 item_id TEXT NOT NULL REFERENCES ics_items(id) ON DELETE CASCADE,
 identity TEXT NOT NULL, event_id TEXT UNIQUE REFERENCES events(id) ON DELETE SET NULL,
 source_time TEXT NOT NULL CHECK(json_valid(source_time)),
 exception INTEGER NOT NULL DEFAULT 0,
 moved INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(item_id,identity)
) STRICT;
CREATE TRIGGER mark_ics_exception AFTER UPDATE OF start,end,all_day,title,details,location,description ON events
BEGIN
 UPDATE ics_instances SET exception=1,moved=(moved OR NEW.start<>OLD.start OR NEW.end<>OLD.end OR NEW.all_day<>OLD.all_day) WHERE event_id=NEW.id;
END;

-- Keep the native rule projection from migration 20. Both types of
-- series expose a single read surface including all local exceptions.
DROP VIEW active_events;
CREATE VIEW native_active_events AS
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

CREATE VIEW active_events AS
 SELECT e.* FROM native_active_events e WHERE NOT EXISTS (
   SELECT 1 FROM ics_instances x JOIN ics_items i ON i.id=x.item_id
   WHERE x.event_id=e.id AND x.exception=0 AND i.until_date IS NOT NULL
     AND coalesce(json_extract(x.source_time,'$.originalDate'),
                  substr(json_extract(x.source_time,'$.start'),1,10)) > i.until_date
 );
