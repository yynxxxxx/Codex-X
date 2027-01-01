import assert from "node:assert/strict";
import test from "node:test";
import { MAX_AUTH_IMPORT_BYTES, MAX_BATCH_IMPORT_BYTES, MAX_BATCH_IMPORT_ITEMS, extractBatchOfficialAuthCandidates, parseOfficialAuthImport, readOfficialAuthImport } from "../src/officialAuthImport.ts";

const encoded = text => new TextEncoder().encode(text);
const auth = { auth_mode: "chatgpt", tokens: { access_token: "fixture-access", refresh_token: "fixture-refresh", account_id: "fixture-account" }, last_refresh: "2026-10-16", extra: { preserve: true } };

test("reads a standard auth file into a draft while preserving unknown fields", async () => {
  const original = JSON.stringify(auth, null, 2);
  const bytes = encoded(original);
  const result = await readOfficialAuthImport({ size: bytes.length, arrayBuffer: async () => bytes.buffer });
  assert.equal(result, original);
  assert.deepEqual(JSON.parse(result), auth);
});
test("accepts UTF-8 BOM and a standard OpenAI API key auth file", () => {
  assert.deepEqual(JSON.parse(parseOfficialAuthImport(encoded("\uFEFF" + JSON.stringify(auth)))), auth);
  assert.deepEqual(JSON.parse(parseOfficialAuthImport(encoded('{"OPENAI_API_KEY":"fixture-key"}'))), { OPENAI_API_KEY: "fixture-key" });
});
test("rejects oversized files before reading their contents", async () => {
  let reads = 0;
  await assert.rejects(readOfficialAuthImport({ size: MAX_AUTH_IMPORT_BYTES + 1, arrayBuffer: async () => { reads++; return new ArrayBuffer(0); } }), { code: "too_large" });
  assert.equal(reads, 0);
});
test("rejects invalid UTF-8 and JSON without echoing credential text", () => {
  assert.throws(() => parseOfficialAuthImport(new Uint8Array([0xff, 0xfe])), { code: "invalid_text" });
  assert.throws(() => parseOfficialAuthImport(encoded('{"tokens":"private-fixture-token')), error => error.code === "invalid_json" && !error.message.includes("private-fixture-token"));
});
test("does not treat arrays, third party configurations, or arbitrary JSON as official auth", () => {
  for (const value of [[], [auth], null, "x", {}, { accounts: [auth] }, { tokens: {} }, { OPENAI_API_KEY: " " }, { ...auth, base_url: "https://fixture.invalid/v1" }]) {
    assert.throws(() => parseOfficialAuthImport(encoded(JSON.stringify(value))), { code: "unsupported_shape" });
  }
});
test("checks actual decoded byte size even when a file supplies an inaccurate size", async () => {
  const bytes = new Uint8Array(MAX_AUTH_IMPORT_BYTES + 1);
  await assert.rejects(readOfficialAuthImport({ size: 1, arrayBuffer: async () => bytes.buffer }), { code: "too_large" });
});

test("batch import refuses malformed JSON with a coded error, not a raw SyntaxError", () => {
  assert.throws(() => extractBatchOfficialAuthCandidates('{"tokens":"private-fixture-token'), error => error.code === "invalid_json" && !error.message.includes("private-fixture-token"));
});
test("batch import enforces the native item and byte bounds before preview", () => {
  const many = JSON.stringify(Array.from({ length: MAX_BATCH_IMPORT_ITEMS + 1 }, () => auth));
  assert.throws(() => extractBatchOfficialAuthCandidates(many), { code: "too_many_items" });
  const oversized = JSON.stringify([{ ...auth, pad: "x".repeat(MAX_BATCH_IMPORT_BYTES) }]);
  assert.throws(() => extractBatchOfficialAuthCandidates(oversized), { code: "too_large" });
  assert.equal(extractBatchOfficialAuthCandidates(JSON.stringify([auth, auth])).length, 2);
});
test("batch modal checks aggregate bytes while collecting and clears a stale preview on refusal", async () => {
  const { readFile } = await import("node:fs/promises");
  const modal = await readFile(new URL("../src/components/BatchOfficialImportModal.tsx", import.meta.url), "utf8");
  const collect = modal.slice(modal.indexOf("const handleFilesSelected"), modal.indexOf("const handleParsePaste"));
  // The running total is checked inside the file loop body itself, not
  // merely somewhere before preview runs: moving it after the loop (so
  // every file is read and held first) must fail this test.
  const loopStart = collect.indexOf("for (const file of Array.from(files))");
  assert.ok(loopStart > -1);
  let depth = 0, loopEnd = -1;
  for (let i = collect.indexOf("{", loopStart); i < collect.length; i++) {
    if (collect[i] === "{") depth++;
    else if (collect[i] === "}" && --depth === 0) { loopEnd = i; break; }
  }
  assert.ok(loopEnd > loopStart);
  const loopBody = collect.slice(loopStart, loopEnd);
  assert.ok(loopBody.includes("collectedBytes > MAX_BATCH_IMPORT_BYTES"));
  // Each refusal handler drops the earlier candidates/preview on its own;
  // the resetAll() cleanup elsewhere must not satisfy either assertion.
  const paste = modal.slice(modal.indexOf("const handleParsePaste"), modal.indexOf("const updateCandidateName"));
  for (const handler of [collect, paste]) {
    assert.match(handler, /catch \(err\) \{\s*(?:\/\/[^\n]*\n\s*)*setCandidates\(\[\]\);\s*\n\s*setPreview\(null\);/);
  }
});
