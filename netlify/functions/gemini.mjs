import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const MODEL = "gemini-3.8-flash";
const TOKEN_TTL_SECONDS = 12 * 60 * 60;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PROMPT_CHARS = 12000;
const REQUEST_TIMEOUT_MS = 45000;
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 5;
const GENERATE_WINDOW_MS = 5 * 60 * 1000;
const GENERATE_MAX_REQUESTS = 10;

// Best-effort per-instance throttle. Netlify may run multiple instances, so this
// is not a substitute for a distributed rate limiter at the edge.
const authAttempts = new Map();
const generateRequests = new Map();

function json(statusCode, payload, headers = {}) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
    body: JSON.stringify(payload)
  };
}

function allowedOrigin(event) {
  const configured = process.env.APP_ORIGIN;
  const origin = event.headers?.origin || event.headers?.Origin || "";
  if (!configured || !origin) return false;
  try {
    const parsed = new URL(configured);
    // Compare the browser Origin with the canonical HTTPS origin. This also
    // lets the browser reach POST and receive a useful 503 when APP_ORIGIN has
    // a harmless formatting mistake such as a trailing slash or path.
    return parsed.protocol === "https:" && origin === parsed.origin;
  } catch {
    return false;
  }
}

function corsHeaders(event) {
  const headers = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "600",
    "Vary": "Origin"
  };
  if (allowedOrigin(event)) {
    headers["Access-Control-Allow-Origin"] = event.headers?.origin || event.headers?.Origin || "";
  }
  return headers;
}

function constantTimeHexEqual(left, right) {
  if (!/^[a-f0-9]{64}$/i.test(left || "") || !/^[a-f0-9]{64}$/i.test(right || "")) return false;
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function issueToken(secret, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now / 1000) + TOKEN_TTL_SECONDS })).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return payload + "." + signature;
}

function verifyToken(token, secret, now = Date.now()) {
  if (typeof token !== "string" || token.length > 1024) return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const expected = createHmac("sha256", secret).update(parts[0]).digest();
  let actual;
  try { actual = Buffer.from(parts[1], "base64url"); } catch { return false; }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return Number.isInteger(payload.exp) && payload.exp > Math.floor(now / 1000);
  } catch { return false; }
}

function getClientKey(event) {
  return event.headers?.["x-nf-client-connection-ip"] || "unknown";
}

function isAuthThrottled(key, now = Date.now()) {
  const current = authAttempts.get(key);
  if (!current || now - current.startedAt >= AUTH_WINDOW_MS) {
    authAttempts.set(key, { startedAt: now, count: 0 });
    return false;
  }
  return current.count >= AUTH_MAX_ATTEMPTS;
}

function recordAuthFailure(key, now = Date.now()) {
  const current = authAttempts.get(key);
  if (!current || now - current.startedAt >= AUTH_WINDOW_MS) {
    authAttempts.set(key, { startedAt: now, count: 1 });
  } else {
    current.count += 1;
  }
}

function isGenerateThrottled(key, now = Date.now()) {
  const current = generateRequests.get(key);
  if (!current || now - current.startedAt >= GENERATE_WINDOW_MS) {
    generateRequests.set(key, { startedAt: now, count: 0 });
    return false;
  }
  return current.count >= GENERATE_MAX_REQUESTS;
}

function recordGenerateRequest(key) {
  const current = generateRequests.get(key);
  if (current) current.count += 1;
}

function pruneExpiredEntries(map, windowMs, now = Date.now()) {
  for (const [key, value] of map) {
    if (!value || now - value.startedAt >= windowMs) map.delete(key);
  }
}

function appOriginConfigurationError(value) {
  if (!value) return "missing_app_origin";
  let parsed;
  try { parsed = new URL(value); } catch { return "invalid_app_origin_url"; }
  if (parsed.protocol !== "https:" || parsed.origin !== value || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return "app_origin_must_be_https_origin_without_path_or_trailing_slash";
  }
  return "";
}

