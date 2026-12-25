-- Storage databases hold only encrypted attachment chunks.
-- k = blob id * 10000 + chunk number, so each chunk costs exactly one row written.
CREATE TABLE chunks (
  k INTEGER PRIMARY KEY,
  data BLOB NOT NULL
);
