-- Availability is provider evidence. A missing device credential alone cannot
-- invalidate a portable, formerly readable snapshot.
ALTER TABLE dav_accounts ADD COLUMN catalog_due INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dav_accounts ADD COLUMN catalog_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dav_accounts ADD COLUMN catalog_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE dav_accounts ADD COLUMN access_epoch TEXT;
ALTER TABLE dav_calendars ADD COLUMN last_success INTEGER;
ALTER TABLE dav_calendars ADD COLUMN access_epoch TEXT;
ALTER TABLE dav_windows ADD COLUMN problem TEXT;
UPDATE dav_calendars SET last_success=(SELECT max(confirmed) FROM dav_windows w
 WHERE w.calendar_id=dav_calendars.calendar_id);

-- Calendars first discovered in the background have no workspace until selected.
CREATE TABLE dav_candidates(
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES dav_accounts(id) ON DELETE CASCADE,
 collection TEXT NOT NULL, name TEXT NOT NULL, capabilities TEXT NOT NULL CHECK(json_valid(capabilities)),
 UNIQUE(account_id,collection)
) STRICT;

-- Keep negative evidence across restore, including restores of older snapshots.
-- An empty collection denotes an account-wide revocation.
CREATE TABLE dav_denials(
 provider TEXT NOT NULL, identity TEXT NOT NULL, collection TEXT NOT NULL,
 epoch TEXT NOT NULL, PRIMARY KEY(provider,identity,collection)
) STRICT;

CREATE TRIGGER dav_lost_collection AFTER UPDATE OF available ON dav_calendars
WHEN NEW.available=0 BEGIN
 INSERT OR REPLACE INTO dav_denials SELECT provider,identity,NEW.collection,NEW.access_epoch
   FROM dav_accounts WHERE id=NEW.account_id;
 DELETE FROM dav_windows WHERE calendar_id=NEW.calendar_id;
 UPDATE ics_instances SET source_time=json_set(source_time,'$.retired',1)
   WHERE item_id IN (SELECT id FROM ics_items WHERE calendar_id=NEW.calendar_id);
END;

CREATE TRIGGER dav_lost_account AFTER UPDATE OF problem ON dav_accounts
WHEN NEW.problem='revoked' BEGIN
 INSERT OR REPLACE INTO dav_denials VALUES(NEW.provider,NEW.identity,'',NEW.access_epoch);
 UPDATE dav_calendars SET available=0,access_epoch=coalesce(
   (SELECT epoch FROM dav_denials WHERE provider=NEW.provider AND identity=NEW.identity
      AND collection=dav_calendars.collection),lower(hex(randomblob(16)))),
   generation=generation+1 WHERE account_id=NEW.id;
END;

UPDATE dav_calendars SET available=0,access_epoch=lower(hex(randomblob(16))) WHERE available=0;
UPDATE dav_accounts SET handle=NULL,access_epoch=lower(hex(randomblob(16))),problem='revoked' WHERE problem='revoked';

CREATE VIEW dav_status AS SELECT c.*,
  (SELECT count(*)=2 FROM dav_windows w WHERE w.calendar_id=c.calendar_id
    AND w.first IN(date('now','-30 days'),date('now','+30 days'))
    AND julianday(w.until_day)-julianday(w.first)=60 AND w.confirmed>unixepoch()-300) fresh
 FROM dav_calendars c;
DROP VIEW visible_dav;
CREATE VIEW visible_dav AS SELECT c.*,a.provider,a.handle,a.identity,a.revision,a.account,a.origin,
 a.problem AS connection_problem,a.retry AS blocked,a.catalog_generation
 FROM dav_status c JOIN dav_accounts a ON c.account_id=a.id
 WHERE a.active AND a.problem IS NOT 'revoked' AND c.selected AND c.available;
