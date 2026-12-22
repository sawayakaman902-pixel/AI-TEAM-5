/**
 * AI TEAM 5 — authenticated task bridge (v1)
 *
 * Required Cloudflare bindings:
 *   KV namespace binding: AI_TEAM_KV
 * Required Worker secrets:
 *   PAIRING_SECRET
 * Optional Worker variables:
 *   APP_ORIGIN (exact origin, e.g. https://your-app.example)
 *
 * This bridge queues tasks and stores member responses. It does not call AI
 * providers yet; provider adapters are added in a later, separately tested step.
 */
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30;
const TASK_TTL_SECONDS = 60 * 60 * 24 * 7;
const MAX_BODY_BYTES = 32 * 1024;
const ALLOWED_MEMBERS = new Set(["chatgpt", "gemini", "claude", "perplexity", "groq", "muse"]);

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
}
function cors(request, env) {
  const origin = request.headers.get("Origin");
  const allowed = env.APP_ORIGIN;
  if (!origin || !allowed || origin !== allowed) return {};
  return {
    "access-control-allow-origin": allowed,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-max-age": "86400",
    "vary": "Origin"
  };
}
async function readJson(request) {
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) throw new Error("BODY_TOO_LARGE");
  try { return JSON.parse(text); } catch { throw new Error("INVALID_JSON"); }
}
async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function randomToken(bytes = 32) {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return btoa(String.fromCharCode(...data)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}
async function requireAuth(request, env) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer ([A-Za-z0-9_-]{32,100})$/);
  if (!match) return null;
  const key = "token:" + await digest(match[1]);
  const record = await env.AI_TEAM_KV.get(key, "json");
  return record && record.active === true ? { key, record } : null;
}
async function requireKv(env) {
  if (!env.AI_TEAM_KV) throw new Error("KV binding AI_TEAM_KV is not configured");
}
async function handle(request, env) {
  await requireKv(env);
  const url = new URL(request.url);
  const path = url.pathname;

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request, env) });

  if (request.method === "GET" && path === "/health") {
    return json({ ok: true, service: "ai-team-5-bridge", version: "1.0.0", aiAdapters: "not-configured" });
  }

  if (request.method === "POST" && path === "/v1/pairing/start") {
    if (!env.PAIRING_SECRET) return json({ error: "PAIRING_NOT_CONFIGURED" }, 503);
    const body = await readJson(request);
    if (typeof body.setupSecret !== "string" || body.setupSecret.length < 16) return json({ error: "INVALID_SETUP_SECRET" }, 401);
    const expected = await digest(env.PAIRING_SECRET);
    const supplied = await digest(body.setupSecret);
    if (expected !== supplied) return json({ error: "UNAUTHORIZED" }, 401);
    const token = randomToken();
    const tokenHash = await digest(token);
    await env.AI_TEAM_KV.put("token:" + tokenHash, JSON.stringify({ active: true, createdAt: new Date().toISOString() }), { expirationTtl: TOKEN_TTL_SECONDS });
    return json({ token, tokenType: "Bearer", expiresIn: TOKEN_TTL_SECONDS, warning: "Store this token securely. It is shown only once." }, 201);
  }

  const auth = await requireAuth(request, env);
  if (!auth) return json({ error: "UNAUTHORIZED" }, 401);

  if (request.method === "POST" && path === "/v1/pairing/revoke") {
    await env.AI_TEAM_KV.delete(auth.key);
    return json({ ok: true, revoked: true });
  }

  if (request.method === "POST" && path === "/v1/tasks") {
    const body = await readJson(request);
    if (typeof body.question !== "string" || !body.question.trim() || body.question.length > 12000) return json({ error: "INVALID_QUESTION" }, 400);
    if (!Array.isArray(body.memberIds) || body.memberIds.length < 1 || body.memberIds.length > 6 ||
        body.memberIds.some(id => typeof id !== "string" || !ALLOWED_MEMBERS.has(id)) ||
        new Set(body.memberIds).size !== body.memberIds.length) return json({ error: "INVALID_MEMBER_IDS" }, 400);
    const requestId = typeof body.requestId === "string" && body.requestId.length <= 100 ? body.requestId : randomToken(12);
    const dedupeKey = "request:" + await digest(requestId);
    const existing = await env.AI_TEAM_KV.get(dedupeKey);
    if (existing) return json({ taskId: existing, status: "queued", duplicate: true });
    const taskId = randomToken(18);
    const now = new Date().toISOString();
    const task = { taskId, requestId, question: body.question.trim(), memberIds: body.memberIds, mode: typeof body.mode === "string" ? body.mode.slice(0, 40) : "independent", status: "queued", createdAt: now, updatedAt: now, responses: [] };
    await env.AI_TEAM_KV.put("task:" + taskId, JSON.stringify(task), { expirationTtl: TASK_TTL_SECONDS });
    await env.AI_TEAM_KV.put(dedupeKey, taskId, { expirationTtl: TASK_TTL_SECONDS });
    return json({ taskId, status: "queued", message: "Task accepted. AI provider adapters are not enabled in this version." }, 202);
  }

  const taskMatch = path.match(/^\/v1\/tasks\/([A-Za-z0-9_-]+)(\/responses)?$/);
  if (taskMatch) {
    const taskId = taskMatch[1];
    const key = "task:" + taskId;
    const task = await env.AI_TEAM_KV.get(key, "json");
    if (!task) return json({ error: "TASK_NOT_FOUND" }, 404);
    if (request.method === "GET" && !taskMatch[2]) {
      const { question, ...safeTask } = task;
      return json(safeTask);
    }
    if (request.method === "GET" && taskMatch[2]) {
      return json({ taskId, responses: task.responses || [] });
    }
    if (request.method === "POST" && taskMatch[2]) {
      const body = await readJson(request);
      if (typeof body.memberId !== "string" || !task.memberIds.includes(body.memberId)) return json({ error: "MEMBER_NOT_REQUESTED" }, 403);
      if (typeof body.answer !== "string" || !body.answer.trim() || body.answer.length > 20000) return json({ error: "INVALID_ANSWER" }, 400);
      const responses = (task.responses || []).filter(r => r.memberId !== body.memberId);
      responses.push({ memberId: body.memberId, answer: body.answer.trim(), model: typeof body.model === "string" ? body.model.slice(0, 100) : null, receivedAt: new Date().toISOString() });
      task.responses = responses;
      task.status = task.memberIds.every(id => responses.some(r => r.memberId === id)) ? "completed" : "collecting";
      task.updatedAt = new Date().toISOString();
      await env.AI_TEAM_KV.put(key, JSON.stringify(task), { expirationTtl: TASK_TTL_SECONDS });
      return json({ ok: true, status: task.status, responseCount: responses.length });
    }
  }
  return json({ error: "NOT_FOUND" }, 404);
}

export default {
  async fetch(request, env) {
    try {
      const headers = cors(request, env);
      const response = await handle(request, env);
      const merged = new Headers(response.headers);
      for (const [key, value] of Object.entries(headers)) merged.set(key, value);
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: merged });
    } catch (error) {
      const message = error instanceof Error ? error.message : "INTERNAL_ERROR";
      if (message === "BODY_TOO_LARGE") return json({ error: message }, 413);
      if (message === "INVALID_JSON") return json({ error: message }, 400);
      return json({ error: "SERVICE_NOT_CONFIGURED", detail: message }, 503);
    }
  }
};
