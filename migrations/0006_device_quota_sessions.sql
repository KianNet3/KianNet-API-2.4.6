ALTER TABLE user_quotas ADD COLUMN free_used_ms INTEGER NOT NULL DEFAULT 0 CHECK (free_used_ms >= 0);
ALTER TABLE user_quotas ADD COLUMN purchased_used_ms INTEGER NOT NULL DEFAULT 0 CHECK (purchased_used_ms >= 0);

CREATE TABLE IF NOT EXISTS devices (
  device_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  secret_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','blocked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);

CREATE TABLE IF NOT EXISTS device_sessions (
  session_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  started_at_ms INTEGER NOT NULL,
  last_heartbeat_ms INTEGER NOT NULL,
  quota_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  FOREIGN KEY (device_id) REFERENCES devices(device_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_device_sessions_active ON device_sessions(device_id, active);

INSERT OR IGNORE INTO app_settings (setting_key, setting_value)
VALUES
  ('price_per_minute_30_days_toman', '1000'),
  ('price_per_minute_60_days_toman', '1650');
INSERT OR IGNORE INTO app_settings (setting_key, setting_value)
VALUES
  ('free_quota_enabled', 'true'),
  ('free_quota_first_session_minutes', '40');

CREATE UNIQUE INDEX IF NOT EXISTS idx_device_sessions_one_active
  ON device_sessions(device_id) WHERE active = 1;
