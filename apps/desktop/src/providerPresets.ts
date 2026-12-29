import type { ProviderPresetChoice } from "./components/ProviderPresetPicker";
import type { ProviderModelMapping, SavedProvider } from "./types";

export type ProviderPresetVariant = {
  id: string;
  label: string;
  labelEn: string;
  providerName: string;
  baseUrl: string;
  upstreamApi?: "responses" | "chat_completions" | "anthropic_messages" | "gemini";
  models: readonly ProviderModelMapping[];
  note: string;
  noteEn: string;
  actionLabel?: string;
  actionLabelEn?: string;
  actionUrl?: string;
};

export type ProviderPreset = ProviderPresetChoice & {
  variants: readonly ProviderPresetVariant[];
  sources?: readonly string[];
};

const model = (id: string, displayName: string, contextWindow: number | null): ProviderModelMapping => ({ model: id, displayName, contextWindow });
const deepseekModels = [model("deepseek-v4-flash", "DeepSeek V4 Flash", 1048576), model("deepseek-v4-pro", "DeepSeek V4 Pro", 1048576)];
const minimaxModels = [model("MiniMax-M4", "MiniMax M4", 1000000), model("MiniMax-M3", "MiniMax M3", 1000000), model("MiniMax-M2.7", "MiniMax M2.7", 204800)];
const mimoModels = [model("mimo-v2.5-pro", "MiMo V2.5 Pro", 1048576), model("mimo-v2.5", "MiMo V2.5", 1048576)];
const codecatGptModels = [
  model("gpt-6.3-astra", "GPT-6.3 Astra", null),
  model("gpt-6.2-astra", "GPT-6.2 Astra", null),
  model("gpt-6.2-sol", "GPT-6.2 Sol", null),
];
const codecatClaudeModels = [
  model("claude-opus-5-6", "Claude Opus 5.6", null),
  model("claude-sonnet-5-6", "Claude Sonnet 5.6", null),
  model("claude-opus-5-5", "Claude Opus 5.5", null),
];
const eightyEightApiModels = [
  model("gpt-6-sol", "GPT-6 Sol", null),
  model("claude-sonnet-5-5", "Claude Sonnet 5.5", null),
  model("deepseek-v4.1-flash", "DeepSeek V4.1 Flash", null),
];
const patewayModels = [
  model("gpt-6.3-astra", "GPT-6.3 Astra", null),
  model("gpt-6.2-astra", "GPT-6.2 Astra", null),
  model("gpt-6.2-sol", "GPT-6.2 Sol", null),
  model("claude-opus-5-6", "Claude Opus 5.6", null),
  model("claude-sonnet-5-6", "Claude Sonnet 5.6", null),
];

