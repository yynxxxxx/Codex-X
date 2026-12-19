export type UpstreamApi = "responses" | "chat_completions" | "anthropic_messages" | "gemini";

// Every alias the backend accepts in UpstreamApi::from_provider (routing,
// connection tests and cc-switch import), mapped to the canonical value the
// editor can select and the provider store accepts. Returning an alias
// unchanged would show it as an unsupported protocol, misclassify
// openai_responses as needing conversion, and fail on save.
const UPSTREAM_API_ALIASES: Record<string, UpstreamApi> = {
  responses: "responses",
  openai_responses: "responses",
  chat: "chat_completions",
  chat_completions: "chat_completions",
  openai_chat: "chat_completions",
  "chat-completions": "chat_completions",
  anthropic: "anthropic_messages",
  anthropic_messages: "anthropic_messages",
  "anthropic-messages": "anthropic_messages",
  messages: "anthropic_messages",
  claude: "anthropic_messages",
  gemini: "gemini",
  gemini_native: "gemini",
  generate_content: "gemini",
};

function canonicalUpstreamApi(value: string): UpstreamApi | undefined {
  return Object.prototype.hasOwnProperty.call(UPSTREAM_API_ALIASES, value)
    ? UPSTREAM_API_ALIASES[value]
    : undefined;
}

export function providerUpstreamApi(provider: { upstreamApi?: string | null; wireApi?: string }): string {
  // Both sides trim and match case-insensitively, like the backend. An
  // unknown name is retained verbatim (not lower-cased) on either side, so
  // the editor stays visibly unsupported and the stored name is not rewritten
  // merely by classifying the provider.
  const configured = provider.upstreamApi?.trim();
  if (configured) return canonicalUpstreamApi(configured.toLowerCase()) ?? configured;
  const legacy = provider.wireApi?.trim();
  // Only the exact legacy "official" marker is native; the backend rejects
  // other casings, so they must stay visibly unsupported.
  if (!legacy || legacy === "official") return "responses";
  return canonicalUpstreamApi(legacy.toLowerCase()) ?? legacy;
}

export function providerRequiresConversion(provider: { upstreamApi?: string | null; wireApi?: string }): boolean {
  return providerUpstreamApi(provider) !== "responses";
}
