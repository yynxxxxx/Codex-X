import type { ProviderHeader } from "./providerHeaders";

/**
 * Removes every custom User-Agent row so no provider-level override remains;
 * direct requests then use Codex's native User-Agent and local failover routing
 * forwards the incoming client's User-Agent untouched.
 */
export const PROVIDER_HEADER_NATIVE_PRESET = {
  id: "native_default",
  action: "clear",
  name: "User-Agent",
  label: { zh: "原生默认（不覆盖）", en: "Native default (no override)" },
  description: {
    zh: "移除自定义 User-Agent，直连使用 Codex 原生请求头，路由透传客户端原生请求头",
    en: "Remove custom User-Agent; direct mode uses Codex's native header and routing forwards it",
  },
} as const;

export const PROVIDER_HEADER_PRESETS = [
  {
    id: "claude_code",
    label: { zh: "Claude Code", en: "Claude Code" },
    name: "User-Agent",
    value: "claude-cli/2.1.161 (external, cli)",
  },
  {
    id: "kilo_code",
    label: { zh: "Kilo Code", en: "Kilo Code" },
    name: "User-Agent",
    value: "Kilo-Code/1.0",
  },
] as const;

export type ProviderHeaderLiteralPresetId = typeof PROVIDER_HEADER_PRESETS[number]["id"];
export type ProviderHeaderPresetId =
  | typeof PROVIDER_HEADER_NATIVE_PRESET.id
  | ProviderHeaderLiteralPresetId;

export type ProviderHeaderPresetOption = {
  value: ProviderHeaderPresetId;
  label: string;
  description: string;
};

export type ProviderUserAgentMode =
  | "native_default"
  | ProviderHeaderLiteralPresetId
  | "custom_static"
  | "custom_env"
  | "empty_override"
  | "duplicate";

export type ProviderUserAgentState = {
  mode: ProviderUserAgentMode;
  overridesNative: boolean;
  rowIndices: number[];
  header?: ProviderHeader;
  presetLabel?: { readonly zh: string; readonly en: string };
};

export function isUserAgentHeaderName(name: string): boolean {
  return name.trim().toLowerCase() === "user-agent";
}

export function providerHeaderPresetOptions(lang: "zh" | "en"): ProviderHeaderPresetOption[] {
  return [
    {
      value: PROVIDER_HEADER_NATIVE_PRESET.id,
      label: PROVIDER_HEADER_NATIVE_PRESET.label[lang],
      description: PROVIDER_HEADER_NATIVE_PRESET.description[lang],
    },
    ...PROVIDER_HEADER_PRESETS.map((preset) => ({
      value: preset.id,
      label: preset.label[lang],
      description: preset.value,
    })),
  ];
}

/**
 * Inspects the effective provider-level User-Agent policy represented by `rows`.
 * Pure and side-effect free so editors and controls share one canonical view.
 */
export function inspectProviderUserAgentState(rows: readonly ProviderHeader[]): ProviderUserAgentState {
  const rowIndices: number[] = [];
  for (let index = 0; index < rows.length; index++) {
    if (isUserAgentHeaderName(rows[index].name)) rowIndices.push(index);
  }
  if (rowIndices.length === 0) {
    return { mode: "native_default", overridesNative: false, rowIndices };
  }
  if (rowIndices.length > 1) {
    return { mode: "duplicate", overridesNative: true, rowIndices, header: rows[rowIndices[0]] };
  }
  const header = rows[rowIndices[0]];
  if (header.source === "env") {
    return { mode: "custom_env", overridesNative: true, rowIndices, header };
  }
  if (header.value.trim() === "") {
    return { mode: "empty_override", overridesNative: true, rowIndices, header };
  }
  const matched = PROVIDER_HEADER_PRESETS.find((preset) => preset.value === header.value);
  if (matched) {
    return {
      mode: matched.id,
      overridesNative: true,
      rowIndices,
      header,
      presetLabel: matched.label,
    };
  }
  return { mode: "custom_static", overridesNative: true, rowIndices, header };
}

/**
 * Removes all User-Agent rows (static, env, case/whitespace variants and duplicates)
 * while preserving every other header row and unfinished draft by reference.
 */
export function clearProviderUserAgentHeaders(rows: readonly ProviderHeader[]): ProviderHeader[] {
  return rows.filter((row) => !isUserAgentHeaderName(row.name));
}

/**
 * Unknown IDs are a no-op. A literal preset sets one UA row and preserves drafts;
 * `native_default` removes all UA rows while preserving every other header.
 */
export function applyProviderHeaderPreset(rows: readonly ProviderHeader[], id: string): ProviderHeader[] {
  if (id === PROVIDER_HEADER_NATIVE_PRESET.id) {
    return clearProviderUserAgentHeaders(rows);
  }
  const preset = PROVIDER_HEADER_PRESETS.find((entry) => entry.id === id);
  if (!preset) return [...rows];

  let index = rows.findIndex((row) => isUserAgentHeaderName(row.name));
  if (index < 0) index = rows.findIndex((row) => !row.name.trim() && row.value === "");
  const header: ProviderHeader = { name: preset.name, value: preset.value, source: "static" };
  if (index < 0) return [...rows, header];
  return rows.map((row, position) => position === index ? { ...row, ...header } : row);
}

/** Literal examples describe the named header's purpose; environment rows use their own hint. */
export function providerHeaderValuePlaceholder(name: string, lang: "zh" | "en"): string {
  switch (name.trim().toLowerCase()) {
    case "user-agent":
      return lang === "zh" ? "例如 claude-cli/2.1.161 (external, cli)" : "e.g. claude-cli/2.1.161 (external, cli)";
    case "http-referer":
      return lang === "zh" ? "例如 https://your-app.example" : "e.g. https://your-app.example";
    case "x-title":
    case "x-openrouter-title":
      return lang === "zh" ? "例如 你的应用名称" : "e.g. Your app name";
    case "authorization":
      return lang === "zh" ? "例如 Bearer <访问令牌>" : "e.g. Bearer <access token>";
    case "x-api-key":
    case "x-goog-api-key":
      return lang === "zh" ? "例如 供应商提供的 API Key" : "e.g. API key from your provider";
    default:
      return lang === "zh" ? "填写该请求头的值" : "Enter this header's value";
  }
}
