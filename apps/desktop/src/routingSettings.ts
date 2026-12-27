// Parameter ranges and save/reset semantics adapted from CC Switch (MIT).
// Copyright (c) 2025 Jason Young. See THIRD_PARTY_NOTICES.md.
export const routingFields = [
  {
    key: "maxRetries",
    min: 0,
    max: 10,
    value: 3,
    group: "retry",
    unitZh: "次",
    unitEn: "retries",
    zh: "最大重试次数",
    en: "Maximum retries",
    hintZh: "失败后最多再尝试几家备用供应商，0 表示不切换。",
    hintEn: "Additional backups to try after a failure. 0 disables retries.",
  },
  {
    key: "circuitFailureThreshold",
    min: 1,
    max: 20,
    value: 4,
    group: "retry",
    unitZh: "次",
    unitEn: "fails",
    zh: "熔断失败阈值",
    en: "Failure threshold",
    hintZh: "连续失败达到此次数后触发熔断，进入冷却跳过。",
    hintEn: "Trip the circuit breaker after this many consecutive failures.",
  },
  {
    key: "streamingFirstByteTimeout",
    min: 1,
    max: 120,
    value: 60,
    group: "timeout",
    unitZh: "秒",
    unitEn: "s",
    zh: "首字节超时",
    en: "First-byte timeout",
    hintZh: "等待流式回复返回首个数据块的最长时间。",
    hintEn: "Max seconds to wait for the first streamed token.",
  },
  {
    key: "streamingIdleTimeout",
    min: 0,
    max: 600,
    value: 120,
    group: "timeout",
    unitZh: "秒",
    unitEn: "s",
    zh: "流式静默超时",
    en: "Stream idle timeout",
    hintZh: "输出过程中等待下一段数据的最长时间；0 表示不限制。",
    hintEn: "Max seconds between stream chunks. 0 disables this timeout.",
  },
  {
    key: "nonStreamingTimeout",
    min: 60,
    max: 1200,
    value: 600,
    group: "timeout",
    unitZh: "秒",
    unitEn: "s",
    zh: "非流式总超时",
    en: "Non-streaming timeout",
    hintZh: "等待非流式完整回复的最长时间。",
    hintEn: "Total seconds to wait for a complete non-streaming response.",
  },
  {
    key: "circuitTimeoutSeconds",
    min: 0,
    max: 300,
    value: 60,
    group: "recovery",
    unitZh: "秒",
    unitEn: "s",
    zh: "熔断冷却时长",
    en: "Cooldown window",
    hintZh: "触发熔断后跳过该节点的时间，到期进入半开探测。",
    hintEn: "Seconds to skip a tripped provider before probing again.",
  },
  {
    key: "circuitSuccessThreshold",
    min: 1,
    max: 10,
    value: 2,
    group: "recovery",
    unitZh: "次",
    unitEn: "probes",
    zh: "半开恢复次数",
    en: "Half-open probes",
    hintZh: "探测阶段连续成功几次后恢复为健康状态。",
    hintEn: "Consecutive probe successes required to restore full traffic.",
  },
  {
    key: "circuitErrorRateThreshold",
    min: 0,
    max: 100,
    value: 60,
    group: "recovery",
    unitZh: "%",
    unitEn: "%",
    zh: "错误率熔断阈值",
    en: "Error rate threshold",
    hintZh: "累计失败率达到此比例时自动熔断该节点。",
    hintEn: "Trip the breaker when failure rate reaches this percentage.",
  },
  {
    key: "circuitMinRequests",
    min: 5,
    max: 100,
    value: 10,
    group: "recovery",
    unitZh: "次",
    unitEn: "req",
    zh: "最小统计请求数",
    en: "Minimum requests",
    hintZh: "累计请求数达到此值后才按错误率判断是否熔断。",
    hintEn: "Requests needed before error-rate tripping is evaluated.",
  },
] as const;

export type RoutingField = (typeof routingFields)[number]["key"];
export type RoutingSettings = Record<RoutingField, number> & {
  version: number;
  routerEnabled: boolean;
  takeoverEnabled: boolean;
  autoFailoverEnabled: boolean;
  listenAddress: string;
  listenPort: number;
  providerIds: string[];
};
export type RoutingDraft = Omit<RoutingSettings, RoutingField | "listenPort"> &
  Record<RoutingField | "listenPort", string>;

