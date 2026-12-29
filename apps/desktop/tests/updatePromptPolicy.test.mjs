import assert from "node:assert/strict";
import test from "node:test";
import { normalizeReleaseVersion, shouldAutoOpenUpdatePrompt } from "../src/updatePromptPolicy.ts";

test("normalizeReleaseVersion strips leading v prefix and whitespace", () => {
  assert.equal(normalizeReleaseVersion(" v0.3.40 "), "0.3.40");
  assert.equal(normalizeReleaseVersion("V0.3.40"), "0.3.40");
  assert.equal(normalizeReleaseVersion("0.3.40"), "0.3.40");
  assert.equal(normalizeReleaseVersion(null), "");
});

test("shouldAutoOpenUpdatePrompt opens for new versions and respects skipped version", () => {
  assert.equal(shouldAutoOpenUpdatePrompt({ latestVersion: "v0.3.40", skippedVersion: "" }), true);
  assert.equal(shouldAutoOpenUpdatePrompt({ latestVersion: "v0.3.40", skippedVersion: "0.3.40" }), false);
  assert.equal(shouldAutoOpenUpdatePrompt({ latestVersion: "0.3.40", skippedVersion: "v0.3.40" }), false);
  assert.equal(shouldAutoOpenUpdatePrompt({ latestVersion: "v0.3.41", skippedVersion: "0.3.40" }), true);
});

test("shouldAutoOpenUpdatePrompt defers while another blocking modal is open", () => {
  assert.equal(shouldAutoOpenUpdatePrompt({ latestVersion: "v0.3.40", skippedVersion: "", modalBusy: true }), false);
  assert.equal(shouldAutoOpenUpdatePrompt({ latestVersion: "", skippedVersion: "", modalBusy: false }), false);
});
