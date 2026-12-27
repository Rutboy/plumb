-- The existing import state machine stages a validated snapshot. Only opaque
-- handles and fixed status codes may cross the credential boundary.
ALTER TABLE calendar_imports ADD COLUMN source TEXT CHECK(source IS NULL OR json_valid(source));
CREATE TABLE ics_subscriptions (
 calendar_id TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
 fingerprint TEXT NOT NULL UNIQUE CHECK(length(fingerprint)=64),
 handle TEXT UNIQUE, zone TEXT NOT NULL,
 revision INTEGER NOT NULL CHECK(revision>0),
 generation INTEGER NOT NULL CHECK(generation>0),
 last_success INTEGER NOT NULL, next_poll INTEGER NOT NULL,
 failures INTEGER NOT NULL DEFAULT 0, problem TEXT,
 etag TEXT, modified TEXT
) STRICT;
CREATE INDEX ics_due ON ics_subscriptions(next_poll) WHERE handle IS NOT NULL;
-- Device-only inventory. Register before keyring writes and collect after
-- commit. Restored data can neither address nor delete a device credential.
CREATE TABLE ics_credentials (handle TEXT PRIMARY KEY) STRICT;
CREATE TRIGGER disconnect_jobs AFTER DELETE ON ics_subscriptions BEGIN
 UPDATE calendar_imports SET state='cancelled',document=NULL,summary=NULL,dismissed=1
 WHERE json_extract(source,'$.target')=OLD.calendar_id AND state IN ('parsing','ready','queued');
END;

DROP VIEW active_events;
CREATE VIEW active_events AS
 SELECT e.* FROM native_active_events e WHERE NOT EXISTS (
   SELECT 1 FROM ics_instances x JOIN ics_items i ON i.id=x.item_id
   WHERE x.event_id=e.id AND (i.deleted OR json_extract(x.source_time,'$.retired')=1 OR
     (x.exception=0 AND i.until_date IS NOT NULL AND
       coalesce(json_extract(x.source_time,'$.originalDate'),
                substr(json_extract(x.source_time,'$.start'),1,10)) > i.until_date))
 );
CREATE VIEW chat_calendar_spaces AS SELECT * FROM calendar_spaces
 WHERE calendar_id NOT IN (SELECT calendar_id FROM ics_subscriptions);
CREATE VIEW chat_events AS SELECT * FROM active_events
 WHERE calendar_id NOT IN (SELECT calendar_id FROM ics_subscriptions);
