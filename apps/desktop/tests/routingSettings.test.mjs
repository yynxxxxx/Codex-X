import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPresetToSettings,
  applyRoutingPreset,
  buildAutoFailoverToggleSettings,
  buildQueueUpdateSettings,
  buildQuickEnableSettings,
  buildRouterToggleSettings,
  buildTakeoverToggleSettings,
  detectRoutingPreset,
  extractListenDraft,
  extractTuningDraft,
  formatListenHostPort,
  formatProviderHost,
  parseRoutingDraft,
  routingDraft,
  routingFields,
  routingPresets,
  sameListenDraft,
  sameRoutingDraft,
  sameTuningDraft,
} from "../src/routingSettings.ts";

const saved = () => ({
  version: 2,
  routerEnabled: false,
  takeoverEnabled: false,
  autoFailoverEnabled: false,
  listenAddress: "127.0.0.1",
  listenPort: 15721,
  providerIds: [],
  maxRetries: 3,
  streamingFirstByteTimeout: 60,
  streamingIdleTimeout: 120,
  nonStreamingTimeout: 600,
  circuitFailureThreshold: 4,
  circuitSuccessThreshold: 2,
  circuitTimeoutSeconds: 60,
  circuitErrorRateThreshold: 0.6,
  circuitMinRequests: 10,
});

test("saved routing settings roundtrip without changing switches, queue or percentage", () => {
  const settings = {
    ...saved(),
    routerEnabled: true,
    takeoverEnabled: true,
    autoFailoverEnabled: true,
    providerIds: ["p2", "p1"],
    circuitErrorRateThreshold: 0.625,
  };
  const draft = routingDraft(settings);
  assert.equal(draft.circuitErrorRateThreshold, "62.5");
  assert.deepEqual(parseRoutingDraft(draft), { settings, errors: {} });
  draft.providerIds.reverse();
  assert.deepEqual(settings.providerIds, ["p2", "p1"]);
});

test("routing and saved failover preference remain independent when the service is stopped", () => {
  const settings = { ...saved(), autoFailoverEnabled: true, providerIds: ["only-one"], streamingIdleTimeout: 0 };
  assert.deepEqual(parseRoutingDraft(routingDraft(settings)).settings, settings);
  assert.ok(parseRoutingDraft(routingDraft({ ...settings, providerIds: [] })).settings);
});

test("numeric fields accept their documented boundaries and reject empty, fractional or out-of-range values", () => {
  for (const field of routingFields) {
    for (const boundary of [field.min, field.max]) {
      const result = parseRoutingDraft({ ...routingDraft(saved()), [field.key]: String(boundary) });
      assert.ok(result.settings, `${field.key}: ${boundary}`);
    }
    const invalid = ["", " ", "NaN", "1e2", String(field.min - 1), String(field.max + 1)];
    if (field.key !== "circuitErrorRateThreshold") invalid.push("1.5");
    for (const value of invalid) {
      const result = parseRoutingDraft({ ...routingDraft(saved()), [field.key]: value });
      assert.equal(result.settings, null, `${field.key}: ${value}`);
      assert.ok(result.errors[field.key]);
    }
  }
});

test("listen settings allow IPv4, IPv6 and localhost but never coerce URLs or invalid ports", () => {
  for (const address of ["127.0.0.1", "0.0.0.0", "::1", "::", "2001:db8::1", "localhost"]) {
    const result = parseRoutingDraft({ ...routingDraft(saved()), listenAddress: address });
    assert.ok(result.settings, address);
    assert.equal(result.settings.listenAddress, address === "localhost" ? "127.0.0.1" : address);
  }
  for (const address of ["", "999.0.0.1", "127.000.0.1", "https://localhost", "::1/path", "example.com", "[::1]"]) {
    assert.ok(parseRoutingDraft({ ...routingDraft(saved()), listenAddress: address }).errors.listenAddress, address);
  }
  for (const port of ["", "12x", "1023", "65536", "15721.5"]) {
    assert.ok(parseRoutingDraft({ ...routingDraft(saved()), listenPort: port }).errors.listenPort, port);
  }
  for (const port of ["1024", "65535"]) assert.ok(parseRoutingDraft({ ...routingDraft(saved()), listenPort: port }).settings);
});

test("the queue accepts one through 64 providers without an eight-provider limit and rejects duplicates", () => {
  const draft = routingDraft(saved());
  assert.ok(parseRoutingDraft({ ...draft, providerIds: ["single"] }).settings);
  assert.ok(parseRoutingDraft({ ...draft, providerIds: Array.from({ length: 64 }, (_, i) => String(i)) }).settings);
  assert.ok(parseRoutingDraft({ ...draft, providerIds: Array.from({ length: 65 }, (_, i) => String(i)) }).errors.providerIds);
  assert.ok(parseRoutingDraft({ ...draft, providerIds: ["same", "same"] }).errors.providerIds);
});

test("draft comparison detects independent switch, listening, tuning and queue changes", () => {
  const original = routingDraft({ ...saved(), providerIds: ["a", "b"] });
  assert.ok(sameRoutingDraft(original, routingDraft({ ...saved(), providerIds: ["a", "b"] })));
  for (const change of [
    { routerEnabled: true },
    { takeoverEnabled: true },
    { autoFailoverEnabled: true },
    { listenAddress: "::1" },
    { listenPort: "15722" },
    { providerIds: ["b", "a"] },
    ...routingFields.map(({ key }) => ({ [key]: original[key] + "0" })),
  ]) {
    assert.equal(sameRoutingDraft(original, { ...original, ...change }), false);
  }
});

