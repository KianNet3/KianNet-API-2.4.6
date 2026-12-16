# Existing KianNet Telegram bot integration

This API is prepared to be called by the existing KianNet Telegram bot. No new bot is required.

## Required secret
Configure the existing bot runtime with an API key stored as a secret. Send it only in the `x-api-key` header as `BOT_API_KEY`; never put it in a public repository or send it from a browser.

## Endpoints

### Read current settings
`GET /bot/settings`

Header: `x-api-key: <BOT_API_KEY>`

Returns `default_free_daily_minutes`, app version settings, and advertisement settings. Values in `settings` are stored as strings.

### Register/update a Telegram user
`POST /bot/users/upsert`

Header: `x-api-key: <BOT_API_KEY>`

JSON:
```json
{ "telegram_id": "123456789", "device_id": "optional-device-id", "display_name": "optional name" }
```

A new user's free quota is initialized from `default_free_daily_minutes`. Existing quota rows are not reset by this call. The response includes the user's status; the bot must refuse service to users whose status is `blocked`.

### Create a pending purchase
`POST /bot/purchases`

Header: `x-api-key: <BOT_API_KEY>`

JSON:
```json
{ "telegram_id": "123456789", "minutes_per_day": 60, "duration_days": 30 }
```

Only active users can create purchases. The API returns a pending purchase. The bot should notify the admin and must not grant purchased minutes before admin approval. The admin approval route updates the purchase; the D1 trigger applies the quota exactly once.

## What remains before live bot cutover
The current bot source is not present in the connected GitHub repositories. Therefore its handlers, admin notifications, payment/receipt flow, and service-block checks cannot safely be edited or verified yet. Provide the existing bot's source repository or export its current code from the bot host, then integrate these calls into that bot in a separate review branch. Do not create a replacement bot.
