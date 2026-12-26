-- Planning a search does not grant permission to dispatch it.
CREATE TABLE chat_web_blocked(
  run TEXT PRIMARY KEY NOT NULL REFERENCES chat_runs(id) ON DELETE CASCADE
) STRICT;
CREATE TABLE chat_web_dismissal(
  id INTEGER PRIMARY KEY CHECK(id=1)
) STRICT;
-- An operation can be acknowledged again only with the same file versions.
CREATE TABLE chat_followup_files(
  followup TEXT NOT NULL REFERENCES chat_followups(id) ON DELETE CASCADE,
  file TEXT PRIMARY KEY NOT NULL REFERENCES chat_files(id) ON DELETE CASCADE,
  version TEXT NOT NULL
) STRICT;
