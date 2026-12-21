import { useEffect, useId, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  Clock3,
  GripVertical,
  Loader2,
  Plus,
  Power,
  Radar,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Trash2,
  Zap,
} from "lucide-react";
import { Button, IconButton } from "../components/ui";
import {
  applyRoutingPreset,
  detectRoutingPreset,
  parseRoutingDraft,
  routingDraft,
  routingFields,
  routingPresets,
  sameRoutingDraft,
  type RoutingDraft,
  type RoutingPresetId,
  type RoutingSettings,
} from "../routingSettings";
import "../styles/provider-failover.css";

type Language = "zh" | "en";
type Provider = {
  id: string;
  providerName: string;
  model: string;
  models: string[];
  baseUrl?: string | null;
  eligible: boolean;
  reason: string | null;
  official: boolean;
};
type Health = {
  id: string;
  state: "closed" | "open" | "half_open";
  cooldownSeconds: number;
  lastStatus: number | null;
  consecutiveFailures: number;
  consecutiveSuccesses: number;
  totalRequests: number;
  failedRequests: number;
};
export type ProxyEvent = {
  timestamp: string;
  providerId: string;
  providerName: string;
  outcome: "success" | "failover" | "error" | "skipped" | "client_error" | string;
  status: number | null;
  durationMs: number;
  detail: string | null;
};
export type QueuePreflightItem = {
  id: string;
  providerName: string;
  ok: boolean;
  status: number | null;
  durationMs: number;
  message: string;
};
export type FailoverStatus = {
  settings: RoutingSettings;
  running: boolean;
  takeoverActive: boolean;
  autoFailoverActive: boolean;
  address: string | null;
  primary: Provider | null;
  providers: Provider[];
  runtime: {
    requestCount: number;
    failoverCount: number;
    inFlight: number;
    successCount: number;
    failureCount: number;
    uptimeSeconds: number;
    lastRequestAt: string | null;
    lastProviderId: string | null;
    lastError: string | null;
    providers: Health[];
    recentEvents?: ProxyEvent[];
  };
  message: string | null;
};
type PageState = { dir: string; status: FailoverStatus; draft: RoutingDraft; baseline: RoutingDraft };
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function SwitchRow({
  id,
  icon,
  title,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="cx-failover-toggle-row">
      <span className="cx-failover-symbol">{icon}</span>
      <div className="cx-failover-toggle-copy">
        <label id={`${id}-label`} htmlFor={id}>{title}</label>
        <p id={`${id}-hint`}>{hint}</p>
      </div>
      <button
        id={id}
        className="cx-failover-switch"
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        disabled={disabled}
        onClick={() => onChange(!checked)}
      >
        <span />
      </button>
    </div>
  );
}

