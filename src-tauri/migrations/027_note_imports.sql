CREATE TABLE note_imports (
    operation TEXT PRIMARY KEY NOT NULL,
    digest TEXT NOT NULL,
    folders INTEGER NOT NULL
) STRICT;
