-- Apply purchased daily minutes exactly once when a pending purchase becomes paid.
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
