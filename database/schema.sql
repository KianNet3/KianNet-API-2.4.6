PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id TEXT UNIQUE,
  device_id TEXT UNIQUE,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'blocked')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS user_quotas (
  user_id INTEGER PRIMARY KEY,
  free_daily_minutes INTEGER NOT NULL DEFAULT 70 CHECK (free_daily_minutes >= 0),
  purchased_daily_minutes INTEGER NOT NULL DEFAULT 0 CHECK (purchased_daily_minutes >= 0),
  used_today_minutes INTEGER NOT NULL DEFAULT 0 CHECK (used_today_minutes >= 0),
  quota_date TEXT,
  subscription_expires_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS purchases (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  minutes_per_day INTEGER NOT NULL CHECK (minutes_per_day >= 1),
  duration_days INTEGER NOT NULL DEFAULT 30 CHECK (duration_days >= 1),
  price_toman INTEGER NOT NULL CHECK (price_toman >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'rejected', 'cancelled')),
  payment_reference TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  paid_at TEXT,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);
CREATE INDEX IF NOT EXISTS idx_purchases_user_created ON purchases(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_purchases_status ON purchases(status);
CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_logs(created_at);

INSERT OR IGNORE INTO app_settings (setting_key, setting_value)
VALUES
  ('default_free_daily_minutes', '70'),
  ('default_purchase_duration_days', '30'),
  ('price_per_minute_toman', '800');

-- Mirror of migration 0002: approved purchases update quota once.
CREATE TRIGGER IF NOT EXISTS trg_purchase_paid_apply_quota
AFTER UPDATE OF status ON purchases
FOR EACH ROW
WHEN OLD.status = 'pending' AND NEW.status = 'paid'
BEGIN
  INSERT OR IGNORE INTO user_quotas (user_id) VALUES (NEW.user_id);
  UPDATE user_quotas
  SET purchased_daily_minutes = purchased_daily_minutes + NEW.minutes_per_day,
      subscription_expires_at = strftime(
        '%Y-%m-%dT%H:%M:%fZ',
        julianday(
          CASE
            WHEN subscription_expires_at IS NOT NULL
             AND subscription_expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            THEN subscription_expires_at
            ELSE strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          END
        ) + NEW.duration_days
      ),
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE user_id = NEW.user_id;
END;
