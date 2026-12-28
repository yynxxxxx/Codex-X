import type { UsageModel, UsageStatistics } from "./usageTypes";

export type ModelPriceRate = {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
};

export type UsagePricingSettings = {
  currency: "USD" | "CNY";
  exchangeRate: number;
  discountMultiplier: number;
  dailyBudgetUsd: number | null;
  monthlyBudgetUsd: number | null;
  customModels: Record<string, ModelPriceRate>;
};

export const DEFAULT_USAGE_PRICING_SETTINGS: UsagePricingSettings = {
  currency: "USD",
  exchangeRate: 7.25,
  discountMultiplier: 1,
  dailyBudgetUsd: null,
  monthlyBudgetUsd: null,
  customModels: {},
};

type BuiltinPriceRule = {
  match: RegExp;
  label: string;
  rate: ModelPriceRate;
};

// Reference API list prices (USD per 1M tokens). Users can override any model or
// apply a global discount multiplier (e.g. 0.5x / 0.2x for relay/reseller sites).
const BUILTIN_PRICE_RULES: readonly BuiltinPriceRule[] = [
  { match: /gpt-5\.4-mini|gpt-5-mini/i, label: "GPT-5 mini", rate: { inputPerMillion: 0.25, cachedInputPerMillion: 0.025, outputPerMillion: 2.0 } },
  { match: /gpt-5-nano/i, label: "GPT-5 nano", rate: { inputPerMillion: 0.05, cachedInputPerMillion: 0.005, outputPerMillion: 0.4 } },
  { match: /gpt-5.*pro/i, label: "GPT-5 Pro", rate: { inputPerMillion: 15.0, cachedInputPerMillion: 1.5, outputPerMillion: 120.0 } },
  { match: /gpt-5|codex/i, label: "GPT-5 / Codex", rate: { inputPerMillion: 1.25, cachedInputPerMillion: 0.125, outputPerMillion: 10.0 } },
  { match: /o4-mini|o3-mini/i, label: "o4/o3-mini", rate: { inputPerMillion: 1.1, cachedInputPerMillion: 0.275, outputPerMillion: 4.4 } },
  { match: /\bo3\b/i, label: "o3", rate: { inputPerMillion: 2.0, cachedInputPerMillion: 0.5, outputPerMillion: 8.0 } },
  { match: /gpt-4\.1-mini|gpt-4o-mini/i, label: "GPT-4.1/4o mini", rate: { inputPerMillion: 0.4, cachedInputPerMillion: 0.1, outputPerMillion: 1.6 } },
  { match: /gpt-4\.1|gpt-4o/i, label: "GPT-4.1 / 4o", rate: { inputPerMillion: 2.0, cachedInputPerMillion: 0.5, outputPerMillion: 8.0 } },
  { match: /claude.*opus/i, label: "Claude Opus", rate: { inputPerMillion: 15.0, cachedInputPerMillion: 1.5, outputPerMillion: 75.0 } },
  { match: /claude.*haiku/i, label: "Claude Haiku", rate: { inputPerMillion: 0.8, cachedInputPerMillion: 0.08, outputPerMillion: 4.0 } },
  { match: /claude.*sonnet|claude/i, label: "Claude Sonnet", rate: { inputPerMillion: 3.0, cachedInputPerMillion: 0.3, outputPerMillion: 15.0 } },
  { match: /gemini.*flash/i, label: "Gemini Flash", rate: { inputPerMillion: 0.15, cachedInputPerMillion: 0.0375, outputPerMillion: 0.6 } },
  { match: /gemini.*pro|gemini/i, label: "Gemini Pro", rate: { inputPerMillion: 1.25, cachedInputPerMillion: 0.31, outputPerMillion: 10.0 } },
  { match: /deepseek.*reasoner|deepseek.*r1/i, label: "DeepSeek R1", rate: { inputPerMillion: 0.55, cachedInputPerMillion: 0.14, outputPerMillion: 2.19 } },
  { match: /deepseek/i, label: "DeepSeek V3", rate: { inputPerMillion: 0.27, cachedInputPerMillion: 0.07, outputPerMillion: 1.1 } },
  { match: /glm/i, label: "GLM", rate: { inputPerMillion: 0.5, cachedInputPerMillion: 0.1, outputPerMillion: 2.0 } },
  { match: /kimi|moonshot/i, label: "Kimi", rate: { inputPerMillion: 0.6, cachedInputPerMillion: 0.15, outputPerMillion: 2.5 } },
  { match: /minimax/i, label: "MiniMax", rate: { inputPerMillion: 0.3, cachedInputPerMillion: 0.03, outputPerMillion: 1.2 } },
  { match: /qwen/i, label: "Qwen", rate: { inputPerMillion: 0.4, cachedInputPerMillion: 0.08, outputPerMillion: 1.6 } },
];

const FALLBACK_RATE: ModelPriceRate = {
  inputPerMillion: 1.25,
  cachedInputPerMillion: 0.125,
  outputPerMillion: 10.0,
};

