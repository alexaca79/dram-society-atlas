CREATE TABLE chart_intent_usage (
  period TEXT PRIMARY KEY,
  used INTEGER NOT NULL CHECK (used >= 0)
);
