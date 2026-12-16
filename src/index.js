const PANEL_ORIGIN = "https://kiannet3.github.io";

function corsHeaders(origin) {
  const headers = {
    "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
    "access-control-allow-headers": "content-type, x-api-key",
    "access-control-max-age": "86400",
    "vary": "Origin"
  };
  if (origin === PANEL_ORIGIN) headers["access-control-allow-origin"] = PANEL_ORIGIN;
  return headers;
}

function json(data, status = 200, origin = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders(origin) }
  });
}
function fail(message, status = 400, origin = null) {
  return json({ success: false, error: message }, status, origin);
}
async function readJson(request) {
  try { return await request.json(); } catch { return null; }
}
function authorized(request, key) {
  const supplied = request.headers.get("x-api-key");
  if (typeof key !== "string" || !key || typeof supplied !== "string") return false;
  const a = new TextEncoder().encode(supplied), b = new TextEncoder().encode(key);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (origin && origin !== PANEL_ORIGIN) return fail("Origin not allowed", 403);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });

    try {
      if (url.pathname === "/health" && request.method === "GET") {
        const check = await env.DB.prepare("SELECT 1 AS ok").first();
        return json({ success: true, service: "KianNet Central API", version: "1.1.0", database: check?.ok === 1 ? "connected" : "error" }, 200, origin);
      }

      if (url.pathname.startsWith("/bot/")) {
        if (!authorized(request, env.BOT_API_KEY)) return fail("Unauthorized", 401, origin);
      } else if (url.pathname.startsWith("/admin/")) {
        if (!authorized(request, env.ADMIN_API_KEY)) return fail("Unauthorized", 401, origin);
      } else return fail("Not found", 404, origin);

      if (url.pathname === "/bot/users/upsert" && request.method === "POST") {
        const body = await readJson(request);
        const telegramId = String(body?.telegram_id ?? "").trim();
        if (!/^\d{1,32}$/.test(telegramId)) return fail("A valid telegram_id is required", 400, origin);
        const deviceId = body?.device_id == null ? null : String(body.device_id).trim().slice(0, 160);
        const displayName = body?.display_name == null ? null : String(body.display_name).trim().slice(0, 160);
        await env.DB.prepare(`INSERT INTO users (telegram_id, device_id, display_name) VALUES (?, ?, ?)
          ON CONFLICT(telegram_id) DO UPDATE SET
          device_id = COALESCE(excluded.device_id, users.device_id),
          display_name = COALESCE(excluded.display_name, users.display_name),
          updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`).bind(telegramId, deviceId || null, displayName || null).run();
        const user = await env.DB.prepare("SELECT id, telegram_id, device_id, display_name, status FROM users WHERE telegram_id = ?").bind(telegramId).first();
        await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id) VALUES (?)").bind(user.id).run();
        return json({ success: true, user }, 200, origin);
      }

      if (url.pathname === "/bot/purchases" && request.method === "POST") {
        const body = await readJson(request);
        const telegramId = String(body?.telegram_id ?? "").trim();
        const minutes = Number(body?.minutes_per_day);
        const days = Number(body?.duration_days ?? 30);
        if (!/^\d{1,32}$/.test(telegramId) || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1000000 ||
            !Number.isSafeInteger(days) || days < 1 || days > 3650) {
          return fail("Valid telegram_id, minutes_per_day and duration_days are required", 400, origin);
        }
        const user = await env.DB.prepare("SELECT id FROM users WHERE telegram_id = ? AND status = 'active'").bind(telegramId).first();
        if (!user) return fail("Active user not found", 404, origin);
        const setting = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'price_per_minute_toman'").first();
        const rate = Number(setting?.setting_value ?? 800);
        if (!Number.isSafeInteger(rate) || rate < 0) return fail("Invalid price configuration", 500, origin);
        const price = minutes * rate;
        if (!Number.isSafeInteger(price)) return fail("Purchase price is too large", 400, origin);
        const id = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO purchases (id, user_id, minutes_per_day, duration_days, price_toman) VALUES (?, ?, ?, ?, ?)").bind(id, user.id, minutes, days, price).run();
        return json({ success: true, purchase: { id, minutes_per_day: minutes, duration_days: days, price_toman: price, status: "pending" } }, 201, origin);
      }

      if (url.pathname === "/admin/users" && request.method === "GET") {
        const result = await env.DB.prepare(`SELECT u.id, u.telegram_id, u.device_id, u.display_name, u.status,
          q.free_daily_minutes, q.purchased_daily_minutes, q.used_today_minutes, q.quota_date, q.subscription_expires_at
          FROM users u LEFT JOIN user_quotas q ON q.user_id = u.id ORDER BY u.id DESC LIMIT 500`).all();
        return json({ success: true, users: result.results || [] }, 200, origin);
      }

      const quotaMatch = url.pathname.match(/^\/admin\/users\/(\d+)\/quota$/);
      if (quotaMatch && request.method === "PATCH") {
        const body = await readJson(request), userId = Number(quotaMatch[1]);
        const free = body?.free_daily_minutes, purchased = body?.purchased_daily_minutes;
        if (!Number.isSafeInteger(userId) ||
          (free !== undefined && (!Number.isSafeInteger(free) || free < 0 || free > 1000000)) ||
          (purchased !== undefined && (!Number.isSafeInteger(purchased) || purchased < 0 || purchased > 1000000)) ||
          (free === undefined && purchased === undefined)) return fail("Provide valid quota values", 400, origin);
        const user = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first();
        if (!user) return fail("User not found", 404, origin);
        await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id) VALUES (?)").bind(userId).run();
        if (free !== undefined) await env.DB.prepare("UPDATE user_quotas SET free_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(free, userId).run();
        if (purchased !== undefined) await env.DB.prepare("UPDATE user_quotas SET purchased_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(purchased, userId).run();
        return json({ success: true }, 200, origin);
      }

      if (url.pathname === "/admin/purchases" && request.method === "GET") {
        const result = await env.DB.prepare(`SELECT p.id, u.telegram_id, u.device_id, u.display_name,
          p.minutes_per_day, p.duration_days, p.price_toman, p.status, p.payment_reference, p.created_at, p.paid_at
          FROM purchases p JOIN users u ON u.id = p.user_id ORDER BY p.created_at DESC LIMIT 500`).all();
        return json({ success: true, purchases: result.results || [] }, 200, origin);
      }

      const approveMatch = url.pathname.match(/^\/admin\/purchases\/([a-f0-9-]+)\/approve$/i);
      if (approveMatch && request.method === "POST") {
        const purchaseId = approveMatch[1];
        const result = await env.DB.prepare("UPDATE purchases SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'pending'").bind(purchaseId).run();
        if (result.meta?.changes !== 1) {
          const existing = await env.DB.prepare("SELECT status FROM purchases WHERE id = ?").bind(purchaseId).first();
          if (!existing) return fail("Purchase not found", 404, origin);
          return fail("Purchase is not pending", 409, origin);
        }
        return json({ success: true, purchase_id: purchaseId, applied: true }, 200, origin);
      }
      return fail("Not found", 404, origin);
    } catch {
      return fail("Internal server error", 500, origin);
    }
  }
};
