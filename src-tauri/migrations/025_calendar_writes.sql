-- Compact receipts survive a rollback to an older library. No FK cascade,
-- credentials, private URLs, request bodies or server error messages.
CREATE TABLE dav_writes(
 request TEXT PRIMARY KEY, payload TEXT NOT NULL, provider TEXT NOT NULL,
 source TEXT NOT NULL, collection TEXT NOT NULL, calendar_id TEXT NOT NULL,
 workspace TEXT NOT NULL, event TEXT, new_uid TEXT NOT NULL, day TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('prepared','sent','unknown','confirmed','failed','unconfirmed')),
 problem TEXT, proof TEXT NOT NULL, href_hash TEXT, removing INTEGER NOT NULL DEFAULT 0,
 remap TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(remap)),
 attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
 lease INTEGER NOT NULL DEFAULT (unixepoch()+90), restored INTEGER NOT NULL DEFAULT 0,
 binding TEXT, dispatch TEXT, sent_at INTEGER, uid_hash TEXT,
 locator_saved INTEGER NOT NULL DEFAULT 0,
 checks INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0,
 expires INTEGER NOT NULL DEFAULT (unixepoch()+86400)
) STRICT;
CREATE INDEX dav_recovery ON dav_writes(provider,phase,due);
CREATE INDEX dav_pending ON dav_writes(calendar_id) WHERE phase IN ('prepared','sent','unknown');

-- A workspace removal/re-add must not revive an open form or in-flight request.
CREATE TRIGGER dav_link_removed AFTER DELETE ON calendar_links BEGIN
 UPDATE dav_accounts SET revision=lower(hex(randomblob(16)))
 WHERE id=(SELECT account_id FROM dav_calendars WHERE calendar_id=OLD.calendar_id);
END;
CREATE TRIGGER dav_link_added AFTER INSERT ON calendar_links BEGIN
 UPDATE dav_accounts SET revision=lower(hex(randomblob(16)))
 WHERE id=(SELECT account_id FROM dav_calendars WHERE calendar_id=NEW.calendar_id);
END;
CREATE TRIGGER dav_anchor_changed AFTER UPDATE OF workspace_id ON calendars
WHEN OLD.workspace_id<>NEW.workspace_id BEGIN
 UPDATE dav_accounts SET revision=lower(hex(randomblob(16)))
 WHERE id=(SELECT account_id FROM dav_calendars WHERE calendar_id=NEW.id);
END;
CREATE TRIGGER dav_permissions_changed AFTER UPDATE OF available,capabilities ON dav_calendars
WHEN NEW.available<>OLD.available OR NEW.capabilities<>OLD.capabilities BEGIN
 UPDATE dav_accounts SET revision=lower(hex(randomblob(16))) WHERE id=NEW.account_id;
END;
