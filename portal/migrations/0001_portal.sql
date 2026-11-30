CREATE TABLE catalog (
  kind TEXT NOT NULL CHECK (kind IN ('member', 'distillery')),
  id TEXT NOT NULL,
  name_key TEXT NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  PRIMARY KEY (kind, id),
  UNIQUE (kind, name_key)
);
CREATE TABLE meetings (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  published_data TEXT CHECK (published_data IS NULL OR json_valid(published_data))
);
CREATE INDEX meetings_date ON meetings(date);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, expires INTEGER NOT NULL, verifier TEXT NOT NULL);
CREATE INDEX sessions_expiry ON sessions(expires);
CREATE TABLE login_attempts (id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings(key,value) VALUES ('publication_version','0');
CREATE TABLE jobs (
  id TEXT PRIMARY KEY,
  version INTEGER NOT NULL UNIQUE,
  meeting_id TEXT,
  edit_revision INTEGER,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('queued','publishing','published','failed')),
  error TEXT,
  run_url TEXT,
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER
);
CREATE INDEX jobs_pending ON jobs(status,next_attempt);