function usableRate(rate: ModelPriceRate | undefined): rate is ModelPriceRate {
  // Settings round-trip through storage, so a rate can be malformed;
  // a non-finite or negative field must not turn costs into NaN.
  return (
    rate != null &&
    [rate.inputPerMillion, rate.cachedInputPerMillion, rate.outputPerMillion].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  );
}

export function resolveModelPriceRate(
  model: string,
  settings: UsagePricingSettings,
): { rate: ModelPriceRate; source: "custom" | "builtin" | "fallback" } {
  const trimmed = model.trim();
  // Own properties only: "__proto__"/"constructor" are model names a
  // session can carry, not custom rates inherited from Object.prototype.
  const exact = Object.prototype.hasOwnProperty.call(settings.customModels, trimmed)
    ? settings.customModels[trimmed]
    : undefined;
  if (usableRate(exact)) {
    return { rate: exact, source: "custom" };
  }
  const lower = trimmed.toLowerCase();
  for (const [key, rate] of Object.entries(settings.customModels)) {
    if (key.trim().toLowerCase() === lower && usableRate(rate)) {
      return { rate, source: "custom" };
    }
  }
  for (const rule of BUILTIN_PRICE_RULES) {
    if (rule.match.test(trimmed)) {
      return { rate: rule.rate, source: "builtin" };
    }
  }
  return { rate: FALLBACK_RATE, source: "fallback" };
}

export type CostBreakdown = {
  costUsd: number;
  uncachedCostUsd: number;
  cacheSavingsUsd: number;
  usedFallbackRate: boolean;
};

export function calculateTokenCostUsd(
  tokens: { inputTokens: number; cachedInputTokens: number; outputTokens: number },
  rate: ModelPriceRate,
  discountMultiplier: number,
): { costUsd: number; uncachedCostUsd: number; cacheSavingsUsd: number } {
  const count = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
  const input = count(tokens.inputTokens);
  const cached = Math.min(count(tokens.cachedInputTokens), input);
  const fresh = input - cached;
  const output = count(tokens.outputTokens);
  const price = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
  rate = {
    inputPerMillion: price(rate.inputPerMillion),
    cachedInputPerMillion: price(rate.cachedInputPerMillion),
    outputPerMillion: price(rate.outputPerMillion),
  };
  const mult = Number.isFinite(discountMultiplier) && discountMultiplier > 0 ? discountMultiplier : 1;

  const actualUsd =
    ((fresh * rate.inputPerMillion +
      cached * rate.cachedInputPerMillion +
      output * rate.outputPerMillion) /
      1_000_000) *
    mult;
  const uncachedUsd =
    (((fresh + cached) * rate.inputPerMillion + output * rate.outputPerMillion) / 1_000_000) * mult;
  return {
    costUsd: actualUsd,
    uncachedCostUsd: uncachedUsd,
    cacheSavingsUsd: Math.max(0, uncachedUsd - actualUsd),
  };
}

export function calculateModelCost(
  modelRow: Pick<UsageModel, "model" | "inputTokens" | "cachedInputTokens" | "outputTokens">,
  settings: UsagePricingSettings,
): CostBreakdown {
  const { rate, source } = resolveModelPriceRate(modelRow.model, settings);
  const calc = calculateTokenCostUsd(modelRow, rate, settings.discountMultiplier);
  return {
    ...calc,
    usedFallbackRate: source === "fallback",
  };
}

export function calculateUsageCostSummary(
  data: Pick<UsageStatistics, "models" | "totals">,
  settings: UsagePricingSettings,
): {
  totalCostUsd: number;
  cacheSavingsUsd: number;
  perModel: Record<string, CostBreakdown>;
  usedFallbackRate: boolean;
} {
  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;
  let usedFallbackRate = false;
  const perModel: Record<string, CostBreakdown> = {};

  if (data.models.length > 0) {
    for (const row of data.models) {
      const breakdown = calculateModelCost(row, settings);
      perModel[row.model] = breakdown;
      totalCostUsd += breakdown.costUsd;
      cacheSavingsUsd += breakdown.cacheSavingsUsd;
      if (breakdown.usedFallbackRate) usedFallbackRate = true;
    }
  } else if (data.totals.totalTokens > 0) {
    const fallback = calculateTokenCostUsd(data.totals, FALLBACK_RATE, settings.discountMultiplier);
    totalCostUsd = fallback.costUsd;
    cacheSavingsUsd = fallback.cacheSavingsUsd;
    usedFallbackRate = true;
  }

  return { totalCostUsd, cacheSavingsUsd, perModel, usedFallbackRate };
}

export function formatMoney(usd: number, settings: UsagePricingSettings): string {
  const isCny = settings.currency === "CNY";
  const rate = isCny && Number.isFinite(settings.exchangeRate) && settings.exchangeRate > 0 ? settings.exchangeRate : 1;
  const value = Number.isFinite(usd) ? Math.max(0, usd * rate) : 0;
  const symbol = isCny ? "¥" : "$";
  if (value === 0) return `${symbol}0.00`;
  if (value < 0.01) return `${symbol}${value.toFixed(4)}`;
  if (value < 100) return `${symbol}${value.toFixed(2)}`;
  return `${symbol}${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