export function ProviderFailoverPage({
  lang,
  configDir,
  active = true,
  onChange,
}: {
  lang: Language;
  configDir: string;
  active?: boolean;
  onChange?: () => void | Promise<void>;
}) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const id = useId();
  const [page, setPage] = useState<PageState | null>(null);
  const [loading, setLoading] = useState(false);
  const [savingSource, setSavingSource] = useState<"hero" | "save" | null>(null);
  const saving = savingSource !== null;
  const [resetting, setResetting] = useState<string | null>(null);
  const [preflighting, setPreflighting] = useState(false);
  const [preflightMap, setPreflightMap] = useState<Record<string, QueuePreflightItem>>({});
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [warning, setWarning] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(true);
  const current = useRef({ active, configDir });
  const pageRef = useRef(page);
  current.current = { active, configDir };
  pageRef.current = page;

  const acceptStatus = (status: FailoverStatus, preserveDraft: boolean) => {
    setPage((previous) => {
      const saved = routingDraft(status.settings);
      const keep =
        preserveDraft &&
        previous?.dir === configDir &&
        !sameRoutingDraft(previous.draft, previous.baseline) &&
        !sameRoutingDraft(previous.draft, saved);
      return {
        dir: configDir,
        status,
        draft: keep ? previous.draft : saved,
        baseline: keep ? previous.baseline : routingDraft(status.settings),
      };
    });
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    setNotice("");
    setSaveError("");
    setWarning("");
    setPreflightMap({});
  }, [configDir]);

  useEffect(() => {
    const version = ++generation.current;
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const valid = () =>
      mounted.current &&
      generation.current === version &&
      current.current.active &&
      current.current.configDir === configDir;
    const scheduleNext = () => {
      if (timer) clearTimeout(timer);
      if (valid() && !document.hidden) timer = setTimeout(() => void load(), 5000);
    };
    const load = async () => {
      if (!valid() || document.hidden) return;
      if (busy.current) {
        scheduleNext();
        return;
      }
      setLoading(pageRef.current?.dir !== configDir);
      try {
        const status = await invoke<FailoverStatus>("get_provider_failover", {
          configDir: configDir || null,
        });
        if (!valid()) return;
        acceptStatus(status, true);
        setWarning("");
      } catch (error) {
        if (valid()) setWarning(errorText(error));
      } finally {
        if (valid()) {
          setLoading(false);
          scheduleNext();
        }
      }
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
      } else {
        void load();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    let unlistenRouting: (() => void) | null = null;
    void listen("provider-routing-changed", () => {
      if (valid() && !busy.current) void load();
    })
      .then((fn) => {
        if (valid()) {
          unlistenRouting = fn;
        } else {
          fn();
        }
      })
      .catch(() => {
        /* non-Tauri browser preview */
      });
    void load();
    return () => {
      ++generation.current;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      unlistenRouting?.();
    };
  }, [active, configDir, refresh]);

  const view = page?.dir === configDir ? page : null;
  const status = view?.status;
  const draft = view?.draft;
  const dirty = Boolean(view && !sameRoutingDraft(view.draft, view.baseline));
  const changedElsewhere = Boolean(
    view && dirty && !sameRoutingDraft(routingDraft(view.status.settings), view.baseline),
  );
  const parsed = draft ? parseRoutingDraft(draft) : null;
  const selected = draft?.providerIds ?? [];
  const providers = status?.providers.filter((provider) => !provider.official) ?? [];
  const eligibleProviders = providers.filter((provider) => provider.eligible);
  const candidates = providers.filter((provider) => !selected.includes(provider.id));
  const eligibleCandidates = candidates.filter((provider) => provider.eligible);
  const invalidQueue = selected.some(
    (item) => !providers.find((provider) => provider.id === item)?.eligible,
  );
  const enablingAuto = Boolean(
    draft?.autoFailoverEnabled && !status?.settings.autoFailoverEnabled,
  );
  const queueWillRun = Boolean(
    draft?.autoFailoverEnabled &&
      draft.routerEnabled &&
      draft.takeoverEnabled &&
      (!status?.primary?.official || enablingAuto),
  );
  const validation = changedElsewhere
    ? tr(
        "设置已在别处更新，请先撤销修改，再重新保存。",
        "Settings changed elsewhere. Discard your changes before saving again.",
      )
    : parsed && !parsed.settings
      ? tr("请检查标红的输入项。", "Check the highlighted fields.")
      : draft?.takeoverEnabled && !draft.routerEnabled
        ? tr("请先开启路由总开关。", "Enable the routing service first.")
        : draft?.takeoverEnabled && !status?.primary?.eligible
          ? status?.primary?.reason ||
            tr(
              "请先选择一个可用的供应商或官方账号。",
              "Select an available provider or official account first.",
            )
          : enablingAuto && (!draft?.routerEnabled || !draft.takeoverEnabled)
            ? tr(
                "请先开启本地路由和 Codex 路由。",
                "Enable the local router and Codex routing first.",
              )
            : queueWillRun &&
                !selected.length &&
                (!enablingAuto || !status?.primary?.eligible || status.primary.official)
              ? tr(
                  "请添加队列供应商，或关闭自动切换后保存。",
                  "Add a queued provider or turn off automatic switching before saving.",
                )
              : queueWillRun && invalidQueue
                ? tr(
                    "队列中有不可用的供应商，请移除或修复后保存。",
                    "Remove or fix unavailable providers in the queue before saving.",
                  )
                : "";
  const autoStatusHint = !draft?.autoFailoverEnabled
    ? ""
    : dirty
      ? tr(
          "修改尚未保存，点击底部“保存设置”后才会生效。",
          "Changes are not saved yet. Click Save settings below to apply.",
        )
      : !status?.running || !draft.routerEnabled
        ? tr(
            "自动切换已暂停：请开启路由总开关并保存。",
            "Automatic switching is paused. Enable the local router and save.",
          )
        : !status.takeoverActive || !draft.takeoverEnabled
          ? tr(
              "自动切换已暂停：请开启“为 Codex 启用路由”并保存。",
              "Automatic switching is paused. Enable “Route Codex requests” and save.",
            )
          : status.primary?.official
            ? tr(
                "当前使用官方登录，自动切换暂不参与；切换到 API 供应商后即可按队列自动容灾。",
                "Official sign-in does not use automatic switching. Switch to an API provider to use the failover queue.",
              )
            : !selected.length
              ? tr("当前队列为空，请添加至少一家 API 供应商。", "The queue is empty. Add at least one API provider.")
              : status.settings.maxRetries === 0
                ? tr(
                    "最大重试次数为 0，失败后不会尝试备用供应商。",
                    "Maximum retries is 0. Failed requests will not try a backup provider.",
                  )
                : selected.filter((item) => providers.find((p) => p.id === item)?.eligible).length < 2
                  ? tr(
                      "队列中目前只有一家可用供应商；再添加一家备用，主节点异常时即可自动切换。",
                      "Only one usable provider is queued. Add a backup provider so requests can fail over.",
                    )
                  : "";

  const activePreset = draft ? detectRoutingPreset(draft) : "balanced";
  const hasAdvancedError = Boolean(
    parsed && routingFields.some((field) => Boolean(parsed.errors[field.key])),
  );
  const showAdvanced = advancedOpen || hasAdvancedError;

  const controlsBusy = saving || resetting !== null;
  const edit = (patch: Partial<RoutingDraft>) => {
    if (busy.current) return;
    setPage((previous) =>
      previous?.dir === configDir
        ? { ...previous, draft: { ...previous.draft, ...patch } }
        : previous,
    );
    setSaveError("");
    setNotice("");
  };
  const reset = () => {
    if (!view || busy.current) return;
    acceptStatus(view.status, false);
    setNotice("");
    setSaveError("");
  };
  const reorder = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= selected.length ||
      toIndex >= selected.length
    ) {
      return;
    }
    const providerIds = [...selected];
    const [moved] = providerIds.splice(fromIndex, 1);
    providerIds.splice(toIndex, 0, moved);
    edit({ providerIds });
  };

  const commitSettings = async (
    nextSettings: RoutingSettings,
    successMessage: string,
    source: "hero" | "save" = "save",
  ) => {
    if (busy.current || !active) return;
    const version = ++generation.current;
    busy.current = true;
    setSavingSource(source);
    setSaveError("");
    setNotice("");
    try {
      const result = await invoke<FailoverStatus>("save_provider_failover", {
        configDir: configDir || null,
        settings: nextSettings,
      });
      if (
        mounted.current &&
        current.current.configDir === configDir &&
        generation.current === version
      ) {
        acceptStatus(result, false);
        setWarning("");
        setNotice(successMessage);
      }
      if (current.current.configDir === configDir) {
        try {
          await onChange?.();
        } catch {
          /* A later status read remains authoritative. */
        }
      }
    } catch (error) {
      if (
        mounted.current &&
        current.current.configDir === configDir &&
        generation.current === version
      ) {
        setSaveError(errorText(error));
      }
    } finally {
      busy.current = false;
      if (mounted.current) {
        setSavingSource(null);
        setRefresh((value) => value + 1);
      }
    }
  };

  const save = async () => {
    if (!view || !draft || !dirty || validation || busy.current || !active || !parsed?.settings) {
      return;
    }
    await commitSettings(
      parsed.settings,
      tr("路由设置已保存并立即生效。", "Routing settings saved and applied."),
      "save",
    );
  };

  const oneClickEnable = async () => {
    if (!status || !parsed?.settings || busy.current) return;
    const validSelected = selected.filter((item) =>
      eligibleProviders.some((provider) => provider.id === item),
    );
    let queue = validSelected;
    if (!queue.length) {
      const currentApiId =
        status.primary && !status.primary.official && status.primary.eligible
          ? status.primary.id
          : null;
      const orderedIds = eligibleProviders.map((provider) => provider.id);
      queue = currentApiId
        ? [currentApiId, ...orderedIds.filter((item) => item !== currentApiId)]
        : orderedIds;
    }
    if (!queue.length) {
      setSaveError(
        tr(
          "请先在“供应商”页面配置至少一家有效的 API 供应商。",
          "Configure at least one valid API provider on the Providers page first.",
        ),
      );
      return;
    }
    await commitSettings(
      {
        ...parsed.settings,
        routerEnabled: true,
        takeoverEnabled: true,
        autoFailoverEnabled: true,
        providerIds: queue.slice(0, 64),
      },
      tr(
        "已一键开启本地路由、Codex 接管与自动故障转移。",
        "Local routing, Codex takeover, and automatic failover are now active.",
      ),
      "hero",
    );
  };

  const oneClickDisable = async () => {
    if (!status || !parsed?.settings || busy.current) return;
    await commitSettings(
      {
        ...parsed.settings,
        routerEnabled: false,
        takeoverEnabled: false,
      },
      tr(
        "已停止本地路由，Codex 已恢复直接连接。",
        "Local routing stopped. Codex now connects directly.",
      ),
      "hero",
    );
  };

  const resetHealth = async (providerId: string | null) => {
    if (busy.current || !active) return;
    const version = ++generation.current;
    busy.current = true;
    setResetting(providerId ?? "__all__");
    setSaveError("");
    setNotice("");
    try {
      const result = await invoke<FailoverStatus>("reset_provider_failover_health", {
        configDir: configDir || null,
        providerId,
      });
      if (
        mounted.current &&
        current.current.configDir === configDir &&
        generation.current === version
      ) {
        acceptStatus(result, true);
        setNotice(
          providerId
            ? tr("已重置该供应商的健康计数，可立即重新尝试。", "Provider health reset. Ready to try again.")
            : tr("已重置队列中所有供应商的健康状态与熔断记录。", "Reset health and breaker state for all providers."),
        );
      }
    } catch (error) {
      if (
        mounted.current &&
        current.current.configDir === configDir &&
        generation.current === version
      ) {
        setSaveError(errorText(error));
      }
    } finally {
      busy.current = false;
      if (mounted.current) {
        setResetting(null);
        setRefresh((value) => value + 1);
      }
    }
  };

  const runQueuePreflight = async () => {
    if (preflighting || !selected.length) return;
    setPreflighting(true);
    setSaveError("");
    try {
      const items = await invoke<QueuePreflightItem[]>("test_failover_queue", {
        configDir: configDir || null,
        providerIds: selected,
      });
      if (!mounted.current) return;
      const next: Record<string, QueuePreflightItem> = {};
      for (const item of items) next[item.id] = item;
      setPreflightMap(next);
      const okCount = items.filter((item) => item.ok).length;
      setNotice(
        tr(
          `队列预检完成：${okCount}/${items.length} 家供应商连通正常。`,
          `Preflight finished: ${okCount}/${items.length} providers reachable.`,
        ),
      );
    } catch (error) {
      if (mounted.current) setSaveError(errorText(error));
    } finally {
      if (mounted.current) setPreflighting(false);
    }
  };

  const healthFor = (providerId: string) =>
    status?.runtime.providers.find((provider) => provider.id === providerId);
  const anyUnhealthy = Boolean(
    status?.runtime.providers.some(
      (item) => item.state !== "closed" || item.consecutiveFailures > 0 || item.failedRequests > 0,
    ),
  );

  const healthBadge = (providerId: string) => {
    const health = healthFor(providerId);
    if (!status?.running || !health) {
      return (
        <span className="cx-failover-health cx-failover-health--idle">
          {tr("未启用", "Idle")}
        </span>
      );
    }
    const baseLabel =
      health.state === "open"
        ? `${tr("冷却中", "Cooldown")} ${Math.ceil(health.cooldownSeconds)}s`
        : health.state === "half_open"
          ? tr("试探恢复", "Recovering")
          : tr("正常", "Healthy");
    const statusSuffix = health.lastStatus ? ` · ${health.lastStatus}` : "";
    const ratioSuffix =
      health.totalRequests > 0 ? ` (${health.failedRequests}/${health.totalRequests})` : "";
    return (
      <span
        className={`cx-failover-health cx-failover-health--${health.state}`}
        title={tr(
          `连续失败 ${health.consecutiveFailures} 次 · 累计失败 ${health.failedRequests}/${health.totalRequests}${health.lastStatus ? ` · 最近 HTTP ${health.lastStatus}` : ""}`,
          `${health.consecutiveFailures} consecutive failures · ${health.failedRequests}/${health.totalRequests} failed${health.lastStatus ? ` · Last HTTP ${health.lastStatus}` : ""}`,
        )}
      >
        <i />
        {baseLabel}
        {statusSuffix}
        {health.failedRequests > 0 ? ratioSuffix : ""}
      </span>
    );
  };

  const primary = status?.primary;
  const recent =
    status?.runtime.lastProviderId === primary?.id
      ? primary
      : providers.find((provider) => provider.id === status?.runtime.lastProviderId);
  const recentLabel =
    recent?.providerName ||
    (status?.runtime.lastProviderId
      ? status.runtime.lastProviderId.startsWith("official:")
        ? tr("官方账号", "Official account")
        : status.runtime.lastProviderId
      : tr("等待请求", "Waiting for requests"));
  const uptime = status?.running
    ? `${Math.floor(status.runtime.uptimeSeconds / 3600)}h ${Math.floor((status.runtime.uptimeSeconds % 3600) / 60)}m`
    : "—";
  const fieldError = (key: keyof NonNullable<typeof parsed>["errors"]) => parsed?.errors[key];
  const recentEvents = status?.runtime.recentEvents ?? [];

  const outcomeLabel = (outcome: string) => {
    switch (outcome) {
      case "success":
        return tr("成功", "OK");
      case "failover":
        return tr("自动切换", "Failover");
      case "error":
        return tr("故障", "Error");
      case "skipped":
        return tr("已跳过", "Skipped");
      case "client_error":
        return tr("请求错误", "Client err");
      default:
        return outcome;
    }
  };

  return (
    <section className="cx-failover" aria-busy={loading || controlsBusy}>
      <header className="cx-failover-heading">
        <div>
          <h3>{tr("路由与故障转移", "Routing & failover")}</h3>
          <p>
            {tr(
              "主供应商限流、超时或报错时自动切换到备用节点；也支持将 Anthropic / Gemini / Chat Completions 接口透明转为 Codex 原生协议。",
              "Automatically switch to backup providers when your primary rate-limits or fails, and bridge Anthropic / Gemini / Chat Completions seamlessly to Codex.",
            )}
          </p>
        </div>
        <IconButton
          size="sm"
          label={tr("刷新运行状态", "Refresh routing status")}
          icon={<RefreshCw size={17} className={loading ? "cx-page-spin" : ""} />}
          disabled={controlsBusy || loading}
          onClick={() => setRefresh((value) => value + 1)}
        />
      </header>

      {warning && (
        <div className="cx-failover-message cx-failover-message--warning" role="status">
          <AlertCircle size={18} />
          <div>
            {status && (
              <strong>
                {tr("状态更新失败，仍显示上次结果。", "Unable to update status. Showing the last result.")}
              </strong>
            )}
            <span>{warning}</span>
          </div>
          {!status && (
            <Button size="sm" variant="secondary" onClick={() => setRefresh((value) => value + 1)}>
              {tr("重试", "Retry")}
            </Button>
          )}
        </div>
      )}

      {!status || !draft ? (
        loading ? (
          <div className="cx-failover-loading">
            <Loader2 size={20} className="cx-page-spin" />
            {tr("正在读取路由设置…", "Loading routing settings…")}
          </div>
        ) : null
      ) : (
        <>
          {/* Quick-Start Unified Status Hero */}
          <section
            className={`cx-failover-hero${status.autoFailoverActive ? " cx-failover-hero--active" : ""}`}
          >
            <div className="cx-failover-hero-copy">
              <div className="cx-failover-hero-title">
                <Zap size={18} />
                <strong>
                  {status.autoFailoverActive
                    ? tr("自动故障转移保护中", "Automatic failover is protecting Codex")
                    : status.running && status.takeoverActive
                      ? tr("本地路由已接管（单节点模式）", "Local routing active (single provider)")
                      : tr("一键开启多供应商容灾", "One-click multi-provider failover")}
                </strong>
                <span
                  className={`cx-failover-state${status.running ? " cx-failover-state--running" : ""}`}
                >
                  <i />
                  {status.autoFailoverActive
                    ? tr(`队列 ${selected.length} 家`, `${selected.length} queued`)
                    : status.running
                      ? tr("运行中", "Running")
                      : tr("未开启", "Off")}
                </span>
              </div>
              <p>
                {status.autoFailoverActive
                  ? tr(
                      `Codex 请求正经由 ${status.address ?? "本机路由"} 按 P1 → P${Math.max(selected.length, 1)} 自动容灾转发，无需手动切换或重启。`,
                      `Codex requests flow through ${status.address ?? "local router"} across P1 → P${Math.max(selected.length, 1)} automatically.`,
                    )
                  : eligibleProviders.length > 0
                    ? tr(
                        `检测到 ${eligibleProviders.length} 家可用 API 供应商。点击右侧按钮即可一步完成“启动路由 + 接管 Codex + 编排队列”。`,
                        `${eligibleProviders.length} eligible API provider(s) detected. Enable local routing, Codex takeover, and failover queue in one click.`,
                      )
                    : tr(
                        "请先在“供应商”页面添加至少一家 API 供应商；如果只需使用官方账号，可直接开启下方本地路由。",
                        "Add at least one API provider on the Providers page to use automatic failover.",
                      )}
              </p>
            </div>
            <div className="cx-failover-hero-actions">
              {!status.autoFailoverActive ? (
                <Button
                  size="sm"
                  icon={
                    savingSource === "hero" ? (
                      <Loader2 size={15} className="cx-page-spin" />
                    ) : (
                      <Sparkles size={15} />
                    )
                  }
                  disabled={controlsBusy || !eligibleProviders.length}
                  onClick={() => void oneClickEnable()}
                >
                  {savingSource === "hero" ? tr("开启中…", "Enabling…") : tr("一键开启故障转移", "Enable failover (1-click)")}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={savingSource === "hero" ? <Loader2 size={15} className="cx-page-spin" /> : <Power size={15} />}
                  disabled={controlsBusy}
                  onClick={() => void oneClickDisable()}
                >
                  {savingSource === "hero" ? tr("停止中…", "Stopping…") : tr("停止路由", "Stop router")}
                </Button>
              )}
            </div>
          </section>

          {/* Priority Queue Card (placed prominently right after hero!) */}
          <section className="cx-failover-card">
            <div className="cx-failover-card-heading">
              <h4>
                <Shuffle size={18} />
                {tr("自动故障转移与优先级队列", "Automatic failover & priority queue")}
              </h4>
              <span
                className={`cx-failover-state${status.autoFailoverActive && !dirty ? " cx-failover-state--running" : ""}`}
              >
                {dirty
                  ? tr("待保存", "Unsaved")
                  : status.autoFailoverActive
                    ? tr("已启用", "Active")
                    : draft.autoFailoverEnabled
                      ? tr("已暂停", "Paused")
                      : tr("未开启", "Off")}
              </span>
            </div>

            <SwitchRow
              id={`${id}-auto`}
              icon={<Shuffle size={20} />}
              title={tr("自动切换供应商", "Switch providers automatically")}
              hint={tr(
                "启用并保存后会以 P1 作为主供应商；主节点失败、限流或超时后自动依次尝试 P2 → P3。",
                "Enabling and saving activates P1. Requests automatically fail over to P2 → P3 on error or timeout.",
              )}
              checked={draft.autoFailoverEnabled}
              disabled={
                controlsBusy ||
                (!draft.autoFailoverEnabled && (!draft.routerEnabled || !draft.takeoverEnabled))
              }
              onChange={(checked) =>
                edit({
                  autoFailoverEnabled: checked,
                  ...(checked && !selected.length && primary?.eligible && !primary.official
                    ? { providerIds: [primary.id] }
                    : {}),
                })
              }
            />
            {autoStatusHint && (
              <p className="cx-failover-inline-hint" role="status">
                {autoStatusHint}
              </p>
            )}

            <div className="cx-failover-queue-heading">
              <div>
                <h4>{tr("优先级队列（支持拖拽排序）", "Priority queue (drag to reorder)")}</h4>
                <p>
                  {tr(
                    "使用默认模型时，备用节点自动使用各自默认模型；手动指定特定模型时，请确保备用节点也支持该模型。",
                    "Default-model requests use each backup's default model. Manual model selections require backup support.",
                  )}
                </p>
              </div>
              <div className="cx-failover-queue-toolbar">
                {selected.length > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={
                      preflighting ? (
                        <Loader2 size={14} className="cx-page-spin" />
                      ) : (
                        <Radar size={14} />
                      )
                    }
                    disabled={controlsBusy || preflighting}
                    onClick={() => void runQueuePreflight()}
                  >
                    {preflighting
                      ? tr("预检中…", "Checking…")
                      : tr("一键预检队列", "Preflight check")}
                  </Button>
                )}
                {anyUnhealthy && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={
                      <RotateCcw
                        size={14}
                        className={resetting === "__all__" ? "cx-page-spin" : ""}
                      />
                    }
                    disabled={controlsBusy}
                    onClick={() => void resetHealth(null)}
                  >
                    {tr("重置全部健康", "Reset all health")}
                  </Button>
                )}
                <span className="cx-failover-count-pill">{selected.length}/64</span>
              </div>
            </div>

            {!selected.length ? (
              <div className="cx-failover-empty">
                <strong>{tr("队列还是空的", "Your queue is empty")}</strong>
                <span>
                  {tr(
                    "点击下方“全部加入”或逐个添加 API 供应商，排在第一位的即为 P1 主节点。",
                    "Click “Add all” or select API providers below. The first item acts as P1.",
                  )}
                </span>
              </div>
            ) : (
              <ol className="cx-failover-queue">
                {selected.map((providerId, index) => {
                  const provider = providers.find((item) => item.id === providerId);
                  const health = healthFor(providerId);
                  const preflight = preflightMap[providerId];
                  const canResetRow = Boolean(
                    health &&
                      (health.state !== "closed" ||
                        health.consecutiveFailures > 0 ||
                        health.failedRequests > 0),
                  );
                  return (
                    <li
                      key={providerId}
                      draggable={!controlsBusy}
                      onDragStart={() => setDragIndex(index)}
                      onDragOver={(event) => {
                        event.preventDefault();
                        if (dragOverIndex !== index) setDragOverIndex(index);
                      }}
                      onDragLeave={() => {
                        if (dragOverIndex === index) setDragOverIndex(null);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (dragIndex !== null && dragIndex !== index) {
                          reorder(dragIndex, index);
                        }
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      className={[
                        index === 0 ? "cx-failover-provider--first" : "",
                        !provider?.eligible ? "cx-failover-provider--invalid" : "",
                        dragOverIndex === index && dragIndex !== index
                          ? "cx-failover-provider--dragover"
                          : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <span
                        className="cx-failover-drag-handle"
                        aria-hidden="true"
                        title={tr("拖拽调整顺序", "Drag to reorder")}
                      >
                        <GripVertical size={15} />
                      </span>
                      <span className="cx-failover-order">P{index + 1}</span>
                      <div className="cx-failover-provider-copy">
                        <strong>
                          {provider?.providerName || tr("供应商已删除", "Provider deleted")}
                        </strong>
                        <small title={provider?.baseUrl || undefined}>
                          {!provider?.eligible
                            ? provider?.reason ||
                              tr("请移除此项或检查供应商配置。", "Remove or fix this provider.")
                            : provider.baseUrl || provider.model}
                        </small>
                      </div>
                      {preflight && (
                        <span
                          className={`cx-failover-preflight ${preflight.ok ? "cx-failover-preflight--ok" : "cx-failover-preflight--fail"}`}
                          title={preflight.message}
                        >
                          {preflight.ok
                            ? `${preflight.status ?? 200} · ${preflight.durationMs}ms`
                            : preflight.status
                              ? `HTTP ${preflight.status}`
                              : tr("不可达", "Unreachable")}
                        </span>
                      )}
                      {healthBadge(providerId)}
                      <div className="cx-failover-row-actions">
                        {canResetRow && (
                          <IconButton
                            size="sm"
                            label={`${tr("重置健康状态", "Reset health")} ${provider?.providerName || ""}`}
                            icon={
                              <RotateCcw
                                size={15}
                                className={resetting === providerId ? "cx-page-spin" : ""}
                              />
                            }
                            disabled={controlsBusy}
                            onClick={() => void resetHealth(providerId)}
                          />
                        )}
                        {index > 0 && (
                          <IconButton
                            size="sm"
                            label={`${tr("置顶为 P1", "Pin to P1")} ${provider?.providerName || ""}`}
                            icon={<ChevronsUp size={15} />}
                            disabled={controlsBusy}
                            onClick={() => reorder(index, 0)}
                          />
                        )}
                        <IconButton
                          size="sm"
                          label={`${tr("上移", "Move up")} ${provider?.providerName || ""}`}
                          icon={<ArrowUp size={15} />}
                          disabled={controlsBusy || index === 0}
                          onClick={() => reorder(index, index - 1)}
                        />
                        <IconButton
                          size="sm"
                          label={`${tr("下移", "Move down")} ${provider?.providerName || ""}`}
                          icon={<ArrowDown size={15} />}
                          disabled={controlsBusy || index === selected.length - 1}
                          onClick={() => reorder(index, index + 1)}
                        />
                        <IconButton
                          size="sm"
                          label={`${tr("移除", "Remove")} ${provider?.providerName || ""}`}
                          variant="ghost"
                          icon={<Trash2 size={15} />}
                          disabled={controlsBusy}
                          onClick={() =>
                            edit({
                              providerIds: selected.filter((item) => item !== providerId),
                            })
                          }
                        />
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            <div className="cx-failover-candidates">
              <div className="cx-failover-candidates-header">
                <h4>{tr("添加备用供应商", "Add backup providers")}</h4>
                {eligibleCandidates.length > 0 && selected.length < 64 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Plus size={14} />}
                    disabled={controlsBusy}
                    onClick={() =>
                      edit({
                        providerIds: [
                          ...selected,
                          ...eligibleCandidates.map((item) => item.id),
                        ].slice(0, 64),
                      })
                    }
                  >
                    {tr(
                      `全部加入 (${eligibleCandidates.length})`,
                      `Add all (${eligibleCandidates.length})`,
                    )}
                  </Button>
                )}
              </div>
              {candidates.length ? (
                <div className="cx-failover-candidate-list">
                  {candidates.map((provider) => (
                    <button
                      type="button"
                      className="cx-failover-candidate"
                      key={provider.id}
                      disabled={controlsBusy || !provider.eligible || selected.length >= 64}
                      title={provider.reason || provider.baseUrl || undefined}
                      onClick={() => edit({ providerIds: [...selected, provider.id] })}
                    >
                      <div>
                        <strong>{provider.providerName}</strong>
                        <small>
                          {provider.eligible ? provider.baseUrl || provider.model : provider.reason}
                        </small>
                      </div>
                      <Plus size={17} />
                      <span className="cx-failover-sr-only">{tr("添加", "Add")}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p>
                  {tr(
                    "所有可用 API 供应商已在队列中；需要更多备用节点可前往“供应商”页面添加。",
                    "All available API providers are already queued. Add more on the Providers page.",
                  )}
                </p>
              )}
            </div>

            {primary?.official && (
              <p className="cx-failover-inline-hint">
                {tr(
                  "官方登录账号仅使用自身会话，不参与 API 故障转移队列。",
                  "Official accounts use their own login session and do not join the API failover queue.",
                )}
              </p>
            )}
          </section>

          {/* Local Routing Service Card */}
          <section className="cx-failover-card">
            <div className="cx-failover-card-heading">
              <h4>
                <Server size={18} />
                {tr("本地路由服务与监听地址", "Local routing service")}
              </h4>
              <span
                className={`cx-failover-state${status.running ? " cx-failover-state--running" : ""}`}
              >
                <i />
                {status.running ? tr("运行中", "Running") : tr("已停止", "Stopped")}
              </span>
            </div>
            <SwitchRow
              id={`${id}-router`}
              icon={<Power size={20} />}
              title={tr("路由总开关", "Routing service")}
              hint={tr(
                "启动本机 HTTP 转发服务；关闭窗口后会在后台托盘继续运行。",
                "Run the local HTTP forwarding service; stays active in tray when window closes.",
              )}
              checked={draft.routerEnabled}
              disabled={controlsBusy}
              onChange={(checked) =>
                edit({ routerEnabled: checked, ...(!checked ? { takeoverEnabled: false } : {}) })
              }
            />
            <div className="cx-failover-address-grid">
              <label htmlFor={`${id}-address`}>
                {tr("监听地址", "Listen address")}
                <input
                  id={`${id}-address`}
                  value={draft.listenAddress}
                  disabled={controlsBusy}
                  aria-invalid={Boolean(fieldError("listenAddress"))}
                  onChange={(event) => edit({ listenAddress: event.target.value })}
                  spellCheck={false}
                />
                <small className={fieldError("listenAddress") ? "cx-failover-field-error" : ""}>
                  {fieldError("listenAddress")
                    ? tr("请输入有效 IPv4、IPv6 或 localhost。", "Enter valid IPv4, IPv6 or localhost.")
                    : tr("默认 127.0.0.1，支持保存时平滑热重启监听。", "Default 127.0.0.1. Rebinds cleanly on save.")}
                </small>
              </label>
              <label htmlFor={`${id}-port`}>
                {tr("监听端口", "Listen port")}
                <input
                  id={`${id}-port`}
                  type="number"
                  min={1024}
                  max={65535}
                  value={draft.listenPort}
                  disabled={controlsBusy}
                  aria-invalid={Boolean(fieldError("listenPort"))}
                  onChange={(event) => edit({ listenPort: event.target.value })}
                />
                <small className={fieldError("listenPort") ? "cx-failover-field-error" : ""}>
                  {fieldError("listenPort")
                    ? tr("有效范围：1024–65535", "Valid range: 1024–65535")
                    : tr("1024–65535，修改并保存后自动重新绑定端口。", "1024–65535. Rebinds automatically on save.")}
                </small>
              </label>
            </div>
            <SwitchRow
              id={`${id}-takeover`}
              icon={<ShieldCheck size={20} />}
              title={tr("为 Codex 启用路由接管", "Route Codex requests")}
              hint={tr(
                "自动将 Codex 请求指向本机路由；使用 Anthropic / Gemini / Chat Completions 协议转换时请保持开启。",
                "Point Codex to this local router. Required for Anthropic / Gemini / Chat Completions providers.",
              )}
              checked={draft.takeoverEnabled}
              disabled={
                controlsBusy || (!draft.takeoverEnabled && (!draft.routerEnabled || !primary?.eligible))
              }
              onChange={(checked) => edit({ takeoverEnabled: checked })}
            />
            {(!primary?.eligible || !draft.routerEnabled) && (
              <p className="cx-failover-inline-hint">
                {!draft.routerEnabled
                  ? tr("请先开启路由总开关，再启用 Codex 路由接管。", "Enable the routing service first.")
                  : primary?.reason ||
                    tr(
                      "请先在供应商页面选择一个供应商或官方账号。",
                      "Select a provider or official account on the Providers page first.",
                    )}
              </p>
            )}
            <div className="cx-failover-primary">
              <div className="cx-failover-provider-copy">
                <span className="cx-failover-label">{tr("当前主节点", "Current provider")}</span>
                <strong>{primary?.providerName || tr("尚未选择", "None selected")}</strong>
                <small>{primary?.baseUrl || primary?.model || "—"}</small>
              </div>
              {primary?.official && (
                <span className="cx-failover-state">{tr("官方登录", "Official account")}</span>
              )}
              <span
                className={`cx-failover-state${status.takeoverActive ? " cx-failover-state--running" : ""}`}
              >
                {status.takeoverActive ? tr("已接管", "Routed") : tr("直接连接", "Direct")}
              </span>
            </div>
            {status.running && status.address && (
              <div className="cx-failover-service-address">
                <span>{tr("本机转发地址", "Active endpoint")}</span>
                <code>{status.address}</code>
              </div>
            )}
          </section>

          {/* Tuning Presets + Collapsible Advanced Drawer */}
          <section className="cx-failover-card cx-failover-tuning">
            <div className="cx-failover-card-heading">
              <h4>
                <Clock3 size={18} />
                {tr("策略预设与超时恢复", "Strategy presets & timeouts")}
              </h4>
              <span className="cx-failover-section-note">
                {activePreset === "custom"
                  ? tr("自定义参数", "Custom parameters")
                  : tr("自动故障转移时生效", "Applied during failover")}
              </span>
            </div>

            <div className="cx-failover-presets">
              {routingPresets.map((preset) => {
                const isSelected = activePreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`cx-failover-preset${isSelected ? " cx-failover-preset--active" : ""}`}
                    disabled={controlsBusy}
                    aria-pressed={isSelected}
                    onClick={() => edit(applyRoutingPreset(draft, preset.id as RoutingPresetId))}
                  >
                    <strong>{zh ? preset.zh : preset.en}</strong>
                    <small>{zh ? preset.descZh : preset.descEn}</small>
                  </button>
                );
              })}
            </div>

            <div className="cx-failover-advanced-toggle-row">
              <button
                type="button"
                className="cx-failover-advanced-toggle"
                aria-expanded={showAdvanced}
                onClick={() => setAdvancedOpen((prev) => !prev)}
              >
                {showAdvanced ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span>
                  {tr(
                    "高级微调参数（重试次数 / 超时秒数 / 熔断阈值）",
                    "Advanced tuning (retries / timeouts / circuit breaker)",
                  )}
                </span>
              </button>
              {activePreset !== "balanced" && (
                <button
                  type="button"
                  className="cx-failover-restore-link"
                  disabled={controlsBusy}
                  onClick={() => edit(applyRoutingPreset(draft, "balanced"))}
                >
                  {tr("恢复均衡默认", "Restore defaults")}
                </button>
              )}
            </div>

            {showAdvanced &&
              (["retry", "timeout", "recovery"] as const).map((group) => (
                <div className={`cx-failover-field-group cx-failover-field-group--${group}`} key={group}>
                  <h5>
                    {group === "retry"
                      ? tr("重试策略", "Retry policy")
                      : group === "timeout"
                        ? tr("超时时间", "Timeouts")
                        : tr("故障恢复", "Recovery policy")}
                  </h5>
                  <div className="cx-failover-fields">
                    {routingFields
                      .filter((field) => field.group === group)
                      .map((field) => (
                        <label key={field.key} htmlFor={`${id}-${field.key}`}>
                          {zh ? field.zh : field.en}
                          <div className="cx-failover-field-input">
                            <input
                              id={`${id}-${field.key}`}
                              type="number"
                              min={field.min}
                              max={field.max}
                              step={field.key === "circuitErrorRateThreshold" ? "any" : 1}
                              value={draft[field.key]}
                              disabled={controlsBusy}
                              aria-invalid={Boolean(fieldError(field.key))}
                              aria-describedby={`${id}-${field.key}-hint`}
                              onChange={(event) => edit({ [field.key]: event.target.value })}
                            />
                            <span>
                              {field.min}–{field.max}
                            </span>
                          </div>
                          <small
                            id={`${id}-${field.key}-hint`}
                            className={fieldError(field.key) ? "cx-failover-field-error" : ""}
                          >
                            {fieldError(field.key)
                              ? tr(
                                  `请输入 ${field.min}–${field.max} 范围内的${field.key === "circuitErrorRateThreshold" ? "数值" : "整数"}。`,
                                  `Enter ${field.min}–${field.max}${field.key === "circuitErrorRateThreshold" ? "." : " (whole numbers)."}`,
                                )
                              : zh
                                ? field.hintZh
                                : field.hintEn}
                          </small>
                        </label>
                      ))}
                  </div>
                </div>
              ))}
          </section>

          {/* Runtime Metrics & Live Failover Event Log */}
          <section className="cx-failover-card cx-failover-runtime">
            <div className="cx-failover-card-heading">
              <h4>
                <Activity size={18} />
                {tr("运行状态与最近路由日志", "Runtime status & recent events")}
              </h4>
              <span className="cx-failover-section-note">
                {tr("运行时间", "Uptime")} {uptime}
              </span>
            </div>
            <dl>
              <div>
                <dt>{tr("处理请求", "Requests")}</dt>
                <dd>{status.runtime.requestCount.toLocaleString()}</dd>
              </div>
              <div>
                <dt>{tr("成功 / 失败", "Succeeded / failed")}</dt>
                <dd>
                  {status.runtime.successCount.toLocaleString()}{" "}
                  <span>/ {status.runtime.failureCount.toLocaleString()}</span>
                </dd>
              </div>
              <div>
                <dt>{tr("自动切换", "Failovers")}</dt>
                <dd>{status.runtime.failoverCount.toLocaleString()}</dd>
              </div>
              <div>
                <dt>{tr("正在处理", "In progress")}</dt>
                <dd>{status.runtime.inFlight.toLocaleString()}</dd>
              </div>
            </dl>
            <div className="cx-failover-runtime-current">
              <span>{tr("最近命中", "Last served by")}</span>
              <strong>{recentLabel}</strong>
              {status.runtime.lastRequestAt && (
                <time>
                  {new Date(status.runtime.lastRequestAt).toLocaleTimeString(
                    lang === "zh" ? "zh-CN" : "en-US",
                    { hour: "2-digit", minute: "2-digit", second: "2-digit" },
                  )}
                </time>
              )}
            </div>
            {status.message && <p className="cx-failover-runtime-note">{status.message}</p>}
            {status.runtime.lastError && (
              <p className="cx-failover-runtime-note">
                <AlertCircle size={15} />
                {status.runtime.lastError}
              </p>
            )}
            <div className="cx-failover-events">
              <h5>{tr("最近事件记录（保留最新 20 条）", "Recent routing events (last 20)")}</h5>
              {recentEvents.length === 0 ? (
                <p className="cx-failover-events-empty">
                  {tr(
                    "暂无请求记录。开启路由并在 Codex 发起一次对话后，这里会实时展示每次命中与自动切换详情。",
                    "No requests yet. Start routing and send a prompt in Codex to see live hits and failovers here.",
                  )}
                </p>
              ) : (
                <ul className="cx-failover-event-list">
                  {recentEvents.map((event, idx) => (
                    <li key={`${event.timestamp}-${event.providerId}-${idx}`}>
                      <span className={`cx-failover-event-badge cx-failover-event-badge--${event.outcome}`}>
                        {outcomeLabel(event.outcome)}
                      </span>
                      <strong className="cx-failover-event-provider">{event.providerName}</strong>
                      {event.status !== null && (
                        <code className="cx-failover-event-status">HTTP {event.status}</code>
                      )}
                      {event.durationMs > 0 && (
                        <span className="cx-failover-event-ms">{event.durationMs}ms</span>
                      )}
                      {event.detail && (
                        <span className="cx-failover-event-detail">{event.detail}</span>
                      )}
                      <time>
                        {new Date(event.timestamp).toLocaleTimeString(
                          lang === "zh" ? "zh-CN" : "en-US",
                          { hour: "2-digit", minute: "2-digit", second: "2-digit" },
                        )}
                      </time>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <p className="cx-failover-bottom-note">
            {tr(
              "提示：回复已开始输出后不会重复发送；关闭主窗口后路由会在托盘保持运行，完全退出 Codex-X 后路由才会停止。",
              "Note: Started replies are never replayed. Closing the window keeps routing running in the tray; fully quitting Codex-X stops the router.",
            )}
          </p>
          {saveError && (
            <div className="cx-failover-message cx-failover-message--warning" role="alert">
              <AlertCircle size={18} />
              <span>{saveError}</span>
            </div>
          )}
          {notice && (
            <div className="cx-failover-message cx-failover-message--success" role="status">
              <CheckCircle2 size={18} />
              <span>{notice}</span>
            </div>
          )}
          <footer className="cx-failover-save">
            <div aria-live="polite" className={validation ? "cx-failover-field-error" : ""}>
              {validation ||
                (dirty
                  ? tr("有未保存的修改", "Unsaved changes")
                  : tr("更改将在保存后生效", "Changes take effect when saved"))}
            </div>
            <div>
              <Button
                size="sm"
                variant="secondary"
                disabled={!dirty || controlsBusy}
                onClick={reset}
                icon={<RotateCcw size={15} />}
              >
                {tr("撤销修改", "Discard changes")}
              </Button>
              <Button
                size="sm"
                disabled={!dirty || controlsBusy || Boolean(validation)}
                icon={savingSource === "save" ? <Loader2 size={15} className="cx-page-spin" /> : undefined}
                onClick={() => void save()}
              >
                {savingSource === "save" ? tr("保存中…", "Saving…") : tr("保存设置", "Save settings")}
              </Button>
            </div>
          </footer>
        </>
      )}
    </section>
  );
}
