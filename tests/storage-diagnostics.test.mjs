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

const draftFunctionStart = html.indexOf("function sanitizeDraftFields");
const draftFunctionEnd = html.indexOf("function restoreDraftFields", draftFunctionStart);
const validatorStart = html.indexOf("function sanitizeMemberRecord");
const snapshotStart = html.indexOf("function sanitizeProjectSnapshot", validatorStart);
const validatorEnd = html.indexOf("\nfunction ", snapshotStart + 20);
assert.notEqual(validatorEnd, -1, "snapshot validator boundary exists");
const validationSource = html.slice(validatorStart, validatorEnd) + "\n" +
  html.slice(draftFunctionStart, draftFunctionEnd);

function executeDiagnostic(storage, sanitize) {
  const host = { innerHTML: "" };
  let writes = 0;
  const context = {
    CURRENT_SCHEMA_VERSION: 4,
    STORAGE_KEY: "ai-team-5-v3",
    AUTO_BACKUP_KEY: "ai-team-5-auto-backup-v1",
    localStorage: {
      getItem: key => Object.hasOwn(storage, key) ? storage[key] : null,
      setItem: () => { writes++; throw new Error("write attempted"); },
      removeItem: () => { writes++; throw new Error("delete attempted"); }
    },
    $: id => id === "dataHealthResult" ? host : null,
    isDraftField: () => false,
    esc: value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
  };
  const source = (sanitize ? "" : validationSource + "\n") + diagnosticSource + "; runDataHealthCheck(); lastDataHealthReport;";
  if (sanitize) context.sanitizeProjectSnapshot = sanitize;
  const report = vm.runInNewContext(source, context);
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

test("protected recovery export runs read-only, preserves valid records, and redacts secrets", () => {
  const start = html.indexOf('$("exportProtectedData").onclick=');
  const end = html.indexOf('$("exportData").onclick=', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const handler = html.slice(start, end);
  let downloaded = "";
  let writes = 0;
  const button = { onclick: null };
  const context = {
    STORAGE_KEY: "ai-team-5-v3",
    AUTO_BACKUP_KEY: "ai-team-5-auto-backup-v1",
    localStorage: {
      getItem: key => ({
        "ai-team-5-v3": JSON.stringify({
          question: "相談",
          geminiApiKey: "DO_NOT_EXPORT_TOP_LEVEL",
          password: "DO_NOT_EXPORT_PASSWORD",
          passwd: "DO_NOT_EXPORT_PASSWD",
          credential: "DO_NOT_EXPORT_CREDENTIAL",
          auth: "DO_NOT_EXPORT_AUTH",
          privateKey: "DO_NOT_EXPORT_PRIVATE_KEY",
          bearer: "DO_NOT_EXPORT_BEARER",
          key: "DO_NOT_EXPORT_KEY",
          groq_key: "DO_NOT_EXPORT_GROQ_KEY",
          members: [{ id: "m1", name: "Gemini", answer: "回答" }]
        }),
        "ai-team-5-auto-backup-v1": JSON.stringify({
          data: JSON.stringify({
            members: [{ id: "m1", name: "Gemini" }],
            geminiApiKey: "DO_NOT_EXPORT_STRINGIFIED_API_KEY",
            nested: JSON.stringify({ password: "DO_NOT_EXPORT_NESTED_PASSWORD", privateKey: "DO_NOT_EXPORT_NESTED_PRIVATE_KEY" }),
            groq_key: "DO_NOT_EXPORT_STRINGIFIED_GROQ_KEY",
            key: "DO_NOT_EXPORT_STRINGIFIED_KEY"
          })
        }),
        "ai-team-5-project-history-v1": "not-json"
      })[key] ?? null,
      setItem: () => { writes++; },
      removeItem: () => { writes++; }
    },
    $: id => id === "exportProtectedData" ? button : null,
    Blob: class { constructor(parts) { this.text = parts.join(""); } },
    URL: { createObjectURL: blob => { downloaded = blob.text; return "blob:test"; }, revokeObjectURL: () => {} },
    document: { createElement: () => ({ click() {}, remove() {}, set href(v) {}, set download(v) {} }), body: { appendChild() {} } },
    setTimeout: () => {},
    Date,
    JSON
  };
  vm.runInNewContext(handler, context);
  button.onclick();
  const payload = JSON.parse(downloaded);
  assert.equal(payload.format, "AI-TEAM-5-protected-recovery");
  assert.equal(payload.records["ai-team-5-v3"].data.members[0].answer, "回答");
  assert.equal(payload.records["ai-team-5-v3"].data.geminiApiKey, undefined);
  assert.equal(payload.records["ai-team-5-project-history-v1"].format, "unreadable-json");
  for (const marker of [
    "DO_NOT_EXPORT_TOP_LEVEL", "DO_NOT_EXPORT_PASSWORD", "DO_NOT_EXPORT_PASSWD",
    "DO_NOT_EXPORT_CREDENTIAL", "DO_NOT_EXPORT_AUTH", "DO_NOT_EXPORT_PRIVATE_KEY",
    "DO_NOT_EXPORT_BEARER", "DO_NOT_EXPORT_KEY", "DO_NOT_EXPORT_GROQ_KEY",
    "DO_NOT_EXPORT_STRINGIFIED_API_KEY", "DO_NOT_EXPORT_NESTED_PASSWORD",
    "DO_NOT_EXPORT_NESTED_PRIVATE_KEY", "DO_NOT_EXPORT_STRINGIFIED_GROQ_KEY",
    "DO_NOT_EXPORT_STRINGIFIED_KEY"
  ]) assert.equal(downloaded.includes(marker), false, marker + " leaked");
  assert.equal(payload.records["ai-team-5-auto-backup-v1"].data.data.members[0].id, "m1");
  assert.equal(writes, 0);
  assert.match(html, /保護用データを書き出す/);
  assert.match(downloaded, /他人に送らず安全に保管/);
});

test("the service worker cache is bumped for the updated app", () => {
  assert.match(sw, /ai-team-5-v63/);
  assert.doesNotMatch(sw, /ai-team-5-v62/);
});

test("diagnostic uses the real snapshot validator for malformed records", () => {
  const duplicate = executeDiagnostic({
    "ai-team-5-v3": JSON.stringify({
      members: [
        { id: "same", name: "Gemini", answer: "PRIVATE_ANSWER_MARKER" },
        { id: "same", name: "Muse", answer: "PRIVATE_SECOND_ANSWER_MARKER" }
      ]
    })
  });
  assert.match(duplicate.report, /AIメンバーのID重複/);
  assert.doesNotMatch(duplicate.report + duplicate.html, /PRIVATE_ANSWER_MARKER|PRIVATE_SECOND_ANSWER_MARKER/);
  assert.equal(duplicate.writes, 0);

  const malformedRoom = executeDiagnostic({
    "ai-team-5-v3": JSON.stringify({
      members: [{ id: "m1", name: "Gemini" }],
      roomMessages: [null]
    })
  });
  assert.match(malformedRoom.report, /共有ルーム投稿の保存形式/);
  assert.equal(malformedRoom.writes, 0);
});

test("draft fields are normalized by the real sanitizer and are not advertised as a diagnostic failure category", () => {
  const result = executeDiagnostic({
    "ai-team-5-v3": JSON.stringify({
      members: [{ id: "m1", name: "Gemini" }],
      formDrafts: "malformed draft payload"
    })
  });
  assert.match(result.report, /現在の相談データ.*詳細検証OK/);
  assert.doesNotMatch(result.report, /入力下書きの保存形式/);
  assert.equal(result.writes, 0);
});

test("diagnostic keeps unknown exception details and dynamic labels hidden", () => {
  const project = JSON.stringify({ members: [{ id: "m1", name: "Gemini" }] });
  const result = executeDiagnostic({ "ai-team-5-v3": project }, () => { throw new Error("PRIVATE_INTERNAL_ERROR"); });
  assert.match(result.report, /内容は非表示/);
  assert.doesNotMatch(result.report + result.html, /PRIVATE_INTERNAL_ERROR/);
  const dynamic = executeDiagnostic(
    { "ai-team-5-v3": project },
    () => { throw new Error("invalid PRIVATE_SECRET_FIELD"); }
  );
  assert.match(dynamic.report, /内容は非表示/);
  assert.doesNotMatch(dynamic.report + dynamic.html, /PRIVATE_SECRET_FIELD|PRIVATE_SECRET/);
  assert.equal(result.writes, 0);
  assert.equal(dynamic.writes, 0);
});


test("duplicate member inspector reports local metadata only and never mutates storage", () => {
  const start = html.indexOf("function inspectDuplicateMemberIds()");
  const end = html.indexOf('$(\"inspectDuplicateMembers\").onclick', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const source = html.slice(start, end);
  const storage = {
    "ai-team-5-v3": JSON.stringify({ members: [
      { id: "same-id", name: "Gemini", role: "調査", answer: "PRIVATE_ANSWER_INSPECTOR" },
      { id: "same-id", name: "Muse", role: "検証", prompt: "PRIVATE_PROMPT_INSPECTOR" }
    ] }),
    "ai-team-5-auto-backup-v1": JSON.stringify({ data: JSON.stringify({ members: [
      { id: "backup-id", name: "Claude" },
      { id: "backup-id", name: "Perplexity" }
    ] }) })
  };
  let writes = 0;
  const host = { innerHTML: "" };
  const context = {
    STORAGE_KEY: "ai-team-5-v3",
    AUTO_BACKUP_KEY: "ai-team-5-auto-backup-v1",
    localStorage: {
      getItem: key => storage[key] ?? null,
      setItem: () => { writes++; },
      removeItem: () => { writes++; }
    },
    $: id => id === "duplicateMemberResult" ? host : null,
    esc: value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
  };
  vm.runInNewContext(source + "; inspectDuplicateMemberIds();", context);
  assert.match(host.innerHTML, /重複ID：same-id/);
  assert.match(host.innerHTML, /Gemini/);
  assert.match(host.innerHTML, /Muse/);
  assert.match(host.innerHTML, /重複ID：backup-id/);
  assert.doesNotMatch(host.innerHTML, /PRIVATE_ANSWER_INSPECTOR|PRIVATE_PROMPT_INSPECTOR/);
  assert.equal(writes, 0);
});

test("duplicate member inspector distinguishes invalid backup data and safely escapes actual HTML labels", () => {
  const start = html.indexOf("function inspectDuplicateMemberIds()");
  const end = html.indexOf('$(\"inspectDuplicateMembers\").onclick', start);
  const source = html.slice(start, end);
  const host = { innerHTML: "" };
  const storage = {
    "ai-team-5-v3": JSON.stringify({ members: [
      { id: "x", name: "<img src=x onerror=alert(1)>", role: "  <script>alert(2)</script>  " },
      { id: "x", name: "  Muse  ", role: "  検証  " }
    ] }),
    "ai-team-5-auto-backup-v1": JSON.stringify({ data: { members: [] } })
  };
  const context = {
    STORAGE_KEY: "ai-team-5-v3",
    AUTO_BACKUP_KEY: "ai-team-5-auto-backup-v1",
    localStorage: { getItem: key => storage[key] ?? null },
    $: id => id === "duplicateMemberResult" ? host : null,
    esc: value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
  };
  vm.runInNewContext(source + "; inspectDuplicateMemberIds();", context);
  assert.match(host.innerHTML, /保存データ形式に問題/);
  assert.match(host.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(host.innerHTML, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
  assert.match(host.innerHTML, /<li>一覧の2番目： Muse（検証）<\/li>/);
  assert.doesNotMatch(host.innerHTML, /<img|<script/i);
});
