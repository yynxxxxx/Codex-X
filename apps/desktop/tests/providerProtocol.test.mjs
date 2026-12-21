import assert from "node:assert/strict";
import test from "node:test";
import { providerUpstreamApi, providerRequiresConversion } from "../src/providerProtocol.ts";

test("all upstream choices are retained independently of the native wire API", () => {
  for (const upstreamApi of ["responses", "chat_completions", "anthropic_messages", "gemini"]) {
    assert.equal(providerUpstreamApi({ upstreamApi, wireApi: "responses" }), upstreamApi);
    assert.equal(providerRequiresConversion({ upstreamApi, wireApi: "responses" }), upstreamApi !== "responses");
  }
});

test("legacy chat and protocol aliases remain editable", () => {
  assert.equal(providerUpstreamApi({ wireApi: "chat" }), "chat_completions");
  assert.equal(providerUpstreamApi({ wireApi: "chat_completions" }), "chat_completions");
  assert.equal(providerUpstreamApi({ upstreamApi: "openai_chat" }), "chat_completions");
  assert.equal(providerUpstreamApi({ upstreamApi: "anthropic" }), "anthropic_messages");
  assert.equal(providerUpstreamApi({ upstreamApi: "gemini_native" }), "gemini");
});

test("an explicit native selection clears a legacy chat choice", () => {
  assert.equal(providerUpstreamApi({ wireApi: "chat", upstreamApi: "responses" }), "responses");
  assert.equal(providerRequiresConversion({ wireApi: "responses", upstreamApi: null }), false);
});

test("unknown metadata is retained so saving cannot silently switch protocols", () => {
  assert.equal(providerUpstreamApi({ upstreamApi: "unsupported", wireApi: "responses" }), "unsupported");
  assert.equal(providerUpstreamApi({ wireApi: "unknown_native" }), "unknown_native");
});

// Mirrors UpstreamApi::from_provider in the Rust backend, which routing,
// connection tests and cc-switch import all accept. Returning an alias
// unchanged shows "unsupported protocol" in the editor, misclassifies
// openai_responses as needing conversion, and saving sends a value the
// provider store rejects as non-canonical.
const PROTOCOL_GROUPS = {
  responses: ["responses", "openai_responses"],
  chat_completions: ["chat", "chat_completions", "openai_chat", "chat-completions"],
  anthropic_messages: ["anthropic", "anthropic_messages", "anthropic-messages", "messages", "claude"],
  gemini: ["gemini", "gemini_native", "generate_content"],
};

test("every backend name canonicalizes from either side, in either pairing", () => {
  for (const [canonical, names] of Object.entries(PROTOCOL_GROUPS)) {
    const conversion = canonical !== "responses";
    for (const name of names) {
      // Standard <-> alias and alias <-> alias pairings must agree: the
      // explicit upstream choice wins, but both sides name one protocol.
      const pairings = [
        { upstreamApi: name },
        { wireApi: name },
        { upstreamApi: name, wireApi: canonical },
        { upstreamApi: canonical, wireApi: name },
        ...names.flatMap((other) => [
          { upstreamApi: name, wireApi: other },
          { upstreamApi: other, wireApi: name },
        ]),
        // Case and surrounding whitespace follow the backend definition
        // (trim, then case-insensitive match) on both sides.
        { upstreamApi: ` \t${name.toUpperCase()}\n` },
        { wireApi: ` \t${name.toUpperCase()}\n` },
        // A blank explicit choice falls back to the legacy name, as in
        // UpstreamApi::from_provider.
        { upstreamApi: "  ", wireApi: name },
        { upstreamApi: null, wireApi: name },
      ];
      for (const provider of pairings) {
        assert.equal(providerUpstreamApi(provider), canonical, JSON.stringify(provider));
        assert.equal(providerRequiresConversion(provider), conversion, JSON.stringify(provider));
      }
    }
  }
});

test("different protocols are never merged and still require conversion", () => {
  for (const [canonical, names] of Object.entries(PROTOCOL_GROUPS)) {
    for (const [otherCanonical, otherNames] of Object.entries(PROTOCOL_GROUPS)) {
      if (otherCanonical === canonical) continue;
      for (const name of names) {
        for (const other of otherNames) {
          const provider = { upstreamApi: name, wireApi: other };
          assert.equal(providerUpstreamApi(provider), canonical, JSON.stringify(provider));
          assert.equal(
            providerRequiresConversion(provider),
            canonical !== "responses",
            JSON.stringify(provider),
          );
        }
      }
    }
  }
});

test("unknown protocols are retained verbatim and never read as native", () => {
  const unknowns = [
    "unknown_native",
    "Unknown_Native",
    "responses2",
    "chat_completion",
    "message",
    "gemini-native",
    "official",
    "constructor",
    "toString",
    "__proto__",
  ];
  for (const unknown of unknowns) {
    // Both sides trim surrounding whitespace but keep the original name, so
    // the editor stays visibly unsupported and saving cannot silently switch
    // protocols; an unknown name is never the same as Responses, even when
    // both sides carry it.
    for (const provider of [
      { upstreamApi: ` ${unknown} ` },
      { wireApi: ` ${unknown} ` },
      { upstreamApi: unknown, wireApi: unknown },
      { upstreamApi: unknown, wireApi: "responses" },
    ]) {
      if (unknown === "official" && !provider.upstreamApi) continue;
      assert.equal(providerUpstreamApi(provider), unknown, JSON.stringify(provider));
      assert.equal(providerRequiresConversion(provider), true, JSON.stringify(provider));
    }
  }
  // Only the exact legacy "official" marker (after trimming) and a missing
  // legacy name are native; the backend rejects other casings, so they stay
  // visibly unsupported instead of displaying as Responses.
  for (const wireApi of ["", "official", " official "]) {
    assert.equal(providerUpstreamApi({ wireApi }), "responses", JSON.stringify(wireApi));
    assert.equal(providerRequiresConversion({ wireApi }), false, JSON.stringify(wireApi));
  }
  for (const wireApi of [" Official ", "OFFICIAL"]) {
    assert.equal(providerUpstreamApi({ wireApi }), wireApi.trim(), JSON.stringify(wireApi));
    assert.equal(providerRequiresConversion({ wireApi }), true, JSON.stringify(wireApi));
  }
});

test("classifying a provider does not rewrite it or its auth settings", () => {
  const provider = {
    upstreamApi: " claude ",
    wireApi: "chat",
    apiKey: "fixture-key",
    tomlConfig: "env_key = 'FIXTURE_ENV_KEY'\nauth = { command = 'fixture-command' }\n",
  };
  const before = { ...provider };
  assert.equal(providerUpstreamApi(provider), "anthropic_messages");
  assert.equal(providerRequiresConversion(provider), true);
  assert.deepEqual(provider, before);
});
