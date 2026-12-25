CREATE TABLE chat_policy(
 conversation TEXT PRIMARY KEY REFERENCES chat_conversations(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('ASK','AUTO')),
 epoch INTEGER NOT NULL CHECK(epoch>=1)
) STRICT;
CREATE TABLE chat_authority(
 run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('ASK','AUTO')),
 epoch INTEGER NOT NULL CHECK(epoch>=1)
) STRICT;
-- Only a successful terminal transaction can publish proposals.
CREATE TABLE chat_actions(
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
 revision TEXT NOT NULL CHECK(length(revision)=64),
 plan TEXT NOT NULL CHECK(json_valid(plan) AND length(CAST(plan AS BLOB))<=1000000),
 status TEXT NOT NULL CHECK(status IN ('READY','APPLIED','REJECTED','REVISED','UNDONE','CONFLICT','UNDO_CONFLICT')),
 expires INTEGER NOT NULL,
 automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1)),
 postimage TEXT,
 undo_id TEXT UNIQUE,
 CHECK((status IN ('APPLIED','UNDONE','UNDO_CONFLICT'))=(postimage IS NOT NULL)),
 CHECK((status='UNDONE')=(undo_id IS NOT NULL))
) STRICT;
CREATE INDEX chat_action_run ON chat_actions(run);
