ALTER TABLE notes ADD COLUMN wiki_bindings TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(wiki_bindings) AND json_type(wiki_bindings) = 'array');

ALTER TABLE note_versions ADD COLUMN wiki_bindings TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(wiki_bindings) AND json_type(wiki_bindings) = 'array');