export type ListenDraft = {
  listenAddress: string;
  listenPort: string;
};

export type TuningDraft = Record<RoutingField, string>;

export type RoutingPresetId = "fast" | "balanced" | "long_context";

export type RoutingPreset = {
  id: RoutingPresetId;
  zh: string;
  en: string;
  summaryZh: string;
  summaryEn: string;
  descZh: string;
  descEn: string;
  values: Record<RoutingField, string>;
};

export const routingPresets: readonly RoutingPreset[] = [
  {
    id: "fast",
    zh: "快速切换",
    en: "Fast failover",
    summaryZh: "20s 首包 · 2 次熔断",
    summaryEn: "20s first-byte · 2 fails",
    descZh: "首包 20 秒超时、连续失败 2 次即切备用，适合高频交互编码。",
    descEn: "20s first-byte timeout, trips after 2 failures. Best for interactive coding.",
    values: {
      maxRetries: "3",
      circuitFailureThreshold: "2",
      streamingFirstByteTimeout: "20",
      streamingIdleTimeout: "45",
      nonStreamingTimeout: "180",
      circuitSuccessThreshold: "2",
      circuitTimeoutSeconds: "45",
      circuitErrorRateThreshold: "50",
      circuitMinRequests: "8",
    },
  },
  {
    id: "balanced",
    zh: "标准均衡",
    en: "Balanced",
    summaryZh: "60s 首包 · 4 次熔断",
    summaryEn: "60s first-byte · 4 fails",
    descZh: "首包 60 秒、静默 120 秒、连续 4 次失败熔断，兼顾稳定与容错。",
    descEn: "60s first-byte, 120s idle, 4 failures to trip. Recommended for everyday use.",
    values: {
      maxRetries: "3",
      circuitFailureThreshold: "4",
      streamingFirstByteTimeout: "60",
      streamingIdleTimeout: "120",
      nonStreamingTimeout: "600",
      circuitSuccessThreshold: "2",
      circuitTimeoutSeconds: "60",
      circuitErrorRateThreshold: "60",
      circuitMinRequests: "10",
    },
  },
  {
    id: "long_context",
    zh: "宽松容错",
    en: "Relaxed / long context",
    summaryZh: "120s 首包 · 5 次熔断",
    summaryEn: "120s first-byte · 5 fails",
    descZh: "首包 120 秒、静默 300 秒，避免深度推理或大上下文请求被误判超时。",
    descEn: "120s first-byte & 300s idle so deep reasoning and huge prompts won't trip early.",
    values: {
      maxRetries: "2",
      circuitFailureThreshold: "5",
      streamingFirstByteTimeout: "120",
      streamingIdleTimeout: "300",
      nonStreamingTimeout: "1200",
      circuitSuccessThreshold: "2",
      circuitTimeoutSeconds: "90",
      circuitErrorRateThreshold: "70",
      circuitMinRequests: "12",
    },
  },
] as const;

export function detectRoutingPreset(draft: Pick<RoutingDraft, RoutingField>): RoutingPresetId | "custom" {
  for (const preset of routingPresets) {
    if (routingFields.every(({ key }) => draft[key].trim() === preset.values[key])) {
      return preset.id;
    }
  }
  return "custom";
}

export function applyRoutingPreset(draft: RoutingDraft, presetId: RoutingPresetId): RoutingDraft {
  const preset = routingPresets.find((item) => item.id === presetId) ?? routingPresets[1];
  return { ...draft, ...preset.values };
}

export function applyPresetToSettings(
  settings: RoutingSettings,
  presetId: RoutingPresetId,
): RoutingSettings {
  const nextDraft = applyRoutingPreset(routingDraft(settings), presetId);
  const parsed = parseRoutingDraft(nextDraft);
  return parsed.settings ?? settings;
}

