-- Configurable advertisement slots. Disabled by default until app-side rendering is implemented.
INSERT OR IGNORE INTO app_settings (setting_key, setting_value)
VALUES
  ('ads_home_enabled', 'false'),
  ('ads_interstitial_enabled', 'false'),
  ('ads_items', '[]');