function gatewayConfigurationError() {
  const originError = appOriginConfigurationError(process.env.APP_ORIGIN);
  if (originError) return originError;
  if (!/^[a-f0-9]{64}$/i.test(process.env.AI_TEAM_PASSPHRASE_SHA256 || "")) return "invalid_passphrase_digest";
  if (typeof process.env.AI_TEAM_TOKEN_SECRET !== "string" || process.env.AI_TEAM_TOKEN_SECRET.length < 32) return "token_secret_too_short";
  if (!process.env.GEMINI_API_KEY) return "missing_gemini_api_key";
  return "";
}

function parseBody(event) {
  if (!event.body || typeof event.body !== "string") return null;
  const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function handler(event) {
  const cors = corsHeaders(event);
  // CORS preflight must not depend on API credentials or other gateway secrets.
  if (event.httpMethod === "OPTIONS") {
    if (!allowedOrigin(event)) return json(403, { error: "origin_not_allowed" });
    return { statusCode: 204, headers: cors, body: "" };
  }
  const configurationError = gatewayConfigurationError();
  if (configurationError) {
    const payload = allowedOrigin(event)
      ? { error: "gateway_not_configured", reason: configurationError }
      : { error: "gateway_not_configured" };
    return json(503, payload, cors);
  }
  if (event.httpMethod !== "POST") return json(405, { error: "method_not_allowed" }, cors);
  if (!allowedOrigin(event)) return json(403, { error: "origin_not_allowed" });

  const body = parseBody(event);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { error: "invalid_json" }, cors);
  }

  pruneExpiredEntries(authAttempts, AUTH_WINDOW_MS);
  pruneExpiredEntries(generateRequests, GENERATE_WINDOW_MS);

  if (body.action === "authenticate") {
    const clientKey = getClientKey(event);
    if (isAuthThrottled(clientKey)) return json(429, { error: "too_many_attempts" }, cors);
    const supplied = typeof body.passphrase === "string" ? body.passphrase : "";
    if (supplied.length < 12 || supplied.length > 256) {
      recordAuthFailure(clientKey);
      return json(401, { error: "authentication_failed" }, cors);
    }
    const digest = createHash("sha256").update(supplied, "utf8").digest("hex");
    if (!constantTimeHexEqual(digest, process.env.AI_TEAM_PASSPHRASE_SHA256)) {
      recordAuthFailure(clientKey);
      return json(401, { error: "authentication_failed" }, cors);
    }
    authAttempts.delete(clientKey);
    return json(200, { token: issueToken(process.env.AI_TEAM_TOKEN_SECRET) }, cors);
  }

  if (body.action !== "generate") return json(400, { error: "unsupported_action" }, cors);
  const authorization = event.headers?.authorization || event.headers?.Authorization || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!verifyToken(token, process.env.AI_TEAM_TOKEN_SECRET)) {
    return json(401, { error: "authentication_required" }, cors);
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > MAX_PROMPT_CHARS) {
    return json(400, { error: "invalid_prompt" }, cors);
  }

  const clientKey = getClientKey(event);
  if (isGenerateThrottled(clientKey)) return json(429, { error: "request_limit_reached" }, cors);
  recordGenerateRequest(clientKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/" + MODEL + ":generateContent",
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.4, maxOutputTokens: 4096 }
        }),
        signal: controller.signal
      }
    );
    if (!response.ok) {
      // Do not forward provider error bodies; they may contain sensitive diagnostics.
      return json(response.status === 429 ? 429 : 502, {
        error: response.status === 429 ? "provider_rate_limited" : "provider_request_failed"
      }, cors);
    }
    const data = await response.json();
    const answer = (data.candidates || [])
      .flatMap(candidate => candidate.content?.parts || [])
      .map(part => typeof part.text === "string" ? part.text : "")
      .join("\n").trim();
    if (!answer) return json(502, { error: "empty_provider_response" }, cors);
    return json(200, { answer, model: MODEL }, cors);
  } catch (error) {
    return json(error?.name === "AbortError" ? 504 : 502, {
      error: error?.name === "AbortError" ? "provider_timeout" : "provider_unavailable"
    }, cors);
  } finally {
    clearTimeout(timer);
  }
}