export function routingDraft(settings: RoutingSettings): RoutingDraft {
  const values = Object.fromEntries(
    routingFields.map(({ key }) => [
      key,
      String(
        key === "circuitErrorRateThreshold"
          ? Number((settings[key] * 100).toFixed(6))
          : settings[key],
      ),
    ]),
  ) as Record<RoutingField, string>;
  return {
    ...settings,
    ...values,
    listenPort: String(settings.listenPort),
    providerIds: [...settings.providerIds],
  };
}

export function extractListenDraft(settings: RoutingSettings): ListenDraft {
  return {
    listenAddress: settings.listenAddress,
    listenPort: String(settings.listenPort),
  };
}

export function extractTuningDraft(settings: RoutingSettings): TuningDraft {
  const full = routingDraft(settings);
  return Object.fromEntries(routingFields.map(({ key }) => [key, full[key]])) as TuningDraft;
}

export function sameListenDraft(a: ListenDraft, b: ListenDraft): boolean {
  return a.listenAddress.trim() === b.listenAddress.trim() && a.listenPort.trim() === b.listenPort.trim();
}

export function sameTuningDraft(a: TuningDraft, b: TuningDraft): boolean {
  return routingFields.every(({ key }) => a[key].trim() === b[key].trim());
}

export function sameRoutingDraft(a: RoutingDraft, b: RoutingDraft): boolean {
  return (
    a.routerEnabled === b.routerEnabled &&
    a.takeoverEnabled === b.takeoverEnabled &&
    a.autoFailoverEnabled === b.autoFailoverEnabled &&
    a.listenAddress === b.listenAddress &&
    a.listenPort === b.listenPort &&
    routingFields.every(({ key }) => a[key] === b[key]) &&
    a.providerIds.length === b.providerIds.length &&
    a.providerIds.every((id, index) => id === b.providerIds[index])
  );
}

export function parseRoutingDraft(draft: RoutingDraft): {
  settings: RoutingSettings | null;
  errors: Partial<Record<RoutingField | "listenAddress" | "listenPort" | "providerIds", string>>;
} {
  const errors: ReturnType<typeof parseRoutingDraft>["errors"] = {};
  const numbers = {} as Record<RoutingField, number>;
  for (const field of routingFields) {
    const text = draft[field.key].trim();
    const pattern = field.key === "circuitErrorRateThreshold" ? /^\d+(?:\.\d+)?$/ : /^\d+$/;
    const value = Number(text);
    if (!pattern.test(text) || !Number.isFinite(value) || value < field.min || value > field.max) {
      errors[field.key] = `${field.min}–${field.max}`;
    }
    numbers[field.key] = field.key === "circuitErrorRateThreshold" ? value / 100 : value;
  }
  let address = draft.listenAddress.trim();
  if (address.toLowerCase() === "localhost") address = "127.0.0.1";
  const ipv4 =
    /^(\d{1,3}\.){3}\d{1,3}$/.test(address) &&
    address.split(".").every((part) => Number(part) <= 255 && String(Number(part)) === part);
  let ipv6 = false;
  if (address.includes(":")) {
    try {
      ipv6 = new URL(`http://[${address}]/`).hostname.startsWith("[");
    } catch {
      /* invalid literal */
    }
  }
  if (!ipv4 && !ipv6) errors.listenAddress = "IPv4 / IPv6 / localhost";
  const port = Number(draft.listenPort);
  if (!/^\d+$/.test(draft.listenPort.trim()) || port < 1024 || port > 65535) {
    errors.listenPort = "1024–65535";
  }
  if (draft.providerIds.length > 64 || new Set(draft.providerIds).size !== draft.providerIds.length) {
    errors.providerIds = "0–64";
  }
  return {
    errors,
    settings: Object.keys(errors).length
      ? null
      : {
          ...draft,
          ...numbers,
          version: 2,
          listenAddress: address,
          listenPort: port,
          providerIds: [...draft.providerIds],
        },
  };
}

export function buildRouterToggleSettings(
  current: RoutingSettings,
  enabled: boolean,
): RoutingSettings {
  return {
    ...current,
    routerEnabled: enabled,
    takeoverEnabled: enabled ? current.takeoverEnabled : false,
  };
}

export function buildTakeoverToggleSettings(
  current: RoutingSettings,
  enabled: boolean,
): RoutingSettings {
  return {
    ...current,
    routerEnabled: enabled ? true : current.routerEnabled,
    takeoverEnabled: enabled,
  };
}

