CREATE TABLE IF NOT EXISTS subscription_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  minutes_per_day INTEGER NOT NULL CHECK (minutes_per_day >= 1 AND minutes_per_day <= 1000000),
  duration_days INTEGER NOT NULL CHECK (duration_days >= 1 AND duration_days <= 3650),
  price_toman INTEGER NOT NULL CHECK (price_toman >= 0 AND price_toman <= 1000000000),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_subscription_plans_enabled_sort
  ON subscription_plans(enabled, sort_order, created_at);
