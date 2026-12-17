const PANEL_ORIGIN = "https://kiannet3.github.io";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function reply(data, status = 200, origin = null) {
  const headers = { ...JSON_HEADERS, "cache-control": "no-store", vary: "Origin" };
  if (origin === PANEL_ORIGIN) headers["access-control-allow-origin"] = PANEL_ORIGIN;
  return new Response(JSON.stringify(data), { status, headers });
}
function error(message, status = 400, origin = null) {
  return reply({ success: false, error: message, message }, status, origin);
}
async function bodyJson(request) {
  try { return await request.json(); } catch { return null; }
}
async function sha256(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(bytes)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function tehranDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const part = type => parts.find(x => x.type === type)?.value || "";
  return part("year") + "-" + part("month") + "-" + part("day");
}
function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string" || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}
function validDeviceId(value) {
  return typeof value === "string" && /^kn246_[a-f0-9]{32}$/.test(value);
}
function validSecret(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
async function deviceContext(request, env) {
  const id = request.headers.get("X-Device-ID") || "";
  const secret = request.headers.get("X-Device-Secret") || "";
  if (!validDeviceId(id) || !validSecret(secret)) return { error: "device_auth_failed", status: 401 };
  const device = await env.DB.prepare(
    "SELECT d.device_id, d.user_id, d.secret_hash, d.status AS device_status, u.status AS user_status " +
    "FROM devices d JOIN users u ON u.id=d.user_id WHERE d.device_id=?"
  ).bind(id).first();
  if (!device || device.device_status !== "active" || device.user_status !== "active" ||
      !constantTimeEqual(await sha256(secret), device.secret_hash)) {
    return { error: "device_auth_failed", status: 401 };
  }
  await env.DB.prepare("UPDATE devices SET last_seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE device_id=?").bind(id).run();
  const quota = await env.DB.prepare(
    "SELECT free_daily_minutes, purchased_daily_minutes, free_used_ms, purchased_used_ms, quota_date, subscription_expires_at " +
    "FROM user_quotas WHERE user_id=?"
  ).bind(device.user_id).first();
  if (!quota) return { error: "quota_not_found", status: 404 };
  const freeSetting = await env.DB.prepare(
    "SELECT setting_value FROM app_settings WHERE setting_key='free_quota_enabled'"
  ).first();
  if (freeSetting?.setting_value === "false") quota.free_daily_minutes = 0;
  return { id, userId: device.user_id, quota };
}
async function resetDailyQuota(env, userId, quota, today) {
  if (quota.quota_date === today) return quota;
  await env.DB.prepare(
    "UPDATE user_quotas SET quota_date=?, used_today_minutes=0, free_used_ms=0, purchased_used_ms=0, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=?"
  ).bind(today, userId).run();
  return { ...quota, quota_date: today, free_used_ms: 0, purchased_used_ms: 0 };
}
function quotaNumbers(quota, nowMs) {
  const freeTotal = Math.max(0, Number(quota.free_daily_minutes || 0)) * 60000;
  const freeUsed = Math.min(freeTotal, Math.max(0, Number(quota.free_used_ms || 0)));
  const expiry = quota.subscription_expires_at ? Date.parse(quota.subscription_expires_at) : 0;
  const paidEnabled = expiry > nowMs;
  const paidTotal = paidEnabled ? Math.max(0, Number(quota.purchased_daily_minutes || 0)) * 60000 : 0;
  const paidUsed = Math.min(paidTotal, Math.max(0, Number(quota.purchased_used_ms || 0)));
  return {
    freeRemainingMs: Math.max(0, freeTotal - freeUsed),
    paidRemainingMs: Math.max(0, paidTotal - paidUsed),
    remainingMs: Math.max(0, freeTotal - freeUsed) + Math.max(0, paidTotal - paidUsed),
    totalMs: freeTotal + paidTotal,
    enabled: freeTotal + paidTotal > 0,
    subscriptionActive: paidEnabled
  };
}
async function activeSession(env, deviceId) {
  return env.DB.prepare(
    "SELECT session_id, started_at_ms, last_heartbeat_ms, session_limit_ms, quota_date FROM device_sessions WHERE device_id=? AND active=1 ORDER BY started_at_ms DESC LIMIT 1"
  ).bind(deviceId).first();
}
async function settle(env, ctx, nowMs) {
  const today = tehranDate(new Date(nowMs));
  let quota = await resetDailyQuota(env, ctx.userId, ctx.quota, today);
  const session = await activeSession(env, ctx.id);
  if (!session) return { quota, active: false, limitReached: false };
  if (session.quota_date !== today) {
    await env.DB.prepare("UPDATE device_sessions SET quota_date=?, last_heartbeat_ms=? WHERE session_id=? AND active=1")
      .bind(today, nowMs, session.session_id).run();
    return { quota, active: true, limitReached: false };
  }
  const elapsedSinceHeartbeat = Math.max(0, nowMs - Number(session.last_heartbeat_ms || nowMs));
  const sessionLimit = Math.max(0, Number(session.session_limit_ms || 0));
  const elapsedBeforeHeartbeat = Math.max(0, Number(session.last_heartbeat_ms || nowMs) - Number(session.started_at_ms || nowMs));
  const sessionTimeRemaining = sessionLimit > 0 ? Math.max(0, sessionLimit - elapsedBeforeHeartbeat) : elapsedSinceHeartbeat;
  const elapsed = Math.min(elapsedSinceHeartbeat, sessionTimeRemaining);
  const nums = quotaNumbers(quota, nowMs);
  const freeCharge = Math.min(elapsed, nums.freeRemainingMs);
  const paidCharge = Math.min(Math.max(0, elapsed - freeCharge), nums.paidRemainingMs);
  const newFreeUsed = Number(quota.free_used_ms || 0) + freeCharge;
  const newPaidUsed = Number(quota.purchased_used_ms || 0) + paidCharge;
  const usedMinutes = Math.ceil((newFreeUsed + newPaidUsed) / 60000);
  await env.DB.prepare(
    "UPDATE user_quotas SET free_used_ms=?, purchased_used_ms=?, used_today_minutes=?, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id=?"
  ).bind(newFreeUsed, newPaidUsed, usedMinutes, ctx.userId).run();
  const remaining = Math.max(0, nums.remainingMs - freeCharge - paidCharge);
  const sessionLimitReached = sessionLimit > 0 && nowMs - Number(session.started_at_ms || nowMs) >= sessionLimit;
  const reached = remaining <= 0 || sessionLimitReached;
  await env.DB.prepare(
    "UPDATE device_sessions SET last_heartbeat_ms=?, active=? WHERE session_id=?"
  ).bind(nowMs, reached ? 0 : 1, session.session_id).run();
  quota = { ...quota, free_used_ms: newFreeUsed, purchased_used_ms: newPaidUsed };
  return { quota, active: !reached, limitReached: reached };
}
async function snapshot(env, ctx, origin, nowMs = Date.now()) {
  const settled = await settle(env, ctx, nowMs);
  const numbers = quotaNumbers(settled.quota, nowMs);
  return reply({
    success: true, active: settled.active, limitReached: settled.limitReached,
    remainingMs: numbers.remainingMs, totalMs: numbers.totalMs,
    freeRemainingMs: numbers.freeRemainingMs, paidRemainingMs: numbers.paidRemainingMs,
    enabled: numbers.enabled, subscriptionActive: numbers.subscriptionActive,
    serverTime: nowMs
  }, 200, origin);
}

export async function handleDeviceApi(request, env, origin = null) {
  const url = new URL(request.url);
  const appVersionCode = Number(request.headers.get("X-KianNet-Version-Code") || 0);
  if (!Number.isInteger(appVersionCode) || appVersionCode < 768) {
    return error("app_update_required", 426, origin);
  }
  if (url.pathname === "/v1/bootstrap" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT setting_key, setting_value FROM app_settings").all();
    const settings = Object.fromEntries((rows.results || []).map(row => [row.setting_key, row.setting_value]));
    let adItems = [];
    try { adItems = JSON.parse(settings.ads_items || "[]"); } catch { adItems = []; }
    const firstAd = adItems.find(item => item && item.enabled) || {};
    const number = (key, fallback, min, max) => Math.max(min, Math.min(max, Number.isFinite(Number(settings[key])) ? Math.trunc(Number(settings[key])) : fallback));
    const freeQuotaTotalMinutes = number("default_free_daily_minutes", 70, 0, 1440);
    const freeQuotaFirstSessionMinutes = Math.min(number("free_quota_first_session_minutes", 40, 1, 1440), Math.max(1, freeQuotaTotalMinutes - 1));
    return reply({
      success: true,
      enabled: settings.service_enabled !== "false",
      maintenance: settings.maintenance_enabled === "true",
      blocked: settings.blocked === "true",
      freeQuotaEnabled: settings.free_quota_enabled !== "false",
      freeQuotaTotalMinutes,
      freeQuotaFirstSessionMinutes,
      freeConfigRefreshMinutes: number("free_config_refresh_minutes", 30, 5, 360),
      targetVersionName: settings.latest_app_version || "2.4.6",
      minimumVersion: !settings.minimum_supported_app_version || settings.minimum_supported_app_version === "2.4.5" ? "2.4.6" : settings.minimum_supported_app_version,
      forceUpdate: settings.force_update === "true",
      updateUrl: settings.app_download_url || "https://t.me/kian_Net1",
      message: settings.maintenance_message || settings.app_update_message || "",
      announcementEnabled: settings.announcement_enabled === "true",
      announcementTitle: settings.announcement_title || "",
      announcementText: settings.announcement_text || "",
      announcementUpdatedAt: settings.announcement_updated_at || "",
      adEnabled: settings.ads_home_enabled === "true" || settings.ads_interstitial_enabled === "true",
      adHomeEnabled: settings.ads_home_enabled === "true",
      adInterstitialEnabled: settings.ads_interstitial_enabled === "true",
      adTitle: settings.ad_title || firstAd.title || "KianNet",
      adText: settings.ad_text || firstAd.title || "",
      adImageUrl: settings.ad_image_url || firstAd.image_url || "",
      adTargetUrl: firstAd.target_url || "",
      adDurationSeconds: number("ad_duration_seconds", 8, 1, 60),
      adRepeatMinutes: number("ad_repeat_minutes", 60, 1, 1440),
      adPlacement: "home",
      serverTime: Date.now()
    }, 200, origin);
  }
  if (url.pathname === "/v1/register" && request.method === "POST") {
    const body = await bodyJson(request);
    const id = body?.deviceId, secret = body?.deviceSecret;
    if (!validDeviceId(id) || !validSecret(secret)) return error("invalid_device_credentials", 400, origin);
    const secretHash = await sha256(secret);
    const existing = await env.DB.prepare("SELECT device_id, secret_hash, status FROM devices WHERE device_id=?").bind(id).first();
    if (existing) {
      if (existing.status !== "active" || !constantTimeEqual(existing.secret_hash, secretHash)) return error("device_auth_failed", 409, origin);
      return reply({ success: true, registered: true, existing: true }, 200, origin);
    }
    let user = await env.DB.prepare("SELECT id FROM users WHERE device_id=?").bind(id).first();
    if (!user) {
      await env.DB.prepare("INSERT INTO users (device_id, display_name) VALUES (?, 'KianNet user')").bind(id).run();
      user = await env.DB.prepare("SELECT id FROM users WHERE device_id=?").bind(id).first();
    }
    const setting = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='default_free_daily_minutes'").first();
    const freeMinutes = Number(setting?.setting_value ?? 70);
    await env.DB.prepare("INSERT OR IGNORE INTO user_quotas (user_id, free_daily_minutes, quota_date) VALUES (?, ?, ?)")
      .bind(user.id, freeMinutes, tehranDate()).run();
    await env.DB.prepare("INSERT INTO devices (device_id, user_id, secret_hash) VALUES (?, ?, ?)")
      .bind(id, user.id, secretHash).run();
    return reply({ success: true, registered: true, existing: false }, 201, origin);
  }
  const ctx = await deviceContext(request, env);
  if (ctx.error) return error(ctx.error, ctx.status, origin);
  if (url.pathname === "/v1/status" && request.method === "GET") {
    const rows = await env.DB.prepare("SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('service_enabled', 'maintenance_enabled', 'blocked', 'maintenance_message', 'force_update')").all();
    const policy = Object.fromEntries((rows.results || []).map(row => [row.setting_key, row.setting_value]));
    const message = policy.maintenance_message || "سرویس KianNet موقتاً در دسترس نیست";
    if (policy.force_update === "true") return error("app_update_required", 426, origin);
    if (policy.blocked === "true") return error(message, 403, origin);
    if (policy.maintenance_enabled === "true" || policy.service_enabled === "false") return error(message, 503, origin);
    return snapshot(env, ctx, origin);
  }
  if (url.pathname === "/v1/start" && request.method === "POST") {
    const policyRows = await env.DB.prepare("SELECT setting_key, setting_value FROM app_settings WHERE setting_key IN ('service_enabled', 'maintenance_enabled', 'blocked', 'maintenance_message')").all();
    const policy = Object.fromEntries((policyRows.results || []).map(row => [row.setting_key, row.setting_value]));
    const policyMessage = policy.maintenance_message || "سرویس KianNet موقتاً در دسترس نیست";
    if (policy.force_update === "true") return error("app_update_required", 426, origin);
    if (policy.blocked === "true") return error(policyMessage, 403, origin);
    if (policy.maintenance_enabled === "true") return error(policyMessage, 503, origin);
    if (policy.service_enabled === "false") return error(policyMessage, 503, origin);
    const now = Date.now();
    const settled = await settle(env, ctx, now);
    const numbers = quotaNumbers(settled.quota, now);
    if (settled.active) return reply({ success: true, started: true, active: true, remainingMs: numbers.remainingMs, totalMs: numbers.totalMs }, 200, origin);
    if (numbers.remainingMs <= 0) return error("daily_quota_exhausted", 403, origin);
    let sessionLimitMs = numbers.remainingMs;
    if (numbers.freeRemainingMs > 0 && numbers.paidRemainingMs <= 0) {
      const firstSetting = await env.DB.prepare("SELECT setting_value FROM app_settings WHERE setting_key='free_quota_first_session_minutes'").first();
      const dailyFreeMinutes = Math.max(0, Number(settled.quota.free_daily_minutes || 0));
      const firstMinutes = Math.min(
        Math.max(1, Number(firstSetting?.setting_value ?? 40)),
        Math.max(1, dailyFreeMinutes - 1)
      );
      const firstLimitMs = firstMinutes * 60000;
      const firstRemainingMs = Math.max(0, firstLimitMs - Number(settled.quota.free_used_ms || 0));
      if (firstRemainingMs > 0) sessionLimitMs = Math.min(sessionLimitMs, firstRemainingMs);
    }
    await env.DB.prepare(
      "INSERT INTO device_sessions (session_id, device_id, started_at_ms, last_heartbeat_ms, session_limit_ms, quota_date, active) VALUES (?, ?, ?, ?, ?, ?, 1)"
    ).bind(crypto.randomUUID(), ctx.id, now, now, sessionLimitMs, tehranDate(new Date(now))).run();
    return reply({ success: true, started: true, active: true, remainingMs: numbers.remainingMs, totalMs: numbers.totalMs }, 200, origin);
  }
  if (url.pathname === "/v1/heartbeat" && request.method === "POST") {
    const result = await snapshot(env, ctx, origin);
    return result;
  }
  if (url.pathname === "/v1/stop" && request.method === "POST") {
    await settle(env, ctx, Date.now());
    await env.DB.prepare("UPDATE device_sessions SET active=0 WHERE device_id=? AND active=1").bind(ctx.id).run();
    return reply({ success: true, stopped: true }, 200, origin);
  }
  return error("not_found", 404, origin);
}
