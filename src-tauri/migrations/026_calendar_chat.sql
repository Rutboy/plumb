-- Local authority only. Neither table is imported from a backup.
CREATE TABLE dav_chat_policy(
 account_id TEXT PRIMARY KEY REFERENCES dav_accounts(id) ON DELETE CASCADE,
 identity TEXT NOT NULL, handle TEXT, revision TEXT NOT NULL,
 calendars TEXT NOT NULL CHECK(json_valid(calendars))
) STRICT;

CREATE TRIGGER dav_chat_rebind AFTER UPDATE OF handle,identity,active ON dav_accounts
WHEN NEW.handle IS NOT OLD.handle OR NEW.identity<>OLD.identity OR NOT NEW.active BEGIN
 DELETE FROM dav_chat_policy WHERE account_id=NEW.id;
END;

-- Narrowing is irreversible even when the same selection later returns.
CREATE TRIGGER dav_chat_narrow AFTER UPDATE OF selected,available ON dav_calendars
WHEN NOT NEW.selected OR NOT NEW.available BEGIN
 UPDATE dav_chat_policy SET revision=lower(hex(randomblob(16))),
 calendars=(SELECT json_group_array(value) FROM json_each(calendars) WHERE value<>NEW.calendar_id)
 WHERE account_id=NEW.account_id AND NEW.calendar_id IN (SELECT value FROM json_each(calendars));
END;

CREATE VIEW dav_chat_access AS
 SELECT v.calendar_id,s.workspace_id,p.revision
 FROM visible_dav v JOIN dav_chat_policy p ON p.account_id=v.account_id
 JOIN calendar_spaces s USING(calendar_id)
 WHERE p.identity=v.identity AND p.handle=v.handle AND v.connection_problem IS NOT 'identity'
 AND v.calendar_id IN (SELECT value FROM json_each(p.calendars));

CREATE TABLE chat_dav_scope(
 run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
 calendar_id TEXT NOT NULL, workspace_id TEXT NOT NULL, revision TEXT NOT NULL,
 PRIMARY KEY(run,calendar_id,workspace_id)
) STRICT;

CREATE VIEW chat_dav_live AS
 SELECT f.* FROM chat_dav_scope f JOIN dav_chat_access a USING(calendar_id,workspace_id,revision);

CREATE TRIGGER dav_chat_wrong_source AFTER UPDATE OF problem ON dav_accounts
WHEN NEW.problem='identity' BEGIN
 DELETE FROM dav_chat_policy WHERE account_id=NEW.id;
END;
