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

test("every alias the backend accepts canonicalizes to a selectable protocol", () => {
  // Mirrors UpstreamApi::from_provider in the Rust backend, which routing,
  // connection tests and cc-switch import all accept. Returning an alias
  // unchanged shows "unsupported protocol" in the editor, misclassifies
  // openai_responses as needing conversion, and saving sends a value the
  // provider store rejects as non-canonical.
  const aliases = {
    openai_responses: "responses",
    chat: "chat_completions",
    "chat-completions": "chat_completions",
    "anthropic-messages": "anthropic_messages",
    messages: "anthropic_messages",
    claude: "anthropic_messages",
    generate_content: "gemini",
  };
  for (const [alias, canonical] of Object.entries(aliases)) {
    assert.equal(providerUpstreamApi({ upstreamApi: alias }), canonical, alias);
    assert.equal(providerRequiresConversion({ upstreamApi: alias }), canonical !== "responses", alias);
  }
});

test("legacy wire API names match case-insensitively like the backend", () => {
  assert.equal(providerUpstreamApi({ wireApi: "Chat" }), "chat_completions");
  assert.equal(providerUpstreamApi({ wireApi: "CHAT_COMPLETIONS" }), "chat_completions");
  assert.equal(providerUpstreamApi({ wireApi: "Responses" }), "responses");
  assert.equal(providerUpstreamApi({ wireApi: "Official" }), "responses");
  assert.equal(providerRequiresConversion({ wireApi: "Responses" }), false);
});
