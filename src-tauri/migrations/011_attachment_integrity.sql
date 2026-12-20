-- Older imports have no trustworthy historical digest.
ALTER TABLE attachments ADD COLUMN sha256 TEXT CHECK(length(sha256)=64 AND sha256 NOT GLOB '*[^0-9a-f]*');
