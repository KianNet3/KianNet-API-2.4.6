const PANEL_ORIGIN = "https://kiannet3.github.io";

function response(data, status = 200, origin = PANEL_ORIGIN) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
      "access-control-allow-headers": "content-type, x-api-key",
      "vary": "Origin"
    }
  });
}

function fail(message, status = 400) {
  return { error: message, status };
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function authorized(request, key) {
  const supplied = request.headers.get("x-api-key");
  return Boolean(key && supplied && supplied === key);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const allowedOrigin = origin === PANEL_ORIGIN ? PANEL_ORIGIN : PANEL_ORIGIN;

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": allowedOrigin,
          "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
          "access-control-allow-headers": "content-type, x-api-key",
          "access-control-max-age": "86400",
          "vary": "Origin"
        }
      });
    }

    try {
      if (url.pathname === "/health" && request.method === "GET") {
        const check = await env.DB.prepare("SELECT 1 AS ok").first();
        return response({
          success: true,
          service: "KianNet Central API",
          version: "1.0.0",
          database: check && check.ok === 1 ? "connected" : "error"
        });
      }

      if (url.pathname.startsWith("/bot/")) {
        if (!authorized(request, env.BOT_API_KEY)) {
          return response(fail("Unauthorized", 401), 401);
        }
      } else if (url.pathname.startsWith("/admin/")) {
        if (!authorized(request, env.ADMIN_API_KEY)) {
          return response(fail("Unauthorized", 401), 401);
        }
      } else {
        return response(fail("Not found", 404), 404);
      }

      if (url.pathname === "/bot/users/upsert" && request.method === "POST") {
        const body = await readJson(request);
        if (!body || !String(body.telegram_id || "").trim()) {
          return response(fail("telegram_id is required"), 400);
        }

        const telegramId = String(body.telegram_id).trim();
        const deviceId = body.device_id ? String(body.device_id).trim() : null;
        const displayName = body.display_name ? String(body.display_name).trim() : null;

        await env.DB.prepare(
          `INSERT INTO users (telegram_id, device_id, display_name)
           VALUES (?, ?, ?)
           ON CONFLICT(telegram_id) DO UPDATE SET
             device_id = COALESCE(excluded.device_id, users.device_id),
             display_name = COALESCE(excluded.display_name, users.display_name),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
        ).bind(telegramId, deviceId, displayName).run();

        const user = await env.DB.prepare(
          "SELECT id, telegram_id, device_id, display_name, status FROM users WHERE telegram_id = ?"
        ).bind(telegramId).first();

        await env.DB.prepare(
          "INSERT OR IGNORE INTO user_quotas (user_id) VALUES (?)"
        ).bind(user.id).run();

        return response({ success: true, user });
      }

      if (url.pathname === "/bot/purchases" && request.method === "POST") {
        const body = await readJson(request);
        const telegramId = String(body?.telegram_id || "").trim();
        const minutes = Number(body?.minutes_per_day);
        const days = Number(body?.duration_days || 30);

        if (!telegramId || !Number.isInteger(minutes) || minutes < 1 ||
            !Number.isInteger(days) || days < 1) {
          return response(fail("Valid telegram_id, minutes_per_day and duration_days are required"), 400);
        }

        const user = await env.DB.prepare(
          "SELECT id FROM users WHERE telegram_id = ? AND status = 'active'"
        ).bind(telegramId).first();

        if (!user) return response(fail("Active user not found", 404), 404);

        const setting = await env.DB.prepare(
          "SELECT setting_value FROM app_settings WHERE setting_key = 'price_per_minute_toman'"
        ).first();
        const rate = Number(setting?.setting_value || 800);
        const price = minutes * rate;
        const id = crypto.randomUUID();

        await env.DB.prepare(
          "INSERT INTO purchases (id, user_id, minutes_per_day, duration_days, price_toman) VALUES (?, ?, ?, ?, ?)"
        ).bind(id, user.id, minutes, days, price).run();

        return response({ success: true, purchase: { id, minutes_per_day: minutes, duration_days: days, price_toman: price, status: "pending" } }, 201);
      }

      if (url.pathname === "/admin/users" && request.method === "GET") {
        const result = await env.DB.prepare(
          `SELECT u.id, u.telegram_id, u.device_id, u.display_name, u.status,
                  q.free_daily_minutes, q.purchased_daily_minutes, q.used_today_minutes,
                  q.quota_date, q.subscription_expires_at
           FROM users u LEFT JOIN user_quotas q ON q.user_id = u.id
           ORDER BY u.id DESC LIMIT 500`
        ).all();
        return response({ success: true, users: result.results || [] });
      }

      const quotaMatch = url.pathname.match(/^\/admin\/users\/(\d+)\/quota$/);
      if (quotaMatch && request.method === "PATCH") {
        const body = await readJson(request);
        const userId = Number(quotaMatch[1]);
        const free = body?.free_daily_minutes;
        const purchased = body?.purchased_daily_minutes;

        if ((free !== undefined && (!Number.isInteger(free) || free < 0)) ||
            (purchased !== undefined && (!Number.isInteger(purchased) || purchased < 0)) ||
            (free === undefined && purchased === undefined)) {
          return response(fail("Provide valid quota values"), 400);
        }

        await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id) VALUES (?)").bind(userId).run();
        if (free !== undefined) {
          await env.DB.prepare("UPDATE user_quotas SET free_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(free, userId).run();
        }
        if (purchased !== undefined) {
          await env.DB.prepare("UPDATE user_quotas SET purchased_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(purchased, userId).run();
        }
        return response({ success: true });
      }

      const approveMatch = url.pathname.match(/^\/admin\/purchases\/([a-f0-9-]+)\/approve$/i);
      if (approveMatch && request.method === "POST") {
        const purchaseId = approveMatch[1];
        const purchase = await env.DB.prepare(
          "SELECT id, user_id, minutes_per_day, duration_days, status FROM purchases WHERE id = ?"
        ).bind(purchaseId).first();

        if (!purchase) return response(fail("Purchase not found", 404), 404);
        if (purchase.status !== "pending") return response(fail("Purchase is not pending", 409), 409);

        const expires = new Date(Date.now() + purchase.duration_days * 86400000).toISOString();
        const batch = await env.DB.batch([
          env.DB.prepare("UPDATE purchases SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'pending'").bind(purchaseId),
          env.DB.prepare(`INSERT OR IGNORE INTO user_quotas (user_id) VALUES (?)`).bind(purchase.user_id),
          env.DB.prepare(`UPDATE user_quotas
            SET purchased_daily_minutes = purchased_daily_minutes + ?,
                subscription_expires_at = ?,
                updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
            WHERE user_id = ?`).bind(purchase.minutes_per_day, expires, purchase.user_id)
        ]);
        return response({ success: true, purchase_id: purchaseId, applied: true });
      }

      return response(fail("Not found", 404), 404);
    } catch (error) {
      return response({ error: "Internal server error", detail: String(error?.message || error) }, 500);
    }
  }
};
