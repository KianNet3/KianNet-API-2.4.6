# KianNet Central API

Central API and D1 database for KianNet VPN, Admin Panel 2.4 and the existing Telegram bot.

## Deployment safety

Changes in this branch are prepared for review only. Do not merge/deploy until the API and panel have been tested together. Migration `0003` deliberately keeps `minimum_supported_app_version` at `2.4.5`; this does **not** block the current app. Change it to `2.4.6` only after the 2.4.6 APK is built, released and verified.

## Authentication

- Public: `GET /health`, `GET /app/version-check?version=2.4.5`.
- Bot: send `x-api-key: BOT_API_KEY`.
- Admin service calls: send `x-api-key: ADMIN_API_KEY`.
- Admin browser login: `POST /admin/auth/login` with JSON `{"password":"<ADMIN_API_KEY>"}`. It returns an HMAC-signed bearer token valid for 8 hours. Use `Authorization: Bearer <token>` for admin routes. The browser must never contain a hard-coded API key.

## App version policy

`GET /app/version-check?version=<version>` returns `allowed`, `force_update`, `current_version`, `minimum_supported_version`, update message and optional download URL. A version below the configured minimum receives HTTP 426.

Admin settings:
- `GET /admin/settings`
- `PATCH /admin/settings`

Example request:
```json
{
  "latest_app_version": "2.4.6",
  "minimum_supported_app_version": "2.4.5",
  "app_update_message": "نسخه جدید منتشر شده است.",
  "app_download_url": "https://example.com/app.apk",
  "default_free_daily_minutes": 70
}
```

Set `minimum_supported_app_version` to `2.4.6` only after release cutover. The panel can also set `default_free_daily_minutes`. By default, changing this value affects new quota rows only. Existing users are changed only when `apply_to_existing: true` is explicitly included in the same PATCH request.

## Bot settings

`GET /bot/settings` returns the current app settings using the bot API key. New users created through `POST /bot/users/upsert` receive the current `default_free_daily_minutes` setting.

## Current API routes

| Method | Route | Auth |
|---|---|---|
| GET | `/health` | Public |
| GET | `/app/version-check?version=...` | Public |
| POST | `/admin/auth/login` | Admin key in JSON body |
| GET | `/admin/settings` | Admin |
| PATCH | `/admin/settings` | Admin |
| GET | `/bot/settings` | Bot |
| POST | `/bot/users/upsert` | Bot |
| POST | `/bot/purchases` | Bot |
| GET | `/admin/users` | Admin |
| POST | `/admin/users` | Admin |
| PATCH | `/admin/users/:id/quota` | Admin |
| PATCH | `/admin/users/:id/status` | Admin |
| GET | `/admin/ads` | Admin |
| PATCH | `/admin/ads` | Admin |
| GET | `/admin/purchases` | Admin |
| POST | `/admin/purchases/:id/approve` | Admin |
| POST | `/admin/purchases/:id/reject` | Admin |

The API branch now supports admin-created users, quota and expiry edits, blocking/unblocking, purchase approval/rejection, app version settings and ad configuration. Device enrollment/authentication and the app quota API are implemented under `/v1/`: `GET /v1/bootstrap`, `POST /v1/register`, `GET /v1/status`, `POST /v1/start`, `POST /v1/heartbeat`, and `POST /v1/stop`. Device registration currently creates an anonymous user when no pre-existing user is linked to the device. The app derives its device ID and initial device secret from Android ID; this is a compatibility mechanism, not a high-assurance device credential, and should be upgraded to a random per-install secret with a carefully tested rotation path before claiming strong device authentication. The admin API also exposes user creation, quota/expiry edits, status blocking, purchase approval/rejection, version settings, ads, and subscription plans. These routes are implemented in source, but source-level presence is not proof of a successful live production deployment or end-to-end behavior. Run the validation workflow and verify `/health`, panel login, device registration, quota start/heartbeat/stop, and admin changes against a non-production D1 database before production cutover.