export type FailoverEnableContext = {
  primaryId?: string | null;
  primaryEligible?: boolean;
  primaryOfficial?: boolean;
  eligibleProviderIds: readonly string[];
};

export function buildAutoFailoverToggleSettings(
  current: RoutingSettings,
  enabled: boolean,
  context: FailoverEnableContext,
): { settings: RoutingSettings | null; reason?: "no_eligible_providers" } {
  if (!enabled) {
    return { settings: { ...current, autoFailoverEnabled: false } };
  }
  const eligibleSet = new Set(context.eligibleProviderIds);
  const validExisting = current.providerIds.filter((id) => eligibleSet.has(id));
  let providerIds = validExisting;
  if (!providerIds.length) {
    const preferredPrimary =
      context.primaryId &&
      context.primaryEligible &&
      !context.primaryOfficial &&
      eligibleSet.has(context.primaryId)
        ? context.primaryId
        : null;
    if (preferredPrimary) {
      providerIds = [preferredPrimary];
    } else if (context.eligibleProviderIds.length > 0) {
      providerIds = [context.eligibleProviderIds[0]];
    }
  }
  if (!providerIds.length) {
    return { settings: null, reason: "no_eligible_providers" };
  }
  return {
    settings: {
      ...current,
      routerEnabled: true,
      takeoverEnabled: true,
      autoFailoverEnabled: true,
      providerIds: providerIds.slice(0, 64),
    },
  };
}

export function buildQuickEnableSettings(
  current: RoutingSettings,
  context: FailoverEnableContext,
): { settings: RoutingSettings | null; reason?: "no_eligible_providers" } {
  const eligibleSet = new Set(context.eligibleProviderIds);
  const validExisting = current.providerIds.filter((id) => eligibleSet.has(id));
  let providerIds = validExisting;
  if (!providerIds.length) {
    const preferredPrimary =
      context.primaryId &&
      context.primaryEligible &&
      !context.primaryOfficial &&
      eligibleSet.has(context.primaryId)
        ? context.primaryId
        : null;
    providerIds = preferredPrimary
      ? [preferredPrimary, ...context.eligibleProviderIds.filter((id) => id !== preferredPrimary)]
      : [...context.eligibleProviderIds];
  }
  if (!providerIds.length) {
    return { settings: null, reason: "no_eligible_providers" };
  }
  return {
    settings: {
      ...current,
      routerEnabled: true,
      takeoverEnabled: true,
      autoFailoverEnabled: true,
      providerIds: providerIds.slice(0, 64),
    },
  };
}

export function buildQueueUpdateSettings(
  current: RoutingSettings,
  nextProviderIds: readonly string[],
  eligibleProviderIds: readonly string[],
): { settings: RoutingSettings; autoPaused: boolean } {
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const id of nextProviderIds) {
    const trimmed = id.trim();
    if (trimmed && !seen.has(trimmed) && deduped.length < 64) {
      seen.add(trimmed);
      deduped.push(trimmed);
    }
  }
  const eligibleSet = new Set(eligibleProviderIds);
  const hasInvalid = deduped.some((id) => !eligibleSet.has(id));
  const activeAuto =
    current.routerEnabled && current.takeoverEnabled && current.autoFailoverEnabled;
  const shouldPauseAuto = Boolean(activeAuto && (deduped.length === 0 || hasInvalid));
  return {
    settings: {
      ...current,
      providerIds: deduped,
      autoFailoverEnabled: shouldPauseAuto ? false : current.autoFailoverEnabled,
    },
    autoPaused: shouldPauseAuto,
  };
}

export function formatProviderHost(baseUrl?: string | null): string {
  const raw = baseUrl?.trim();
  if (!raw) return "";
  try {
    const parsed = new URL(raw);
    return parsed.host || raw;
  } catch {
    return raw;
  }
}

export function formatListenHostPort(address: string, port: number | string): string {
  const trimmed = address.trim();
  const host = trimmed.includes(":") && !trimmed.startsWith("[") ? `[${trimmed}]` : trimmed;
  return `${host}:${port}`;
}