// Reviewed against vendor documentation on 2026-09-09. Only native Responses
// endpoints belong here; Chat/Anthropic-only plans need a separate adapter.
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  { id: "custom", name: "自定义配置", nameEn: "Custom", brand: "custom", subtitle: "自行填写 API 配置", subtitleEn: "Your own API settings", variants: [] },
  { id: "official", name: "OpenAI Official", brand: "openai", subtitle: "ChatGPT 账号登录", subtitleEn: "Sign in with ChatGPT", variants: [] },
  {
    id: "deepseek", name: "DeepSeek", brand: "deepseek", subtitle: "V4 Flash / Pro",
    variants: [{ id: "default", label: "开放平台", labelEn: "API platform", providerName: "DeepSeek", baseUrl: "https://api.deepseek.com", models: deepseekModels,
      note: "使用 DeepSeek 开放平台的 API Key。", noteEn: "Use an API key from the DeepSeek platform." }],
    sources: ["https://api-docs.deepseek.com/quick_start/agent_integrations/codex"],
  },
  {
    id: "minimax", name: "MiniMax", brand: "minimax", subtitle: "M4 / M3 / M2.7 · 国内与国际", subtitleEn: "M4 / M3 / M2.7 · China & global",
    variants: [
      { id: "cn", label: "国内", labelEn: "China", providerName: "MiniMax 国内", baseUrl: "https://api.minimax.cn/v1", models: minimaxModels,
        note: "使用 MiniMax 国内平台的 API Key；请确认账号已开通所选模型。", noteEn: "Use a MiniMax China API key with access to the selected model." },
      { id: "global", label: "国际", labelEn: "Global", providerName: "MiniMax 国际", baseUrl: "https://api.minimax.io/v1", models: minimaxModels,
        note: "使用 MiniMax 国际平台的 API Key；请确认账号已开通所选模型。", noteEn: "Use a MiniMax global API key with access to the selected model." },
    ],
    sources: ["https://platform.minimaxi.com/docs/token-plan/codex", "https://platform.minimax.io/docs/token-plan/codex", "https://platform.minimax.io/docs/api-reference/responses-create"],
  },
  {
    id: "mimo", name: "小米 MiMo", nameEn: "Xiaomi MiMo", brand: "mimo", subtitle: "V2.5 Pro / V2.5",
    variants: [
      { id: "api", label: "按量付费", labelEn: "Pay as you go", providerName: "小米 MiMo", baseUrl: "https://api.xiaomimimo.com/v1", models: mimoModels,
        note: "使用按量付费的 sk- 开头 API Key。", noteEn: "Use a pay-as-you-go API key beginning with sk-." },
      { id: "token-plan", label: "Token Plan 套餐", labelEn: "Token Plan", providerName: "小米 MiMo Token Plan", baseUrl: "https://token-plan-cn.xiaomimimo.com/v1", models: mimoModels,
        note: "使用 Token Plan 套餐的 tp- 开头 API Key，套餐与按量付费地址不同。", noteEn: "Use a Token Plan key beginning with tp-. This plan has its own API endpoint." },
    ],
    sources: ["https://mimo.mi.com/docs/zh-CN/tokenplan/integration/codex-configuration"],
  },
  {
    id: "kimi", name: "Kimi", brand: "kimi", subtitle: "K3 · 开放平台", subtitleEn: "K3 · API platform",
    variants: [{ id: "default", label: "开放平台", labelEn: "API platform", providerName: "Kimi", baseUrl: "https://api.moonshot.cn/v1", models: [model("kimi-k3", "Kimi K3", 1048576)],
      note: "使用 Kimi 开放平台的 API Key，不适用于 Kimi Code 订阅密钥。", noteEn: "Use a Kimi API platform key. Kimi Code subscription keys use a different service." }],
    sources: ["https://platform.kimi.com/docs/guide/codex-kimi", "https://platform.kimi.com/docs/api/responses"],
  },
  {
    id: "glm", name: "智谱 GLM", nameEn: "Zhipu GLM", brand: "glm", subtitle: "GLM Coding Plan",
    variants: [{ id: "cn", label: "Coding Plan", labelEn: "Coding Plan", providerName: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/v1", models: [model("glm-5.3", "GLM-5.3", 1048576), model("glm-5-turbo", "GLM-5 Turbo", 204800)],
      note: "使用对应 GLM Coding Plan 套餐的 API Key；团队套餐请使用团队密钥。", noteEn: "Use the API key for your GLM Coding Plan. Team plans require their team key." }],
    sources: ["https://docs.bigmodel.cn/cn/coding-plan/tool/codex"],
  },
  {
    id: "qwen", name: "阿里千问", nameEn: "Alibaba Qwen", brand: "qwen", subtitle: "Qwen3.8 Max / Flash",
    variants: [{ id: "beijing", label: "北京地域", labelEn: "Beijing region", providerName: "阿里千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", models: [model("qwen3.8-max", "Qwen3.8 Max", null), model("qwen3.8-flash", "Qwen3.8 Flash", null)],
      note: "使用阿里云百炼北京地域的普通 API Key，不适用于 Coding Plan 专属密钥。", noteEn: "Use a regular Model Studio API key for Beijing. Coding Plan keys use a different endpoint." }],
    sources: ["https://help.aliyun.com/zh/model-studio/compatibility-with-openai-responses-api"],
  },
];

