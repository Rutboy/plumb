-- Context revisions separate history from the data admitted for a new turn.
CREATE TABLE chat_scope(
 conversation TEXT PRIMARY KEY REFERENCES chat_conversations(id) ON DELETE CASCADE,
 scope TEXT NOT NULL CHECK(scope='ALL_SPACES' OR length(scope)=36),
 revision INTEGER NOT NULL CHECK(revision>=1)
) STRICT;
CREATE TABLE chat_context(
 run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 spaces TEXT NOT NULL CHECK(json_valid(spaces) AND json_type(spaces)='array'),
 today TEXT NOT NULL,
 zone TEXT NOT NULL,
 activity TEXT,
 private INTEGER NOT NULL DEFAULT 0 CHECK(private IN (0,1))
) STRICT;

ALTER TABLE chat_receipts RENAME TO previous_receipts;
CREATE TABLE chat_receipts(
 run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
 step TEXT NOT NULL CHECK(step IN ('answer','search','synthesis','round1','round2','round3','round4','round5','round6','round7','review')),
 outcome TEXT NOT NULL CHECK(outcome IN ('submitted','completed','unknown','failed')),
 PRIMARY KEY(run,step)
) STRICT;
INSERT INTO chat_receipts SELECT * FROM previous_receipts;
DROP TABLE previous_receipts;
