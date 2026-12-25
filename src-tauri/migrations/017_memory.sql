CREATE TABLE memory_state(
 id INTEGER PRIMARY KEY CHECK(id=1),
 library TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))) CHECK(length(library)=32),
 generation INTEGER NOT NULL DEFAULT 1 CHECK(generation>0),
 stamp TEXT NOT NULL DEFAULT(lower(hex(randomblob(16)))) CHECK(length(stamp)=32),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
 restored INTEGER NOT NULL DEFAULT 0 CHECK(restored IN (0,1) AND (restored=0 OR enabled=0))
) STRICT;
INSERT INTO memory_state(id) VALUES(1);

CREATE TABLE memory_facts(
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 category TEXT NOT NULL CHECK(category IN ('WORK','PREFERENCE')),
 space TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
 preference TEXT,
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 2000),
 attributes TEXT NOT NULL CHECK(json_valid(attributes) AND json_type(attributes)='object'),
 dependencies TEXT NOT NULL CHECK(json_valid(dependencies) AND json_type(dependencies)='array' AND json_array_length(dependencies)<=12),
 fingerprint TEXT UNIQUE NOT NULL CHECK(length(fingerprint)=64),
 revision INTEGER NOT NULL CHECK(revision>0),
 created INTEGER NOT NULL DEFAULT(unixepoch()),
 updated INTEGER NOT NULL DEFAULT(unixepoch()),
 CHECK((category='WORK' AND space IS NOT NULL AND preference IS NULL)
 OR (category='PREFERENCE' AND space IS NULL AND attributes='{}' AND dependencies='[]'
 AND preference IS NOT NULL AND preference IN ('SHORT','DETAILED','RUSSIAN','ENGLISH','LISTS','PROSE') AND body=preference))
) STRICT;
CREATE INDEX memory_recent ON memory_facts(space,updated DESC);
CREATE UNIQUE INDEX memory_groups ON memory_facts(
 CASE WHEN preference IN ('SHORT','DETAILED') THEN 1 WHEN preference IN ('RUSSIAN','ENGLISH') THEN 2 ELSE 3 END
) WHERE category='PREFERENCE';

CREATE TABLE memory_changes(
 fact TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL, body TEXT NOT NULL, attributes TEXT NOT NULL,
 dependencies TEXT NOT NULL, changed INTEGER NOT NULL, PRIMARY KEY(fact,revision)
) STRICT;
CREATE TABLE memory_origins(
 fact TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,
 marker TEXT NOT NULL CHECK(length(marker)=64), PRIMARY KEY(fact,marker)
) STRICT;
-- A restore tombstone is distinct from a possibly shared automatic extraction marker.
CREATE TABLE memory_suppression(marker TEXT PRIMARY KEY CHECK(length(marker)=64 OR (length(marker)=69 AND substr(marker,1,1)='!'))) STRICT;
CREATE TABLE memory_operations(
 id TEXT PRIMARY KEY, run TEXT, action TEXT NOT NULL CHECK(action IN ('save','set_preference','forget','clear','toggle','check')),
 fingerprint TEXT NOT NULL CHECK(length(fingerprint)=64),
 status TEXT NOT NULL CHECK(status IN ('PENDING','SUCCEEDED','FAILED','UNKNOWN')),
 fact TEXT, revision INTEGER, code TEXT
) STRICT;
CREATE INDEX memory_by_run ON memory_operations(run);
CREATE TABLE memory_runs(
 run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
 library TEXT NOT NULL, generation INTEGER NOT NULL, writable INTEGER NOT NULL,
 decision TEXT, choices TEXT CHECK(choices IS NULL OR json_valid(choices))
) STRICT;

CREATE VIRTUAL TABLE memory_search USING fts5(body,attributes,tokenize='unicode61');
CREATE TRIGGER memory_insert AFTER INSERT ON memory_facts BEGIN
 INSERT INTO memory_search(rowid,body,attributes) VALUES(new.rowid,new.body,new.attributes);
END;
CREATE TRIGGER memory_update AFTER UPDATE ON memory_facts BEGIN
 DELETE FROM memory_search WHERE rowid=old.rowid;
 INSERT INTO memory_search(rowid,body,attributes) VALUES(new.rowid,new.body,new.attributes);
END;
CREATE TRIGGER memory_delete BEFORE DELETE ON memory_facts BEGIN
 DELETE FROM memory_search WHERE rowid=old.rowid;
 UPDATE memory_state SET stamp=lower(hex(randomblob(16)));
 INSERT OR IGNORE INTO memory_suppression SELECT '!'||library||old.id FROM memory_state;
 INSERT OR IGNORE INTO memory_suppression SELECT marker FROM memory_origins WHERE fact=old.id;
END;
