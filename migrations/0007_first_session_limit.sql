ALTER TABLE device_sessions
  ADD COLUMN session_limit_ms INTEGER NOT NULL DEFAULT 0 CHECK (session_limit_ms >= 0);
