import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");
const start = html.indexOf("function runDataHealthCheck()");
const end = html.indexOf('$("checkDataHealth").onclick', start);
assert.notEqual(start, -1, "diagnostic function exists");
assert.notEqual(end, -1, "diagnostic function boundary exists");
const diagnosticSource = html.slice(start, end);

function executeDiagnostic(storage, sanitize = value => value) {
  const host = { innerHTML: "" };
  let writes = 0;
  const context = {
    STORAGE_KEY: "ai-team-5-v3",
    AUTO_BACKUP_KEY: "ai-team-5-auto-backup-v1",
    localStorage: {
      getItem: key => Object.hasOwn(storage, key) ? storage[key] : null,
      setItem: () => { writes++; throw new Error("write attempted"); },
      removeItem: () => { writes++; throw new Error("delete attempted"); }
    },
    sanitizeProjectSnapshot: sanitize,
    $: id => id === "dataHealthResult" ? host : null,
    esc: value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
  };
  const report = vm.runInNewContext(diagnosticSource + "; runDataHealthCheck(); lastDataHealthReport;", context);
  return { report, html: host.innerHTML, writes };
}

test("diagnostic executes full snapshot validation without exposing private content or writing storage", () => {
  const privateAnswer = "PRIVATE_ANSWER_DO_NOT_EXPOSE";
  const privatePrompt = "PRIVATE_PROMPT_DO_NOT_EXPOSE";
  const project = JSON.stringify({ members: [{ id: "m1", name: "Gemini", answer: privateAnswer, prompt: privatePrompt }] });
  const backup = JSON.stringify({ createdAt: "2026-12-24T05:22:41.000Z", data: project });
  let validations = 0;
  const result = executeDiagnostic({
    "ai-team-5-v3": project,
    "ai-team-5-auto-backup-v1": backup,
    "ai-team-5-project-history-v1": "[]"
  }, value => { validations++; return value; });
  assert.equal(validations, 2);
  assert.match(result.report, /現在の相談データ.*詳細検証OK/);
  assert.match(result.report, /自動バックアップ.*詳細検証OK/);
  assert.doesNotMatch(result.report + result.html, /PRIVATE_ANSWER_DO_NOT_EXPOSE|PRIVATE_PROMPT_DO_NOT_EXPOSE/);
  assert.equal(result.writes, 0);
});

test("non-string automatic backup data is reported as a format problem", () => {
  const result = executeDiagnostic({
    "ai-team-5-v3": JSON.stringify({ members: [] }),
    "ai-team-5-auto-backup-v1": JSON.stringify({ createdAt: "2026-12-24T05:22:41.000Z", data: { members: [] } })
  });
  assert.match(result.report, /バックアップの保存データ形式に問題があります/);
  assert.doesNotMatch(result.report, /保存データが見つかりません/);
  assert.equal(result.writes, 0);
});

test("diagnostic escapes all dynamic labels and details before rendering", () => {
  assert.match(diagnosticSource, /esc\(x\.label\)/);
  assert.match(diagnosticSource, /esc\(x\.detail\)/);
  const result = executeDiagnostic({
    "ai-team-5-v3": JSON.stringify({ members: [] })
  });
  assert.doesNotMatch(result.html, /<script|<img/);
});

test("protected recovery export is read-only, redacts secret-like fields, and retains valid records", () => {
  const start = html.indexOf('$("exportProtectedData").onclick=');
  const end = html.indexOf('$("exportData").onclick=', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const handler = html.slice(start, end);
  assert.match(handler, /localStorage\.getItem/);
  assert.doesNotMatch(handler, /localStorage\.(setItem|removeItem)/);
  assert.match(handler, /api\.?key\|secret\|token\|passphrase\|authorization/i);
  assert.match(handler, /AI-TEAM-5-protected-recovery/);
  assert.match(html, /保護用データを書き出す/);
});

test("the service worker cache is bumped for the updated app", () => {
  assert.match(sw, /ai-team-5-v59/);
  assert.doesNotMatch(sw, /ai-team-5-v58/);
});
