CREATE TABLE IF NOT EXISTS item_details (
  item_id TEXT PRIMARY KEY NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  due TEXT,
  position INTEGER
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS list_readers (
  list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  reader_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 60),
  PRIMARY KEY(list_id, reader_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reader_lists ON list_readers(reader_id, list_id);
