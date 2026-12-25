-- Store managed bytes outside the renderer-visible media protocol.
CREATE TABLE chat_files(
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 owner TEXT REFERENCES chat_conversations(id) ON DELETE CASCADE,
 turn TEXT REFERENCES chat_turns(id) ON DELETE CASCADE,
 generated TEXT REFERENCES chat_runs(id) ON DELETE CASCADE,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 255),
 format TEXT NOT NULL,
 media INTEGER NOT NULL CHECK(media IN (0,1)),
 size INTEGER NOT NULL CHECK(size BETWEEN 1 AND CASE media WHEN 1 THEN 67108864 ELSE 10485760 END),
 sha TEXT NOT NULL CHECK(length(sha)=64),
 created INTEGER NOT NULL DEFAULT(unixepoch()),
 status TEXT NOT NULL CHECK(status IN ('PROCESSING','READY','FAILED')),
 error TEXT,
 ticket TEXT NOT NULL,
 retries INTEGER NOT NULL DEFAULT 0 CHECK(retries BETWEEN 0 AND 3),
 retried INTEGER,
 CHECK(turn IS NULL OR (generated IS NULL AND owner IS NOT NULL AND status='READY')),
 CHECK(generated IS NULL OR (owner IS NOT NULL AND status='READY' AND format IN ('TXT','MD')))
) STRICT;
CREATE INDEX chat_file_owner ON chat_files(owner,turn,generated);
CREATE TABLE chat_originals(
 file TEXT PRIMARY KEY REFERENCES chat_files(id) ON DELETE CASCADE,
 bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 67108864)
) STRICT;
CREATE TABLE chat_extracts(
 file TEXT PRIMARY KEY REFERENCES chat_files(id) ON DELETE CASCADE,
 data TEXT NOT NULL CHECK(length(CAST(data AS BLOB)) BETWEEN 1 AND 2097152 AND json_valid(data)),
 sha TEXT NOT NULL CHECK(length(sha)=64)
) STRICT;
CREATE TABLE chat_snapshots(
 turn TEXT PRIMARY KEY REFERENCES chat_turns(id) ON DELETE CASCADE,
 files TEXT NOT NULL CHECK(json_valid(files) AND json_array_length(files) BETWEEN 1 AND 10)
) STRICT;
CREATE TABLE chat_proofs(
 run TEXT PRIMARY KEY REFERENCES chat_runs(id) ON DELETE CASCADE,
 proof TEXT NOT NULL CHECK(json_valid(proof))
) STRICT;
CREATE TABLE chat_followups(
 id TEXT PRIMARY KEY CHECK(length(id)=36),
 run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
 text TEXT NOT NULL CHECK(length(text) BETWEEN 1 AND 32000)
) STRICT;
CREATE TABLE chat_stages(
 run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
 file TEXT NOT NULL REFERENCES chat_files(id) ON DELETE CASCADE,
 step TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('submitted','completed','unknown')),
 result TEXT,
 sha TEXT,
 PRIMARY KEY(run,file,step)
) STRICT;
CREATE INDEX chat_stage_cache ON chat_stages(file,step,state);
