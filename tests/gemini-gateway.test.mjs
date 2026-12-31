import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { handler } from "../netlify/functions/gemini.mjs";

const passphrase = "a-long-private-passphrase-for-tests";
const env = {
  APP_ORIGIN: "https://example.github.io",
  AI_TEAM_PASSPHRASE_SHA256: createHash("sha256").update(passphrase).digest("hex"),
  AI_TEAM_TOKEN_SECRET: "test-only-token-signing-secret-at-least-32-bytes",
  GEMINI_API_KEY: "test-gemini-key"
};
const originalEnv = { ...process.env };
const origin = { origin: env.APP_ORIGIN, "x-nf-client-connection-ip": "192.0.2.10" };
function event(body, headers = origin, method = "POST") {
  return { httpMethod: method, headers, body: JSON.stringify(body) };
}
async function authenticate() {
  const response = await handler(event({ action: "authenticate", passphrase }));
  assert.equal(response.statusCode, 200);
  return JSON.parse(response.body).token;
}

test.beforeEach(() => {
  for (const [key, value] of Object.entries(env)) process.env[key] = value;
});
test.after(() => {
  for (const key of Object.keys(env)) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

test("rejects requests from an unapproved origin", async () => {
  const response = await handler(event({ action: "authenticate", passphrase }, { origin: "https://evil.example" }));
  assert.equal(response.statusCode, 403);
});

test("answers CORS preflight only for the configured origin", async () => {
  const response = await handler(event(null, origin, "OPTIONS"));
  assert.equal(response.statusCode, 204);
  assert.equal(response.headers["Access-Control-Allow-Origin"], env.APP_ORIGIN);
});

test("rejects incorrect passphrases and throttles repeated attempts per instance", async () => {
  for (let i = 0; i < 5; i++) {
    const response = await handler(event({ action: "authenticate", passphrase: "wrong-passphrase" }, { ...origin, "x-nf-client-connection-ip": "192.0.2.11" }));
    assert.equal(response.statusCode, 401);
  }
  const blocked = await handler(event({ action: "authenticate", passphrase }, { ...origin, "x-nf-client-connection-ip": "192.0.2.11" }));
  assert.equal(blocked.statusCode, 429);
});

test("issues a signed token and requires it before generation", async () => {
  const token = await authenticate();
  const response = await handler(event({ action: "generate", prompt: "hello" }));
  assert.equal(response.statusCode, 401);
  assert.ok(token.length > 20);
});

test("rejects missing and oversized prompts", async () => {
  const token = await authenticate();
  const missing = await handler(event({ action: "generate", prompt: " " }, { ...origin, authorization: "Bearer " + token }));
  assert.equal(missing.statusCode, 400);
  const oversized = await handler(event({ action: "generate", prompt: "x".repeat(12001) }, { ...origin, authorization: "Bearer " + token }));
  assert.equal(oversized.statusCode, 400);
});

test("forwards a bounded prompt with the server-side key and returns only the answer", async () => {
  const token = await authenticate();
  const originalFetch = globalThis.fetch;
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: "テスト回答" }] } }] }) };
  };
  try {
    const response = await handler(event(
      { action: "generate", prompt: "質問です" },
      { ...origin, authorization: "Bearer " + token }
    ));
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { answer: "テスト回答", model: "gemini-3.8-flash" });
    assert.equal(captured.options.headers["x-goog-api-key"], env.GEMINI_API_KEY);
    assert.equal(captured.options.method, "POST");
    assert.equal(captured.url.includes(env.GEMINI_API_KEY), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("does not expose provider error details", async () => {
  const token = await authenticate();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => "secret diagnostic" });
  try {
    const response = await handler(event(
      { action: "generate", prompt: "質問です" },
      { ...origin, authorization: "Bearer " + token }
    ));
    assert.equal(response.statusCode, 502);
    assert.equal(response.body.includes("secret diagnostic"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("fails closed when token secret is shorter than 32 characters", async () => {
  process.env.AI_TEAM_TOKEN_SECRET = "x";
  const response = await handler(event({ action: "authenticate", passphrase }));
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "gateway_not_configured", reason: "token_secret_too_short" });
});

test("fails closed when passphrase digest is malformed", async () => {
  process.env.AI_TEAM_PASSPHRASE_SHA256 = "not-a-sha256-digest";
  const response = await handler(event({ action: "authenticate", passphrase }));
  assert.equal(response.statusCode, 503);
});

test("invalid prompts do not consume the generation request allowance", async () => {
  const token = await authenticate();
  const headers = { ...origin, authorization: "Bearer " + token };
  for (let i = 0; i < 12; i++) {
    const response = await handler(event({ action: "generate", prompt: " " }, headers));
    assert.equal(response.statusCode, 400);
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text: "成功" }] } }] })
  });
  try {
    const response = await handler(event({ action: "generate", prompt: "有効な質問" }, headers));
    assert.equal(response.statusCode, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects request bodies above the configured byte limit", async () => {
  const oversizedBody = JSON.stringify({ action: "authenticate", passphrase: "x".repeat(17000) });
  const response = await handler({ httpMethod: "POST", headers: origin, body: oversizedBody });
  assert.equal(response.statusCode, 400);
});