export const SPONSORED_PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "codecat",
    name: "Codecat AI",
    brand: "codecat",
    iconSrc: "/provider-logos/codecat.png",
    subtitle: "多模型 API · 专享额度",
    subtitleEn: "Multi-model API relay",
    variants: [
      {
        id: "default",
        label: "OpenAI / Codex (Responses)",
        labelEn: "OpenAI / Codex (Responses)",
        providerName: "Codecat AI",
        baseUrl: "https://api.codecat.fun/v1",
        upstreamApi: "responses",
        models: codecatGptModels,
        note: "一站式多模型平台，满血不降智，注册最高可领 ¥6。API 专属域名，调用不依赖官网可用性。",
        noteEn: "One-stop multi-model API platform — full-strength models, up to ¥6 signup bonus. Dedicated API endpoint independent of website availability.",
        actionLabel: "获取 API Key",
        actionLabelEn: "Get API Key",
        actionUrl: "https://codecat.fun/register?aff=CODEXXAPP",
      },
      {
        id: "claude",
        label: "Claude (Messages)",
        labelEn: "Claude (Messages)",
        providerName: "Codecat AI (Claude)",
        baseUrl: "https://api.codecat.fun/v1",
        upstreamApi: "anthropic_messages",
        models: codecatClaudeModels,
        note: "一站式多模型平台，满血不降智，注册最高可领 ¥6。使用 Claude Messages 协议时需在设置中开启本地路由转换。",
        noteEn: "One-stop multi-model API platform — full-strength models, up to ¥6 signup bonus. Enable the local router in Settings for Claude Messages.",
        actionLabel: "获取 API Key",
        actionLabelEn: "Get API Key",
        actionUrl: "https://codecat.fun/register?aff=CODEXXAPP",
      },
    ],
    sources: ["https://codecat.fun/register?aff=CODEXXAPP"],
  },
  {
    id: "88api",
    name: "88API",
    nameEn: "88API",
    brand: "88api",
    iconSrc: "/provider-logos/88api.png",
    subtitle: "一站式多模型 API",
    subtitleEn: "One-stop multi-model API",
    variants: [
      {
        id: "default",
        label: "OpenAI 兼容 (Chat Completions)",
        labelEn: "OpenAI Compatible (Chat Completions)",
        providerName: "88API Token聚合平台",
        baseUrl: "https://api.88api.net/v1",
        upstreamApi: "chat_completions",
        models: eightyEightApiModels,
        note: "88API Token聚合平台 — 一站式多模型 API，统一接口接入文本、图片、语音和视频模型。",
        noteEn: "88API Token Aggregator — One-stop multi-model API unifying text, image, audio, and video models.",
        actionLabel: "获取 API Key",
        actionLabelEn: "Get API Key",
        actionUrl: "https://88api.net/sign-up?aff=beDp",
      },
    ],
    sources: ["https://88api.net/sign-up?aff=beDp"],
  },
  {
    id: "pateway",
    name: "PatewayAI",
    nameEn: "PatewayAI",
    brand: "pateway",
    iconSrc: "/provider-logos/pateway.png",
    subtitle: "官方渠道 · 默认 / 经济模式",
    subtitleEn: "Official channels · Default / Economy",
    variants: [
      {
        id: "default",
        label: "OpenAI / Codex (Responses)",
        labelEn: "OpenAI / Codex (Responses)",
        providerName: "PatewayAI",
        baseUrl: "https://api.pateway.ai/v1",
        upstreamApi: "responses",
        models: patewayModels,
        note: "官方高质量渠道，绝无稀释伪造，支持默认与经济模式（经济模式低至 0.5 折），注册即赠 $1 试用额度。",
        noteEn: "Official high-quality channels with transparent billing, default and economy modes (up to 95% off), plus $1 trial credits on signup.",
        actionLabel: "获取 API Key",
        actionLabelEn: "Get API Key",
        actionUrl: "https://pateway.ai/?ch=xnyxzo",
      },
    ],
    sources: ["https://pateway.ai/?ch=xnyxzo"],
  },
];

export type RemoteSponsoredPresetsCatalog = {
  schemaVersion: number;
  updatedAt?: string;
  presets: readonly ProviderPreset[];
};

const VALID_UPSTREAM_APIS = new Set(["responses", "chat_completions", "anthropic_messages", "gemini"]);

function isSafeHttpsUrl(value?: string | null): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  return /^https:\/\/[^\s]+$/i.test(trimmed);
}

function isSafeIconSrc(value?: string | null): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  return /^\/provider-logos\/[A-Za-z0-9_-]+\.png$/.test(trimmed)
    || /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed);
}

