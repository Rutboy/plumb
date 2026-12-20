ALTER TABLE calendars ADD COLUMN color TEXT NOT NULL DEFAULT 'blue';
ALTER TABLE calendars ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE events ADD COLUMN details TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details) AND json_type(details)='object');
