-- Attachments in R2 have shard 0. Their total is kept here and not in `shards`, where servers from before R2 would pick it for new files.
CREATE TABLE bucket (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  -- 0 sends new files to the databases. Files that are in R2 stay there and keep working.
  enabled INTEGER NOT NULL DEFAULT 1,
  bytes INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0
);
INSERT INTO bucket (id) VALUES (1);
CREATE TRIGGER bucket_added AFTER INSERT ON blobs WHEN NEW.shard = 0 BEGIN
  UPDATE bucket SET bytes = bytes + NEW.bytes, files = files + 1 WHERE id = 1;
END;
CREATE TRIGGER bucket_removed AFTER DELETE ON blobs WHEN OLD.shard = 0 BEGIN
  UPDATE bucket SET bytes = bytes - OLD.bytes, files = files - 1 WHERE id = 1;
END;