test("rejects APP_ORIGIN with a trailing slash using a diagnostic 503", async () => {
  process.env.APP_ORIGIN = "https://example.github.io/";
  const response = await handler(event({ action: "authenticate", passphrase }, { origin: "https://example.github.io" }));
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), {
    error: "gateway_not_configured",
    reason: "app_origin_must_be_https_origin_without_path_or_trailing_slash"
  });
});

test("rejects APP_ORIGIN containing a path using a diagnostic 503", async () => {
  process.env.APP_ORIGIN = "https://example.github.io/app";
  const response = await handler(event({ action: "authenticate", passphrase }, { origin: "https://example.github.io" }));
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).reason, "app_origin_must_be_https_origin_without_path_or_trailing_slash");
});

test("accepts a valid HTTPS origin without a trailing slash", async () => {
  process.env.APP_ORIGIN = "https://example.github.io";
  const response = await handler(event({ action: "authenticate", passphrase }));
  assert.equal(response.statusCode, 200);
});


test("completes allowed preflight even when another gateway setting is missing", async () => {
  process.env.GEMINI_API_KEY = "";
  const response = await handler(event(null, origin, "OPTIONS"));
  assert.equal(response.statusCode, 204);
  assert.equal(response.headers["Access-Control-Allow-Origin"], env.APP_ORIGIN);
});

test("returns a diagnostic configuration error to the allowed app origin", async () => {
  process.env.GEMINI_API_KEY = "";
  const response = await handler(event({ action: "authenticate", passphrase }, origin));
  assert.equal(response.statusCode, 503);
  assert.equal(JSON.parse(response.body).reason, "missing_gemini_api_key");
  assert.equal(response.headers["Access-Control-Allow-Origin"], env.APP_ORIGIN);
});

test("does not disclose configuration details or reflect an unapproved origin", async () => {
  process.env.GEMINI_API_KEY = "";
  const unapproved = { ...origin, origin: "https://attacker.example" };
  const response = await handler(event({ action: "authenticate", passphrase }, unapproved));
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { error: "gateway_not_configured" });
  assert.equal(response.headers["Access-Control-Allow-Origin"], undefined);
});

test("allows preflight for canonical browser origin when APP_ORIGIN has a trailing slash", async () => {
  process.env.APP_ORIGIN = "https://example.github.io/";
  const response = await handler(event(null, origin, "OPTIONS"));
  assert.equal(response.statusCode, 204);
  assert.equal(response.headers["Access-Control-Allow-Origin"], env.APP_ORIGIN);
});
