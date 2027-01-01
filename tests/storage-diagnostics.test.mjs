import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const sw = await readFile(new URL("../sw.js", import.meta.url), "utf8");

test("read-only storage diagnostics validate the complete saved project snapshot", () => {
  assert.match(html, /const inspectProjectData=\(raw,label\)=>/);
  assert.match(html, /sanitizeProjectSnapshot\(parsed\)/);
  assert.match(html, /詳細検証で問題を検出/);
});

test("storage diagnostics do not include saved answer or prompt contents in the report", () => {
  const start = html.indexOf("function runDataHealthCheck()");
  const end = html.indexOf('\n}', start);
  assert.notEqual(start, -1);
  const diagnostic = html.slice(start, end);
  assert.match(diagnostic, /lastDataHealthReport=/);
  assert.doesNotMatch(diagnostic, /\.answer\b|\.prompt\b|\.question\b/);
});

test("the service worker cache is bumped for the updated app", () => {
  assert.match(sw, /ai-team-5-v57/);
  assert.doesNotMatch(sw, /ai-team-5-v56/);
});
