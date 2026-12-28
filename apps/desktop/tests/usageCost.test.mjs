import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateUsageCostSummary,
  DEFAULT_USAGE_PRICING_SETTINGS,
  formatMoney,
  resolveModelPriceRate,
} from "../src/usageCost.ts";

test("builtin pricing matches GPT-5, Claude, DeepSeek and computes prompt cache savings", () => {
  const gpt = resolveModelPriceRate("gpt-5.4", DEFAULT_USAGE_PRICING_SETTINGS);
  assert.equal(gpt.source, "builtin");
  assert.equal(gpt.rate.inputPerMillion, 1.25);

  const claude = resolveModelPriceRate("claude-sonnet-4-20250514", DEFAULT_USAGE_PRICING_SETTINGS);
  assert.equal(claude.source, "builtin");
  assert.equal(claude.rate.outputPerMillion, 15);

  const summary = calculateUsageCostSummary(
    {
      totals: {
        inputTokens: 1_000_000,
        cachedInputTokens: 800_000,
        outputTokens: 100_000,
        reasoningTokens: 0,
        totalTokens: 1_100_000,
        sessionCount: 2,
        usageEventCount: 10,
      },
      models: [
        {
          model: "gpt-5.4",
          inputTokens: 1_000_000,
          cachedInputTokens: 800_000,
          outputTokens: 100_000,
          reasoningTokens: 0,
          totalTokens: 1_100_000,
          sessionCount: 2,
          usageEventCount: 10,
        },
      ],
    },
    DEFAULT_USAGE_PRICING_SETTINGS,
  );

  // Fresh 0.2M * 1.25 = 0.25; Cached 0.8M * 0.125 = 0.10; Output 0.1M * 10 = 1.00 => 1.35 USD
  assert.ok(Math.abs(summary.totalCostUsd - 1.35) < 1e-6);
  // Without cache: 1.0M * 1.25 + 1.00 = 2.25 => savings = 0.90 USD
  assert.ok(Math.abs(summary.cacheSavingsUsd - 0.9) < 1e-6);
  assert.equal(summary.usedFallbackRate, false);
});

test("custom model overrides, discount multiplier, and CNY formatting apply accurately", () => {
  const customSettings = {
    ...DEFAULT_USAGE_PRICING_SETTINGS,
    currency: "CNY",
    exchangeRate: 7.2,
    discountMultiplier: 0.5,
    customModels: {
      "my-relay-model": {
        inputPerMillion: 2.0,
        cachedInputPerMillion: 0.2,
        outputPerMillion: 8.0,
      },
    },
  };
  const summary = calculateUsageCostSummary(
    {
      totals: {
        inputTokens: 1_000_000,
        cachedInputTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 1_000_000,
        sessionCount: 1,
        usageEventCount: 1,
      },
      models: [
        {
          model: "my-relay-model",
          inputTokens: 1_000_000,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 1_000_000,
          sessionCount: 1,
          usageEventCount: 1,
        },
      ],
    },
    customSettings,
  );
  // 1M * $2.0 * 0.5 discount = $1.00 => ¥7.20
  assert.ok(Math.abs(summary.totalCostUsd - 1.0) < 1e-6);
  assert.equal(formatMoney(summary.totalCostUsd, customSettings), "¥7.20");
});

test("prototype-named models do not resolve as custom rates", () => {
  for (const model of ["__proto__", "constructor", "toString"]) {
    const resolved = resolveModelPriceRate(model, DEFAULT_USAGE_PRICING_SETTINGS);
    assert.equal(resolved.source, "fallback", model);
    assert.ok(Number.isFinite(resolved.rate.inputPerMillion), model);
  }
});

test("malformed custom rates and token counts never produce NaN costs", () => {
  const settings = {
    ...DEFAULT_USAGE_PRICING_SETTINGS,
    customModels: {
      broken: { inputPerMillion: Number.NaN, cachedInputPerMillion: -1, outputPerMillion: Infinity },
    },
  };
  const summary = calculateUsageCostSummary(
    {
      totals: { inputTokens: Number.NaN, cachedInputTokens: 0, outputTokens: Infinity, totalTokens: 1 },
      models: [
        { model: "broken", inputTokens: Number.NaN, cachedInputTokens: 0, outputTokens: Infinity },
      ],
    },
    settings,
  );
  assert.ok(Number.isFinite(summary.totalCostUsd));
  assert.ok(Number.isFinite(summary.cacheSavingsUsd));
  assert.equal(formatMoney(Number.NaN, DEFAULT_USAGE_PRICING_SETTINGS), "$0.00");
  assert.equal(formatMoney(Infinity, DEFAULT_USAGE_PRICING_SETTINGS), "$0.00");
});
