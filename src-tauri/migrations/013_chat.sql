-- Retain completed summaries and their application receipts.
ALTER TABLE audio_jobs ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0
  CHECK(superseded=0 OR (superseded=1 AND summary=1 AND status IN ('ready','applied')));
DROP INDEX one_summary;
CREATE UNIQUE INDEX current_summary ON audio_jobs(asset,note,occurrence)
  WHERE summary=1 AND superseded=0;

-- One library-wide personal Chat. Empty home is not a conversation.
CREATE TABLE chat_settings (
  id INTEGER PRIMARY KEY CHECK(id=1),
  web INTEGER NOT NULL DEFAULT 0 CHECK(web IN (0,1)),
  draft TEXT NOT NULL DEFAULT '' CHECK(length(draft)<=750000)
) STRICT;
INSERT INTO chat_settings(id) VALUES(1);
CREATE TABLE chat_conversations (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=36),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
  updated TEXT NOT NULL,
  draft TEXT NOT NULL DEFAULT '' CHECK(length(draft)<=750000)
) STRICT;
CREATE INDEX chat_recent ON chat_conversations(updated DESC,id DESC);
CREATE TABLE chat_turns (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=36),
  conversation TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL CHECK(seq BETWEEN 1 AND 101),
  prompt TEXT NOT NULL CHECK(length(prompt) BETWEEN 1 AND 100000),
  UNIQUE(conversation,seq)
) STRICT;
CREATE TABLE chat_runs (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=36),
  turn TEXT NOT NULL REFERENCES chat_turns(id) ON DELETE CASCADE,
  answer_id TEXT NOT NULL UNIQUE CHECK(length(answer_id)=36),
  provider TEXT NOT NULL CHECK(provider IN ('OPENAI','OPENROUTER')),
  web INTEGER NOT NULL CHECK(web IN (0,1)),
  status TEXT NOT NULL CHECK(status IN ('pending','streaming','searching','completed','stopped','failed','interrupted')),
  error TEXT,
  answer TEXT NOT NULL DEFAULT '' CHECK(length(CAST(answer AS BLOB))<=262144),
  sources TEXT NOT NULL DEFAULT '[]' CHECK(length(CAST(sources AS BLOB))<=131072)
) STRICT;
CREATE INDEX chat_attempts ON chat_runs(turn);
CREATE UNIQUE INDEX chat_success ON chat_runs(turn) WHERE status='completed';
CREATE TABLE chat_receipts (
  run TEXT NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE,
  step TEXT NOT NULL CHECK(step IN ('answer','search','synthesis')),
  outcome TEXT NOT NULL CHECK(outcome IN ('submitted','completed','unknown','failed')),
  PRIMARY KEY(run,step)
) STRICT;
CREATE TABLE chat_saves (
  operation TEXT PRIMARY KEY NOT NULL CHECK(length(operation)=36),
  answer TEXT NOT NULL REFERENCES chat_runs(answer_id) ON DELETE CASCADE,
  digest TEXT NOT NULL CHECK(length(digest)=64)
) STRICT;
