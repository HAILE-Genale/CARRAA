CREATE TABLE IF NOT EXISTS auth_attempts (
  scope TEXT NOT NULL CHECK(scope IN ('setup','login')),
  key_hash TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  window_started_at INTEGER NOT NULL,
  locked_until INTEGER,
  PRIMARY KEY(scope,key_hash)
);

CREATE INDEX IF NOT EXISTS auth_attempts_locked_until ON auth_attempts(locked_until);
