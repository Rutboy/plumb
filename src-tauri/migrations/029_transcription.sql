-- SQLite applies this migration inside the library upgrade transaction.
CREATE TEMP TABLE saved_audio_jobs AS SELECT * FROM audio_jobs ORDER BY rowid;
CREATE TEMP TABLE saved_audio_stages AS SELECT * FROM audio_stages;
DROP TRIGGER purge_audio_summaries;
DROP TRIGGER fence_audio_application;
DROP TABLE audio_stages;
DROP TABLE audio_jobs;

-- One transcription per immutable attachment, one summary per occurrence.
CREATE TABLE audio_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  asset TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  note TEXT NOT NULL,
  occurrence TEXT NOT NULL,
  summary INTEGER NOT NULL CHECK(summary IN (0,1)),
  provider TEXT NOT NULL CHECK(provider IN ('OPENAI','OPENROUTER') OR (provider='TINYASR' AND summary=0)),
  connection TEXT NOT NULL,
  run TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('queued','sending','paused','uncertain','failed','done','ready','applied')),
  error TEXT,
  total INTEGER NOT NULL DEFAULT 0 CHECK(total BETWEEN 0 AND 181),
  result TEXT CHECK(length(CAST(result AS BLOB))<=3000000),
  superseded INTEGER NOT NULL DEFAULT 0 CHECK(superseded=0 OR (superseded=1 AND summary=1 AND status IN ('ready','applied'))),
  CHECK((status IN ('done','ready','applied'))=(result IS NOT NULL)),
  CHECK((summary=1 AND status<>'done') OR (summary=0 AND status NOT IN ('ready','applied'))),
  CHECK(provider<>'TINYASR' OR status<>'uncertain')
) STRICT;
CREATE UNIQUE INDEX one_transcript ON audio_jobs(asset) WHERE summary=0;
CREATE UNIQUE INDEX current_summary ON audio_jobs(asset,note,occurrence) WHERE summary=1 AND superseded=0;
CREATE INDEX queued_audio ON audio_jobs(status);
CREATE TABLE audio_stages (
  job TEXT NOT NULL REFERENCES audio_jobs(id) ON DELETE CASCADE,
  level INTEGER NOT NULL CHECK(level BETWEEN 0 AND 4),
  part INTEGER NOT NULL CHECK(part BETWEEN 0 AND 180),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  text TEXT NOT NULL CHECK(length(CAST(text AS BLOB))<=128000),
  PRIMARY KEY(job,level,part)
) STRICT;

-- Trashing a note retains its recovery results. Purging it retires the
-- occurrence-specific jobs without discarding the shared asset transcript.
CREATE TRIGGER purge_audio_summaries AFTER DELETE ON notes BEGIN
  DELETE FROM audio_jobs WHERE note=old.id AND summary=1;
END;

-- An ordinary edit may contain an edited copy of an unacknowledged
-- insertion. Once the source changed it is no longer safe to offer replay.
CREATE TRIGGER fence_audio_application AFTER UPDATE OF markdown ON notes
WHEN old.markdown<>new.markdown BEGIN
  UPDATE audio_jobs SET error='COPY_ONLY'
   WHERE note=new.id AND status='ready' AND error='REVIEW';
END;
CREATE INDEX audio_by_note ON audio_jobs(note,status);

INSERT INTO audio_jobs SELECT * FROM temp.saved_audio_jobs ORDER BY rowid;
INSERT INTO audio_stages SELECT * FROM temp.saved_audio_stages;
DROP TABLE temp.saved_audio_stages;
DROP TABLE temp.saved_audio_jobs;

-- Transcription from the attachment details, independently of a Chat turn or run.
CREATE TABLE chat_speech_jobs (
  file TEXT PRIMARY KEY NOT NULL REFERENCES chat_files(id) ON DELETE CASCADE,
  version TEXT NOT NULL CHECK(length(version)=131),
  provider TEXT NOT NULL CHECK(provider IN ('OPENAI','OPENROUTER','TINYASR')),
  connection TEXT NOT NULL CHECK(length(connection)<=256),
  run TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('queued','sending','paused','uncertain','failed','done')),
  error TEXT,
  total INTEGER NOT NULL CHECK(total BETWEEN 1 AND 180),
  result TEXT CHECK(length(CAST(result AS BLOB))<=3000000),
  CHECK((status='done')=(result IS NOT NULL)),
  CHECK(provider<>'TINYASR' OR status<>'uncertain')
) STRICT;
CREATE INDEX queued_chat_speech ON chat_speech_jobs(status);
CREATE TABLE chat_speech_parts (
  file TEXT NOT NULL REFERENCES chat_speech_jobs(file) ON DELETE CASCADE,
  part INTEGER NOT NULL CHECK(part BETWEEN 0 AND 179),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  text TEXT NOT NULL CHECK(length(CAST(text AS BLOB))<=128000),
  PRIMARY KEY(file,part)
) STRICT;
