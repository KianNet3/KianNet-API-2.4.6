import { handleDeviceApi } from "./device-api.js";

const PANEL_ORIGIN = "https://kiannet3.github.io";

function corsHeaders(origin) {
  const headers = {
    "access-control-allow-methods": "GET, POST, PATCH, OPTIONS",
    "access-control-allow-headers": "content-type, x-api-key, authorization",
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
function versionParts(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+){1,3}$/.test(value)) return null;
  return value.split(".").map(Number);
}
function compareVersions(a, b) {
  const av = versionParts(a), bv = versionParts(b);
  if (!av || !bv) return null;
  for (let i = 0; i < Math.max(av.length, bv.length); i++) {
    const x = av[i] || 0, y = bv[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || !left || !right) return false;
  const a = new TextEncoder().encode(left), b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
function authorized(request, key) {
  return constantTimeEqual(request.headers.get("x-api-key"), key);
}
function base64UrlEncode(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}
function base64UrlDecode(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function createAdminSession(secret) {
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify({ role: "admin", exp: Math.floor(Date.now() / 1000) + 8 * 60 * 60 })));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return payload + "." + base64UrlEncode(new Uint8Array(signature));
}
async function adminAuthorized(request, secret) {
  if (authorized(request, secret)) return true;
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return false;
  const token = header.slice(7), parts = token.split(".");
  if (parts.length !== 2) return false;
  try {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify("HMAC", key, base64UrlDecode(parts[1]), new TextEncoder().encode(parts[0]));
    if (!valid) return false;
    const payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(parts[0])));
    return payload.role === "admin" && Number.isInteger(payload.exp) && payload.exp > Math.floor(Date.now() / 1000);
  } catch { return false; }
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
        return json({ success: true, service: "KianNet Central API", version: "1.1.0", database: check?.ok === 1 ? "connected" : "error", adminAuthConfigured: typeof env.ADMIN_API_KEY === "string" && env.ADMIN_API_KEY.length >= 16 }, 200, origin);
      }

      if (url.pathname === "/app/version-check" && request.method === "GET") {
        const suppliedVersion = url.searchParams.get("version") || "";
        const settings = await env.DB.prepare(
          "SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('latest_app_version','minimum_supported_app_version','app_update_message','app_download_url','force_update')"
        ).all();
        const config = Object.fromEntries((settings.results || []).map(row => [row.setting_key, row.setting_value]));
        const latest = config.latest_app_version || "2.4.6";
        const configuredMinimum = config.minimum_supported_app_version || "2.4.6";
        const minimum = compareVersions(configuredMinimum, "2.4.6") < 0 ? "2.4.6" : configuredMinimum;
        const comparison = compareVersions(suppliedVersion, minimum);
        if (comparison === null) return fail("A valid app version is required", 400, origin);
        const forceUpdate = config.force_update === "true";
        const allowed = comparison >= 0 && !forceUpdate;
        return json({
          success: true, allowed, force_update: !allowed,
          current_version: latest, minimum_supported_version: minimum,
          message: config.app_update_message || "نسخه جدید KianNet منتشر شده است. لطفاً برنامه را به‌روزرسانی کنید.",
          download_url: config.app_download_url || null
        }, allowed ? 200 : 426, origin);
      }

      if (url.pathname.startsWith("/v1/")) {
        return await handleDeviceApi(request, env, origin);
      }

      if (url.pathname === "/bot/settings" && request.method === "GET") {
        if (!authorized(request, env.BOT_API_KEY)) return fail("Unauthorized", 401, origin);
        const rows = await env.DB.prepare("SELECT setting_key, setting_value FROM app_settings").all();
        return json({ success: true, settings: Object.fromEntries((rows.results || []).map(row => [row.setting_key, row.setting_value])) }, 200, origin);
      }

      if (url.pathname === "/admin/auth/login" && request.method === "POST") {
        const body = await readJson(request);
        if (!constantTimeEqual(body?.password, env.ADMIN_API_KEY)) return fail("Unauthorized", 401, origin);
        return json({ success: true, token: await createAdminSession(env.ADMIN_API_KEY), expires_in: 28800 }, 200, origin);
      }

      if (url.pathname.startsWith("/bot/")) {
        if (!authorized(request, env.BOT_API_KEY)) return fail("Unauthorized", 401, origin);
      } else if (url.pathname.startsWith("/admin/")) {
        if (!await adminAuthorized(request, env.ADMIN_API_KEY)) return fail("Unauthorized", 401, origin);
      } else return fail("Not found", 404, origin);
      if (url.pathname === "/admin/plans" && request.method === "GET") {
        const result = await env.DB.prepare(
          "SELECT id, name, minutes_per_day, duration_days, price_toman, enabled, sort_order, created_at, updated_at FROM subscription_plans ORDER BY sort_order ASC, created_at ASC"
        ).all();
        return json({ success: true, plans: result.results || [] }, 200, origin);
      }

      if (url.pathname === "/admin/plans" && request.method === "POST") {
        const body = await readJson(request);
        const name = typeof body?.name === "string" ? body.name.trim().slice(0, 120) : "";
        const minutes = body?.minutes_per_day, days = body?.duration_days, price = body?.price_toman;
        const enabled = body?.enabled === undefined ? true : body.enabled;
        const sortOrder = body?.sort_order === undefined ? 0 : body.sort_order;
        if (!name || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1000000 ||
            !Number.isSafeInteger(days) || days < 1 || days > 3650 ||
            !Number.isSafeInteger(price) || price < 0 || price > 1000000000 ||
            typeof enabled !== "boolean" || !Number.isSafeInteger(sortOrder) || sortOrder < 0 || sortOrder > 100000) {
          return fail("Invalid subscription plan fields", 400, origin);
        }
        const id = crypto.randomUUID();
        await env.DB.prepare(
          "INSERT INTO subscription_plans (id, name, minutes_per_day, duration_days, price_toman, enabled, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)"
        ).bind(id, name, minutes, days, price, enabled ? 1 : 0, sortOrder).run();
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('admin','plan_created','subscription_plan',?,?)")
          .bind(id, JSON.stringify({ name, minutes_per_day: minutes, duration_days: days, price_toman: price })).run();
        return json({ success: true, plan: { id, name, minutes_per_day: minutes, duration_days: days, price_toman: price, enabled, sort_order: sortOrder } }, 201, origin);
      }

      const planMatch = url.pathname.match(/^\/admin\/plans\/([a-f0-9-]+)$/i);
      if (planMatch && request.method === "PATCH") {
        const body = await readJson(request), id = planMatch[1];
        const validators = {
          name: value => typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 120,
          minutes_per_day: value => Number.isSafeInteger(value) && value >= 1 && value <= 1000000,
          duration_days: value => Number.isSafeInteger(value) && value >= 1 && value <= 3650,
          price_toman: value => Number.isSafeInteger(value) && value >= 0 && value <= 1000000000,
          enabled: value => typeof value === "boolean",
          sort_order: value => Number.isSafeInteger(value) && value >= 0 && value <= 100000
        };
        const updates = Object.entries(validators).filter(([key]) => body && Object.hasOwn(body, key));
        if (!updates.length || updates.some(([key, validate]) => !validate(body[key]))) return fail("Invalid subscription plan fields", 400, origin);
        const sets = updates.map(([key]) => key + " = ?");
        const values = updates.map(([key]) => key === "name" ? body[key].trim() : key === "enabled" ? (body[key] ? 1 : 0) : body[key]);
        sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
        const result = await env.DB.prepare("UPDATE subscription_plans SET " + sets.join(", ") + " WHERE id = ?").bind(...values, id).run();
        if (result.meta?.changes !== 1) return fail("Plan not found", 404, origin);
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('admin','plan_updated','subscription_plan',?,?)")
          .bind(id, JSON.stringify(body)).run();
        return json({ success: true, plan_id: id }, 200, origin);
      }

      if (url.pathname === "/admin/settings" && request.method === "GET") {
        const rows = await env.DB.prepare("SELECT setting_key, setting_value FROM app_settings").all();
        return json({ success: true, settings: Object.fromEntries((rows.results || []).map(row => [row.setting_key, row.setting_value])) }, 200, origin);
      }

      if (url.pathname === "/admin/settings" && request.method === "PATCH") {
        const body = await readJson(request);
        const allowedKeys = {
          service_enabled: value => typeof value === "boolean",
          maintenance_enabled: value => typeof value === "boolean",
          blocked: value => typeof value === "boolean",
          maintenance_message: value => typeof value === "string" && value.length <= 500,
          default_free_daily_minutes: value => Number.isSafeInteger(value) && value >= 0 && value <= 1440,
          free_quota_enabled: value => typeof value === "boolean",
          free_quota_first_session_minutes: value => Number.isSafeInteger(value) && value >= 1 && value <= 1440,
          free_config_refresh_minutes: value => Number.isSafeInteger(value) && value >= 5 && value <= 360,
          price_per_minute_30_days_toman: value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000,
          price_per_minute_60_days_toman: value => Number.isSafeInteger(value) && value >= 0 && value <= 100000000,
          latest_app_version: value => typeof value === "string" && versionParts(value) !== null,
          minimum_supported_app_version: value => typeof value === "string" && versionParts(value) !== null,
          force_update: value => typeof value === "boolean",
          app_update_message: value => typeof value === "string" && value.length <= 500,
          app_download_url: value => typeof value === "string" && value.length <= 1000 && (value === "" || /^https:\/\//i.test(value)),
          ad_title: value => typeof value === "string" && value.length <= 120,
          ad_text: value => typeof value === "string" && value.length <= 2000,
          ad_image_url: value => typeof value === "string" && value.length <= 1000 && (value === "" || /^https:\/\//i.test(value)),
          ad_duration_seconds: value => Number.isSafeInteger(value) && value >= 1 && value <= 60,
          ad_repeat_minutes: value => Number.isSafeInteger(value) && value >= 1 && value <= 1440,
          announcement_enabled: value => typeof value === "boolean",
          announcement_title: value => typeof value === "string" && value.length <= 120,
          announcement_text: value => typeof value === "string" && value.length <= 2000
        };
        const updates = Object.entries(allowedKeys).filter(([key]) => body && Object.hasOwn(body, key));
        if (!updates.length || updates.some(([key, validate]) => !validate(body[key]))) return fail("Invalid settings payload", 400, origin);
        for (const [key] of updates) {
          await env.DB.prepare("INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value, updated_at = excluded.updated_at")
            .bind(key, String(body[key])).run();
        }
        if (updates.some(([key]) => key.startsWith("announcement_"))) {
          await env.DB.prepare("INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES ('announcement_updated_at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at").run();
        }
        const freeUpdate = updates.find(([key]) => key === "default_free_daily_minutes");
        if (freeUpdate && body.apply_to_existing === true) {
          await env.DB.prepare("UPDATE user_quotas SET free_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")
            .bind(body.default_free_daily_minutes).run();
        }
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, details) VALUES (?, ?, ?, ?)")
          .bind("admin", "settings_updated", "app_settings", JSON.stringify(Object.fromEntries(updates.map(([key]) => [key, body[key]])))).run();
        return json({ success: true, updated: updates.map(([key]) => key), applied_to_existing_users: freeUpdate ? body.apply_to_existing === true : false }, 200, origin);
      }


      if (url.pathname === "/admin/ads" && request.method === "GET") {
        const rows = await env.DB.prepare("SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('ads_home_enabled','ads_interstitial_enabled','ads_items')").all();
        const settings = Object.fromEntries((rows.results || []).map(row => [row.setting_key, row.setting_value]));
        let items = [];
        try { items = JSON.parse(settings.ads_items || "[]"); } catch { items = []; }
        return json({ success: true, ads: { home_enabled: settings.ads_home_enabled === "true", interstitial_enabled: settings.ads_interstitial_enabled === "true", items } }, 200, origin);
      }

      if (url.pathname === "/admin/ads" && request.method === "PATCH") {
        const body = await readJson(request);
        if (!body || (body.home_enabled !== undefined && typeof body.home_enabled !== "boolean") ||
            (body.interstitial_enabled !== undefined && typeof body.interstitial_enabled !== "boolean") ||
            (body.items !== undefined && (!Array.isArray(body.items) || body.items.length > 50 ||
              body.items.some(item => !item || typeof item.title !== "string" || item.title.length > 120 ||
                typeof item.image_url !== "string" || item.image_url.length > 1000 ||
                (item.image_url && !new RegExp("^https://", "i").test(item.image_url)) ||
                typeof item.target_url !== "string" || item.target_url.length > 1000 ||
                (item.target_url && !new RegExp("^https://", "i").test(item.target_url)) ||
                typeof item.enabled !== "boolean")))) return fail("Invalid ads settings", 400, origin);
        const updates = [];
        if (body.home_enabled !== undefined) updates.push(["ads_home_enabled", String(body.home_enabled)]);
        if (body.interstitial_enabled !== undefined) updates.push(["ads_interstitial_enabled", String(body.interstitial_enabled)]);
        if (body.items !== undefined) updates.push(["ads_items", JSON.stringify(body.items)]);
        if (!updates.length) return fail("No ad settings provided", 400, origin);
        for (const [key, value] of updates) await env.DB.prepare("INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(setting_key) DO UPDATE SET setting_value=excluded.setting_value, updated_at=excluded.updated_at").bind(key, value).run();
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, details) VALUES ('admin','ads_updated','app_settings',?)").bind(JSON.stringify(updates)).run();
        return json({ success: true, updated: updates.map(row => row[0]) }, 200, origin);
      }

      const userStatusMatch = url.pathname.match(/^\/admin\/users\/(\d+)\/status$/);
      if (userStatusMatch && request.method === "PATCH") {
        const body = await readJson(request);
        if (!["active", "blocked"].includes(body?.status)) return fail("Status must be active or blocked", 400, origin);
        const userId = Number(userStatusMatch[1]);
        const result = await env.DB.prepare("UPDATE users SET status=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").bind(body.status, userId).run();
        if (result.meta?.changes !== 1) return fail("User not found", 404, origin);
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('admin','user_status_changed','user',?,?)").bind(String(userId), JSON.stringify({status:body.status})).run();
        return json({ success: true, user_id: userId, status: body.status }, 200, origin);
      }

      if (url.pathname === "/bot/users/upsert" && request.method === "POST") {
        const body = await readJson(request);
        const telegramId = String(body?.telegram_id ?? "").trim();
        if (!/^\d{1,32}$/.test(telegramId)) return fail("A valid telegram_id is required", 400, origin);
        const deviceId = body?.device_id == null ? null : String(body.device_id).trim();
        if (deviceId && !/^kn246_[a-f0-9]{32}$/.test(deviceId)) return fail("Invalid app_user_id/device_id", 400, origin);
        const displayName = body?.display_name == null ? null : String(body.display_name).trim().slice(0, 160);
        const byTelegram = await env.DB.prepare("SELECT id, telegram_id, device_id FROM users WHERE telegram_id = ?").bind(telegramId).first();
        const byDevice = deviceId ? await env.DB.prepare("SELECT id, telegram_id, device_id FROM users WHERE device_id = ?").bind(deviceId).first() : null;
        if (byDevice?.telegram_id && byDevice.telegram_id !== telegramId) return fail("App account is already linked to another Telegram account", 409, origin);
        if (byTelegram?.device_id && deviceId && byTelegram.device_id !== deviceId) return fail("Telegram account is already linked to a different app account", 409, origin);
        if (byTelegram && byDevice && byTelegram.id !== byDevice.id) return fail("Telegram account and app account belong to different users", 409, origin);
        const userId = byTelegram?.id ?? byDevice?.id;
        if (userId) {
          await env.DB.prepare("UPDATE users SET telegram_id = ?, device_id = COALESCE(?, device_id), display_name = COALESCE(?, display_name), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
            .bind(telegramId, deviceId, displayName, userId).run();
        } else {
          await env.DB.prepare("INSERT INTO users (telegram_id, device_id, display_name) VALUES (?, ?, ?)")
            .bind(telegramId, deviceId, displayName).run();
        }
        const user = await env.DB.prepare("SELECT id, telegram_id, device_id, display_name, status FROM users WHERE telegram_id = ?").bind(telegramId).first();
        const freeSetting = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'default_free_daily_minutes'").first();
        const defaultFree = Number(freeSetting?.setting_value ?? 70);
        await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id, free_daily_minutes) VALUES (?, ?)").bind(user.id, defaultFree).run();
        return json({ success: true, user }, 200, origin);
      }

      if (url.pathname === "/bot/purchases" && request.method === "POST") {
        const body = await readJson(request);
        const telegramId = String(body?.telegram_id ?? "").trim();
        const appUserId = body?.app_user_id == null ? null : String(body.app_user_id).trim();
        const minutes = Number(body?.minutes_per_day);
        const days = Number(body?.duration_days ?? 30);
        if (!/^\d{1,32}$/.test(telegramId) || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1000000 ||
            !Number.isSafeInteger(days) || days < 1 || days > 3650) {
          return fail("Valid telegram_id, minutes_per_day and duration_days are required", 400, origin);
        }
        if (appUserId && !/^kn246_[a-f0-9]{32}$/.test(appUserId)) return fail("Invalid app_user_id", 400, origin);
        const user = await env.DB.prepare("SELECT id, device_id FROM users WHERE telegram_id = ? AND status = 'active'").bind(telegramId).first();
        if (!user) return fail("Active user not found", 404, origin);
        if (appUserId && user.device_id !== appUserId) return fail("app_user_id is not linked to this Telegram account", 409, origin);
        const priceKey = days === 30 ? "price_per_minute_30_days_toman" :
          days === 60 ? "price_per_minute_60_days_toman" : "price_per_minute_toman";
        const setting = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key = ?").bind(priceKey).first();
        const fallbackRate = days === 30 ? 1000 : days === 60 ? 1650 : 1000;
        const rate = Number(setting?.setting_value ?? fallbackRate);
        if (!Number.isSafeInteger(rate) || rate < 0) return fail("Invalid price configuration", 500, origin);
        const price = minutes * rate;
        if (!Number.isSafeInteger(price)) return fail("Purchase price is too large", 400, origin);
        const id = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO purchases (id, user_id, minutes_per_day, duration_days, price_toman) VALUES (?, ?, ?, ?, ?)").bind(id, user.id, minutes, days, price).run();
        return json({ success: true, purchase: { id, minutes_per_day: minutes, duration_days: days, price_toman: price, status: "pending" } }, 201, origin);
      }

      const botApproveMatch = url.pathname.match(/^\/bot\/purchases\/([a-f0-9-]+)\/approve$/i);
      if (botApproveMatch && request.method === "POST") {
        const purchaseId = botApproveMatch[1];
        const result = await env.DB.prepare("UPDATE purchases SET status = 'paid', paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'pending'").bind(purchaseId).run();
        if (result.meta?.changes === 1) {
          await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('telegram_bot','purchase_approved','purchase',?,NULL)").bind(purchaseId).run();
          return json({ success: true, purchase_id: purchaseId, status: "paid", applied: true }, 200, origin);
        }
        const existing = await env.DB.prepare("SELECT status FROM purchases WHERE id = ?").bind(purchaseId).first();
        if (!existing) return fail("Purchase not found", 404, origin);
        if (existing.status === "paid") return json({ success: true, purchase_id: purchaseId, status: "paid", applied: false, already_approved: true }, 200, origin);
        return fail("Purchase is not pending", 409, origin);
      }

      if (url.pathname === "/admin/users" && request.method === "POST") {
        const body = await readJson(request);
        const telegramId = String(body?.telegram_id ?? "").trim();
        const displayName = String(body?.display_name ?? "").trim().slice(0, 160);
        const deviceId = body?.device_id == null ? null : String(body.device_id).trim().slice(0, 160);
        if (!/^\d{1,32}$/.test(telegramId)) return fail("A valid telegram_id is required", 400, origin);
        if (deviceId === "") return fail("device_id cannot be empty", 400, origin);
        const existing = await env.DB.prepare("SELECT id FROM users WHERE telegram_id = ? OR (? IS NOT NULL AND device_id = ?)").bind(telegramId, deviceId, deviceId).first();
        if (existing) return fail("User or device already exists", 409, origin);
        const freeSetting = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key = 'default_free_daily_minutes'").first();
        const defaultFree = Number(freeSetting?.setting_value ?? 70);
        if (!Number.isSafeInteger(defaultFree) || defaultFree < 0) return fail("Invalid default free quota", 500, origin);
        const inserted = await env.DB.prepare("INSERT INTO users (telegram_id, device_id, display_name) VALUES (?, ?, ?)").bind(telegramId, deviceId, displayName || null).run();
        const user = await env.DB.prepare("SELECT id, telegram_id, device_id, display_name, status FROM users WHERE telegram_id = ?").bind(telegramId).first();
        await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id, free_daily_minutes) VALUES (?, ?)").bind(user.id, defaultFree).run();
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('admin','user_created','user',?,?)").bind(String(user.id), JSON.stringify({telegram_id:telegramId,device_id})).run();
        return json({ success: true, user }, 201, origin);
      }

      if (url.pathname === "/admin/users" && request.method === "GET") {
        const result = await env.DB.prepare(`SELECT u.id, u.telegram_id, u.device_id, u.display_name, u.status,
          q.free_daily_minutes, q.purchased_daily_minutes, q.free_used_ms, q.purchased_used_ms,
          q.used_today_minutes, q.quota_date, q.subscription_expires_at,
          CASE WHEN EXISTS (
            SELECT 1 FROM devices d JOIN device_sessions s ON s.device_id=d.device_id
            WHERE d.user_id=u.id AND d.status='active' AND s.active=1 AND s.last_heartbeat_ms>?
          ) THEN 1 ELSE 0 END AS active
          FROM users u LEFT JOIN user_quotas q ON q.user_id = u.id ORDER BY u.id DESC LIMIT 500`).bind(Date.now()-30000).all();
        return json({ success: true, users: result.results || [] }, 200, origin);
      }

      const quotaMatch = url.pathname.match(/^\/admin\/users\/(\d+)\/quota$/);
      if (quotaMatch && request.method === "PATCH") {
        const body = await readJson(request), userId = Number(quotaMatch[1]);
        const free = body?.free_daily_minutes, purchased = body?.purchased_daily_minutes;
        const expiry = body?.subscription_expires_at;
        const validExpiry = expiry === undefined || expiry === null ||
          (typeof expiry === "string" && !Number.isNaN(Date.parse(expiry)) && expiry.length <= 40);
        if (!Number.isSafeInteger(userId) ||
          (free !== undefined && (!Number.isSafeInteger(free) || free < 0 || free > 1000000)) ||
          (purchased !== undefined && (!Number.isSafeInteger(purchased) || purchased < 0 || purchased > 1000000)) ||
          !validExpiry || (free === undefined && purchased === undefined && expiry === undefined)) {
          return fail("Provide valid quota values and an ISO subscription expiry", 400, origin);
        }
        const user = await env.DB.prepare("SELECT id FROM users WHERE id = ?").bind(userId).first();
        if (!user) return fail("User not found", 404, origin);
        await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id) VALUES (?)").bind(userId).run();
        if (free !== undefined) await env.DB.prepare("UPDATE user_quotas SET free_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(free, userId).run();
        if (purchased !== undefined) await env.DB.prepare("UPDATE user_quotas SET purchased_daily_minutes = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(purchased, userId).run();
        if (expiry !== undefined) await env.DB.prepare("UPDATE user_quotas SET subscription_expires_at = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE user_id = ?").bind(expiry, userId).run();
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('admin','user_quota_updated','user',?,?)").bind(String(userId), JSON.stringify({free_daily_minutes:free,purchased_daily_minutes:purchased,subscription_expires_at:expiry})).run();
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
      const rejectMatch = url.pathname.match(/^\/admin\/purchases\/([a-f0-9-]+)\/reject$/i);
      if (rejectMatch && request.method === "POST") {
        const purchaseId = rejectMatch[1];
        const result = await env.DB.prepare("UPDATE purchases SET status = 'rejected' WHERE id = ? AND status = 'pending'").bind(purchaseId).run();
        if (result.meta?.changes !== 1) {
          const existing = await env.DB.prepare("SELECT status FROM purchases WHERE id = ?").bind(purchaseId).first();
          if (!existing) return fail("Purchase not found", 404, origin);
          return fail("Purchase is not pending", 409, origin);
        }
        await env.DB.prepare("INSERT INTO admin_audit_logs (actor, action, target_type, target_id, details) VALUES ('admin','purchase_rejected','purchase',?,NULL)").bind(purchaseId).run();
        return json({ success: true, purchase_id: purchaseId, status: "rejected" }, 200, origin);
      }
      return fail("Not found", 404, origin);
    } catch {
      return fail("Internal server error", 500, origin);
    }
  }
};