test("routing presets are valid and roundtrip cleanly through detectRoutingPreset and applyPresetToSettings", () => {
  const base = routingDraft(saved());
  assert.equal(detectRoutingPreset(base), "balanced");
  for (const preset of routingPresets) {
    const applied = applyRoutingPreset(base, preset.id);
    assert.equal(detectRoutingPreset(applied), preset.id);
    const parsed = parseRoutingDraft(applied);
    assert.ok(parsed.settings, `preset ${preset.id} should parse cleanly`);
    const directSettings = applyPresetToSettings(saved(), preset.id);
    assert.equal(detectRoutingPreset(extractTuningDraft(directSettings)), preset.id);
  }
  assert.equal(detectRoutingPreset({ ...base, maxRetries: "9" }), "custom");
});

test("instant-apply switch builders enforce router/takeover/failover invariants atomically", () => {
  const off = saved();
  // Turning takeover ON auto-enables router in one atomic step
  const takeoverOn = buildTakeoverToggleSettings(off, true);
  assert.deepEqual(
    { router: takeoverOn.routerEnabled, takeover: takeoverOn.takeoverEnabled },
    { router: true, takeover: true },
  );
  // Turning router OFF also disables takeover
  const routerOff = buildRouterToggleSettings(takeoverOn, false);
  assert.deepEqual(
    { router: routerOff.routerEnabled, takeover: routerOff.takeoverEnabled },
    { router: false, takeover: false },
  );

  // Turning auto-failover ON with empty queue seeds current primary & enables router + takeover
  const autoOn = buildAutoFailoverToggleSettings(off, true, {
    primaryId: "p2",
    primaryEligible: true,
    primaryOfficial: false,
    eligibleProviderIds: ["p1", "p2", "p3"],
  });
  assert.ok(autoOn.settings);
  assert.equal(autoOn.settings.routerEnabled, true);
  assert.equal(autoOn.settings.takeoverEnabled, true);
  assert.equal(autoOn.settings.autoFailoverEnabled, true);
  assert.deepEqual(autoOn.settings.providerIds, ["p2"]);

  // Turning auto-failover ON with no eligible providers returns clear error reason
  const autoBlocked = buildAutoFailoverToggleSettings(off, true, {
    primaryId: null,
    primaryEligible: false,
    primaryOfficial: false,
    eligibleProviderIds: [],
  });
  assert.equal(autoBlocked.settings, null);
  assert.equal(autoBlocked.reason, "no_eligible_providers");

  // Quick-enable places active API primary first followed by all remaining eligible backups
  const quick = buildQuickEnableSettings(off, {
    primaryId: "p2",
    primaryEligible: true,
    primaryOfficial: false,
    eligibleProviderIds: ["p1", "p2", "p3"],
  });
  assert.ok(quick.settings);
  assert.deepEqual(quick.settings.providerIds, ["p2", "p1", "p3"]);
  assert.equal(quick.settings.autoFailoverEnabled, true);
});

test("instant-apply queue updates deduplicate and auto-pause failover when queue empties", () => {
  const active = {
    ...saved(),
    routerEnabled: true,
    takeoverEnabled: true,
    autoFailoverEnabled: true,
    providerIds: ["p1", "p2"],
  };

  // Reordering keeps auto-failover active
  const reordered = buildQueueUpdateSettings(active, ["p2", "p1", "p2"], ["p1", "p2"]);
  assert.deepEqual(reordered.settings.providerIds, ["p2", "p1"]);
  assert.equal(reordered.settings.autoFailoverEnabled, true);
  assert.equal(reordered.autoPaused, false);

  // Removing the last provider auto-pauses failover so backend never rejects the instant save
  const emptied = buildQueueUpdateSettings(active, [], ["p1", "p2"]);
  assert.deepEqual(emptied.settings.providerIds, []);
  assert.equal(emptied.settings.autoFailoverEnabled, false);
  assert.equal(emptied.autoPaused, true);
});

test("listen and tuning draft extractors and host formatter behave cleanly", () => {
  const s = saved();
  assert.ok(sameListenDraft(extractListenDraft(s), { listenAddress: " 127.0.0.1 ", listenPort: "15721" }));
  assert.equal(sameListenDraft(extractListenDraft(s), { listenAddress: "127.0.0.1", listenPort: "15722" }), false);
  assert.ok(sameTuningDraft(extractTuningDraft(s), extractTuningDraft(s)));
  assert.equal(formatProviderHost("https://api.openai.com/v1/responses"), "api.openai.com");
  assert.equal(formatProviderHost("http://127.0.0.1:8080/v1"), "127.0.0.1:8080");
  assert.equal(formatProviderHost(""), "");
  assert.equal(formatListenHostPort("127.0.0.1", 15721), "127.0.0.1:15721");
  assert.equal(formatListenHostPort("::1", 15721), "[::1]:15721");
  assert.equal(formatListenHostPort("[::1]", 15721), "[::1]:15721");
  assert.equal(formatListenHostPort("2001:db8::1", 15722), "[2001:db8::1]:15722");
});
