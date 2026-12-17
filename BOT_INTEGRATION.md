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
{ "telegram_id": "123456789", "device_id": "kn246_<32 lowercase hex characters>", "display_name": "optional name" }
```

A new user's free quota is initialized from `default_free_daily_minutes`. Existing quota rows are not reset by this call. The response includes the user's status; the bot must refuse service to users whose status is `blocked`.

### Create a pending purchase
`POST /bot/purchases`

Header: `x-api-key: <BOT_API_KEY>`

JSON:
```json
{ "telegram_id": "123456789", "app_user_id": "kn246_<32 lowercase hex characters>", "minutes_per_day": 60, "duration_days": 30 }
```

Only active users can create purchases. The API returns a pending purchase. The bot should notify the admin and must not grant purchased minutes before admin approval. The bot must save the returned purchase ID with its receipt/order record. After the admin approves the receipt, call `POST /bot/purchases/:id/approve` with the same bot API key. The route changes only a pending purchase to paid; the existing D1 trigger adds the purchased daily minutes and extends the expiry from the later of now or the current expiry. Repeated approval calls return an already-approved result and do not add minutes again.

### Link the app account to Telegram
Send the app's `device_id` as `device_id` to `POST /bot/users/upsert`. The API safely links an unclaimed app account to the Telegram ID, refuses accounts already linked to another Telegram ID, and ensures the purchase belongs to the same app account. The bot should collect the app ID before creating the purchase.

## What remains before live bot cutover
The current bot source is not present in the connected GitHub repositories. The API-side linking, pending-purchase creation, idempotent approval, and daily purchased-quota reset are prepared on this review branch. The existing bot still needs its source exported from the bot host so its receipt handler can save the API purchase ID and call the approval route. Do not create a replacement bot or deploy before end-to-end testing.
