-- Device inventories never participate in restore.
CREATE TABLE dav_credentials(handle TEXT PRIMARY KEY) STRICT;
CREATE TABLE dav_accounts(
 id TEXT PRIMARY KEY, provider TEXT NOT NULL CHECK(provider IN ('YANDEX','CALDAV')),
 identity TEXT NOT NULL, account TEXT NOT NULL, origin TEXT NOT NULL,
 active INTEGER NOT NULL, handle TEXT UNIQUE, revision TEXT NOT NULL,
 problem TEXT, retry INTEGER NOT NULL DEFAULT 0,
 UNIQUE(provider,identity)
) STRICT;
CREATE UNIQUE INDEX one_active_provider ON dav_accounts(provider) WHERE active;
CREATE TABLE dav_calendars(
 calendar_id TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES dav_accounts(id), collection TEXT NOT NULL,
 capabilities TEXT NOT NULL CHECK(json_valid(capabilities)),
 selected INTEGER NOT NULL, available INTEGER NOT NULL DEFAULT 1,
 generation INTEGER NOT NULL DEFAULT 0, problem TEXT, failures INTEGER NOT NULL DEFAULT 0,
 retry INTEGER NOT NULL DEFAULT 0, last_attempt INTEGER NOT NULL DEFAULT 0,
 UNIQUE(account_id,collection)
) STRICT;
CREATE TABLE dav_windows(
 calendar_id TEXT NOT NULL REFERENCES dav_calendars(calendar_id) ON DELETE CASCADE,
 first TEXT NOT NULL, until_day TEXT NOT NULL, confirmed INTEGER,
 requested INTEGER, window_retry INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(calendar_id,first,until_day)
) STRICT;
CREATE TABLE dav_resources(
 item_id TEXT PRIMARY KEY REFERENCES ics_items(id) ON DELETE CASCADE,
 href_hash TEXT NOT NULL, etag TEXT
) STRICT;
CREATE VIEW external_calendars AS SELECT calendar_id FROM ics_subscriptions
 UNION ALL SELECT calendar_id FROM dav_calendars;
CREATE VIEW visible_dav AS SELECT c.*,a.provider,a.handle,a.identity,a.revision,a.account,a.origin,a.problem AS connection_problem,a.retry AS blocked
 FROM dav_calendars c JOIN dav_accounts a ON c.account_id=a.id WHERE a.active AND c.selected AND c.available;
DROP VIEW chat_calendar_spaces;
DROP VIEW chat_events;
DROP VIEW active_events;

CREATE VIEW active_events AS
 SELECT e.* FROM native_active_events e WHERE NOT EXISTS (
   SELECT 1 FROM ics_instances x JOIN ics_items i ON i.id=x.item_id
   WHERE x.event_id=e.id AND (i.deleted OR json_extract(x.source_time,'$.retired')=1 OR
     (x.exception=0 AND i.until_date IS NOT NULL AND
       coalesce(json_extract(x.source_time,'$.originalDate'),
                substr(json_extract(x.source_time,'$.start'),1,10)) > i.until_date))
 ) AND (e.calendar_id NOT IN (SELECT calendar_id FROM dav_calendars)
        OR e.calendar_id IN (SELECT calendar_id FROM visible_dav));
CREATE VIEW chat_calendar_spaces AS SELECT * FROM calendar_spaces
 WHERE calendar_id NOT IN (SELECT calendar_id FROM external_calendars);
CREATE VIEW chat_events AS SELECT * FROM active_events
 WHERE calendar_id NOT IN (SELECT calendar_id FROM external_calendars);

-- Inventory of legacy SHA-256 fingerprints, consumed once under the vault lock.
CREATE TABLE legacy_links(hash TEXT PRIMARY KEY) STRICT;
INSERT INTO legacy_links SELECT fingerprint FROM ics_subscriptions UNION
 SELECT fingerprint FROM calendar_imports WHERE source IS NOT NULL;
-- A v22 restore could remove source from a completed subscription receipt.
UPDATE calendar_imports SET fingerprint='' WHERE source IS NULL AND state='completed'
 AND (fingerprint IN (SELECT hash FROM legacy_links) OR
      json_extract(result,'$.calendarId') IN (SELECT calendar_id FROM ics_subscriptions));
CREATE TABLE calendar_epoch(value TEXT NOT NULL) STRICT;
INSERT INTO calendar_epoch VALUES(lower(hex(randomblob(16))));

-- Old previews discarded METHOD. Never publish an unverified legacy preview.
UPDATE calendar_imports SET state='failed',document=NULL,summary=NULL,
 source=json_set(source,'$.problem','format') WHERE source IS NOT NULL AND state IN ('ready','queued');
