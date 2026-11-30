-- Research only changes drafts; approved publications remain immutable.
ALTER TABLE meetings ADD COLUMN research_write_token TEXT;
ALTER TABLE meetings ADD COLUMN research_manual_revision INTEGER;
UPDATE meetings SET research_manual_revision=revision;
CREATE TABLE research_draft_bases (
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)),
  PRIMARY KEY (meeting_id, revision)
);
CREATE TABLE research_samples (
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  sample_id TEXT NOT NULL,
  generation TEXT NOT NULL UNIQUE,
  identity TEXT NOT NULL CHECK (json_valid(identity)),
  bottle_id TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 0,
  manual_fields TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(manual_fields)),
  auto_fields TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(auto_fields)),
  suggestions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(suggestions)),
  PRIMARY KEY (meeting_id, sample_id)
);
CREATE TABLE research_jobs (
  id TEXT PRIMARY KEY,
  meeting_id TEXT NOT NULL,
  sample_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','unavailable','retry','budget_limited','complete','no_evidence','failed','stale')),
  error TEXT,
  search_attempts INTEGER NOT NULL DEFAULT 0,
  ai_attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER,
  lease_token TEXT,
  lease_until INTEGER,
  sources TEXT CHECK (sources IS NULL OR json_valid(sources)),
  result TEXT CHECK (result IS NULL OR json_valid(result)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX research_jobs_pending ON research_jobs(status,next_attempt,created_at);
CREATE TABLE research_usage (
  provider TEXT NOT NULL CHECK (provider IN ('tavily','ai')),
  period TEXT NOT NULL,
  used INTEGER NOT NULL CHECK (used >= 0),
  PRIMARY KEY (provider, period)
);
-- Reservations are never refunded: a timeout may still have consumed provider quota.
CREATE TABLE research_reservations (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES research_jobs(id),
  provider TEXT NOT NULL CHECK (provider IN ('tavily','ai')),
  created_at INTEGER NOT NULL
);