export function sanitizeSponsoredPresets(raw: unknown): ProviderPreset[] | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as { schemaVersion?: unknown; presets?: unknown };
  if (record.schemaVersion !== 1 || !Array.isArray(record.presets)) return null;
  const reservedIds = new Set([...PROVIDER_PRESETS.map((preset) => preset.id), "openai"]);
  const seenIds = new Set<string>();
  const cleaned: ProviderPreset[] = [];
  for (const item of record.presets) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<ProviderPreset>;
    const id = typeof candidate.id === "string" ? candidate.id.trim() : "";
    const name = typeof candidate.name === "string" ? candidate.name.trim() : "";
    const brand = typeof candidate.brand === "string" ? candidate.brand.trim() : id;
    if (!id || !name || !brand || reservedIds.has(id) || seenIds.has(id) || !Array.isArray(candidate.variants)) continue;
    const variants: ProviderPresetVariant[] = [];
    for (const rawVariant of candidate.variants) {
      if (!rawVariant || typeof rawVariant !== "object") continue;
      const v = rawVariant as Partial<ProviderPresetVariant>;
      const variantId = typeof v.id === "string" ? v.id.trim() : "";
      const label = typeof v.label === "string" ? v.label.trim() : "";
      const providerName = typeof v.providerName === "string" ? v.providerName.trim() : "";
      const note = typeof v.note === "string" ? v.note.trim() : "";
      const upstreamApi = typeof v.upstreamApi === "string" && VALID_UPSTREAM_APIS.has(v.upstreamApi)
        ? v.upstreamApi
        : "responses";
      if (!variantId || !label || !providerName || !note || !isSafeHttpsUrl(v.baseUrl) || !Array.isArray(v.models)) continue;
      const models: ProviderModelMapping[] = [];
      for (const rawModel of v.models) {
        if (!rawModel || typeof rawModel !== "object") continue;
        const m = rawModel as Partial<ProviderModelMapping>;
        const modelId = typeof m.model === "string" ? m.model.trim() : "";
        if (!modelId) continue;
        models.push({
          model: modelId,
          displayName: typeof m.displayName === "string" && m.displayName.trim() ? m.displayName.trim() : modelId,
          contextWindow: typeof m.contextWindow === "number" && Number.isFinite(m.contextWindow) ? m.contextWindow : null,
        });
      }
      if (!models.length) continue;
      const actionUrl = isSafeHttpsUrl(v.actionUrl) ? v.actionUrl.trim() : undefined;
      const actionLabel = actionUrl && typeof v.actionLabel === "string" && v.actionLabel.trim() ? v.actionLabel.trim() : undefined;
      const actionLabelEn = actionLabel
        ? (typeof v.actionLabelEn === "string" && v.actionLabelEn.trim() ? v.actionLabelEn.trim() : actionLabel)
        : undefined;
      variants.push({
        id: variantId,
        label,
        labelEn: typeof v.labelEn === "string" && v.labelEn.trim() ? v.labelEn.trim() : label,
        providerName,
        baseUrl: v.baseUrl.trim(),
        upstreamApi,
        models,
        note,
        noteEn: typeof v.noteEn === "string" && v.noteEn.trim() ? v.noteEn.trim() : note,
        ...(actionLabel ? { actionLabel, actionLabelEn, actionUrl } : {}),
      });
    }
    if (!variants.length) continue;
    seenIds.add(id);
    cleaned.push({
      id,
      name,
      ...(typeof candidate.nameEn === "string" && candidate.nameEn.trim() ? { nameEn: candidate.nameEn.trim() } : {}),
      brand,
      ...(isSafeIconSrc(candidate.iconSrc) ? { iconSrc: candidate.iconSrc.trim() } : {}),
      ...(typeof candidate.subtitle === "string" && candidate.subtitle.trim() ? { subtitle: candidate.subtitle.trim() } : {}),
      ...(typeof candidate.subtitleEn === "string" && candidate.subtitleEn.trim() ? { subtitleEn: candidate.subtitleEn.trim() } : {}),
      variants,
      ...(Array.isArray(candidate.sources) ? { sources: candidate.sources.filter((url): url is string => isSafeHttpsUrl(url)) } : {}),
    });
  }
  return cleaned;
}

export const ALL_PROVIDER_PRESETS: readonly ProviderPreset[] = [
  ...PROVIDER_PRESETS,
  ...SPONSORED_PROVIDER_PRESETS,
];

export function getProviderPreset(
  id: string,
  sponsoredPresets: readonly ProviderPreset[] = SPONSORED_PROVIDER_PRESETS,
): ProviderPreset | undefined {
  return PROVIDER_PRESETS.find((preset) => preset.id === id)
    ?? sponsoredPresets.find((preset) => preset.id === id);
}

export function getProviderPresetVariant(
  presetId: string,
  variantId: string,
  sponsoredPresets: readonly ProviderPreset[] = SPONSORED_PROVIDER_PRESETS,
): ProviderPresetVariant | undefined {
  const preset = getProviderPreset(presetId, sponsoredPresets);
  return preset?.variants.find((variant) => variant.id === variantId) ?? preset?.variants[0];
}

export function createPresetProvider(
  presetId: string,
  variantId: string,
  inheritedToml = "",
  sponsoredPresets: readonly ProviderPreset[] = SPONSORED_PROVIDER_PRESETS,
): SavedProvider | null {
  const variant = getProviderPresetVariant(presetId, variantId, sponsoredPresets);
  if (!variant) return null;
  return {
    id: `${presetId}-${variant.id}`,
    providerName: variant.providerName,
    baseUrl: variant.baseUrl,
    model: variant.models[0].model,
    apiKey: "",
    tomlConfig: inheritedToml,
    wireApi: "responses",
    upstreamApi: variant.upstreamApi ?? "responses",
    requiresOpenaiAuth: false,
    modelMappings: variant.models.map((entry) => ({ ...entry })),
  };
}
