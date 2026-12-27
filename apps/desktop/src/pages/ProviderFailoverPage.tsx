import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  Copy,
  GripVertical,
  Loader2,
  Plus,
  Radar,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Button, IconButton } from "../components/ui";
import {
  applyPresetToSettings,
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
  sameTuningDraft,
  type ListenDraft,
  type RoutingField,
  type RoutingPresetId,
  type RoutingSettings,
  type TuningDraft,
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

type ScopedStatus = {
  dir: string;
  status: FailoverStatus;
};

type CommitJob = {
  scopeGen: number;
  targetDir: string;
  settings: RoutingSettings;
  feedback?: string;
  syncListen?: boolean;
  syncTuning?: boolean;
  rollbackTuningOnError?: boolean;
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function formatUptime(seconds: number, zh: boolean): string {
  if (seconds < 60) return zh ? "< 1 分钟" : "< 1m";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return zh ? `${hours} 小时 ${minutes} 分` : `${hours}h ${minutes}m`;
  return zh ? `${minutes} 分钟` : `${minutes}m`;
}

function ControlSwitchRow({
  id,
  icon,
  title,
  hint,
  meta,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  icon: React.ReactNode;
  title: string;
  hint: string;
  meta?: React.ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="cx-rf-control-row">
      <span className={`cx-rf-control-icon${checked ? " cx-rf-control-icon--on" : ""}`} aria-hidden="true">
        {icon}
      </span>
      <div className="cx-rf-control-copy">
        <div className="cx-rf-control-title-line">
          <label id={`${id}-label`} htmlFor={id}>
            {title}
          </label>
          {meta}
        </div>
        <p id={`${id}-hint`}>{hint}</p>
      </div>
      <button
        id={id}
        className="cx-rf-switch"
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
  const tr = useCallback((cn: string, en: string) => (zh ? cn : en), [zh]);
  const id = useId();

  const [scoped, setScoped] = useState<ScopedStatus | null>(null);
  const [optimisticSettings, setOptimisticSettings] = useState<RoutingSettings | null>(null);
  const [listenDraft, setListenDraft] = useState<ListenDraft | null>(null);
  const [tuningDraft, setTuningDraft] = useState<TuningDraft | null>(null);

  const [loading, setLoading] = useState(false);
  const [syncState, setSyncState] = useState<"idle" | "saving" | "saved">("idle");
  const [syncLabel, setSyncLabel] = useState("");
  const [resetting, setResetting] = useState<string | null>(null);
  const [preflighting, setPreflighting] = useState(false);
  const [preflightMap, setPreflightMap] = useState<Record<string, QueuePreflightItem>>({});
  const [copiedEndpoint, setCopiedEndpoint] = useState(false);

  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [eventsOpen, setEventsOpen] = useState(false);

  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  const [loadWarning, setLoadWarning] = useState("");
  const [actionError, setActionError] = useState("");
  const [refreshTick, setRefreshTick] = useState(0);

  const mountedRef = useRef(true);
  const activeRef = useRef(active);
  const configDirRef = useRef(configDir);
  const scopeGenRef = useRef(0);
  const pollGenRef = useRef(0);
  const scopedRef = useRef(scoped);
  const committingRef = useRef(false);
  const resettingRef = useRef(false);
  const queuedCommitRef = useRef<CommitJob | null>(null);
  const latestDesiredRef = useRef<RoutingSettings | null>(null);
  const savedBadgeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tuningDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const listenDraftRef = useRef(listenDraft);
  const tuningDraftRef = useRef(tuningDraft);
  const onChangeRef = useRef(onChange);

  activeRef.current = active;
  configDirRef.current = configDir;
  scopedRef.current = scoped;
  listenDraftRef.current = listenDraft;
  tuningDraftRef.current = tuningDraft;
  onChangeRef.current = onChange;

  const showSavedFeedback = useCallback(
    (label?: string) => {
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
      setSyncState("saved");
      setSyncLabel(label || tr("已生效", "Saved"));
      savedBadgeTimerRef.current = setTimeout(() => {
        if (mountedRef.current) {
          setSyncState((prev) => (prev === "saved" ? "idle" : prev));
        }
      }, 2600);
    },
    [tr],
  );

  const syncServerStatus = useCallback((nextStatus: FailoverStatus, dir: string, forceSyncDrafts = false) => {
    const prevStatus = scopedRef.current?.dir === dir ? scopedRef.current.status : null;
    scopedRef.current = { dir, status: nextStatus };
    setScoped({ dir, status: nextStatus });

    const nextListen = extractListenDraft(nextStatus.settings);
    const prevListen = prevStatus ? extractListenDraft(prevStatus.settings) : null;
    setListenDraft((current) => {
      if (forceSyncDrafts || !current || !prevListen || sameListenDraft(current, prevListen)) {
        listenDraftRef.current = nextListen;
        return nextListen;
      }
      return current;
    });

    const nextTuning = extractTuningDraft(nextStatus.settings);
    const prevTuning = prevStatus ? extractTuningDraft(prevStatus.settings) : null;
    setTuningDraft((current) => {
      if (forceSyncDrafts || !current || !prevTuning || sameTuningDraft(current, prevTuning)) {
        tuningDraftRef.current = nextTuning;
        return nextTuning;
      }
      return current;
    });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedBadgeTimerRef.current) clearTimeout(savedBadgeTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (tuningDebounceRef.current) clearTimeout(tuningDebounceRef.current);
    };
  }, []);

  useEffect(() => {
    scopeGenRef.current += 1;
    queuedCommitRef.current = null;
    latestDesiredRef.current = null;
    listenDraftRef.current = null;
    tuningDraftRef.current = null;
    if (tuningDebounceRef.current) clearTimeout(tuningDebounceRef.current);
    setOptimisticSettings(null);
    setListenDraft(null);
    setTuningDraft(null);
    setLoadWarning("");
    setActionError("");
    setSyncState("idle");
    setSyncLabel("");
    setPreflightMap({});
    setPickerOpen(false);
    setPickerQuery("");
  }, [configDir]);

  useEffect(() => {
    const version = ++pollGenRef.current;
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const valid = () =>
      mountedRef.current &&
      pollGenRef.current === version &&
      activeRef.current &&
      configDirRef.current === configDir;
    const scheduleNext = () => {
      if (timer) clearTimeout(timer);
      if (valid() && !document.hidden) {
        timer = setTimeout(() => void load(), 5000);
      }
    };
    const load = async () => {
      if (!valid() || document.hidden) return;
      if (committingRef.current || resettingRef.current) {
        scheduleNext();
        return;
      }
      setLoading(scopedRef.current?.dir !== configDir);
      try {
        const nextStatus = await invoke<FailoverStatus>("get_provider_failover", {
          configDir: configDir || null,
        });
        if (!valid()) return;
        syncServerStatus(nextStatus, configDir, false);
        setLoadWarning("");
      } catch (error) {
        if (valid()) setLoadWarning(errorText(error));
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
      if (valid() && !committingRef.current && !resettingRef.current) {
        void load();
      }
    })
      .then((fn) => {
        if (valid()) unlistenRouting = fn;
        else fn();
      })
      .catch(() => {
        /* non-Tauri browser preview */
      });
    void load();
    return () => {
      ++pollGenRef.current;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      unlistenRouting?.();
    };
  }, [active, configDir, refreshTick, syncServerStatus]);

  const commitImmediately = useCallback(
    (
      nextSettings: RoutingSettings,
      options?: {
        feedback?: string;
        syncListen?: boolean;
        syncTuning?: boolean;
        rollbackTuningOnError?: boolean;
      },
    ) => {
      if (!activeRef.current) return;
      const scopeGen = scopeGenRef.current;
      const targetDir = configDirRef.current;

      latestDesiredRef.current = nextSettings;
      setOptimisticSettings(nextSettings);
      setActionError("");
      setSyncState("saving");
      setSyncLabel(tr("正在应用…", "Applying…"));

      queuedCommitRef.current = {
        scopeGen,
        targetDir,
        settings: nextSettings,
        feedback: options?.feedback,
        syncListen: options?.syncListen,
        syncTuning: options?.syncTuning,
        rollbackTuningOnError: options?.rollbackTuningOnError,
      };
      if (committingRef.current) return;

      const drain = async () => {
        committingRef.current = true;
        let sawStaleScope = false;
        try {
          do {
            let shouldNotifyParent = false;
            let notifyScopeGen = -1;
            while (queuedCommitRef.current) {
              if (!mountedRef.current) return;
              const job = queuedCommitRef.current;
              queuedCommitRef.current = null;
              if (job.scopeGen !== scopeGenRef.current) {
                sawStaleScope = true;
                continue;
              }
              try {
                const result = await invoke<FailoverStatus>("save_provider_failover", {
                  configDir: job.targetDir || null,
                  settings: job.settings,
                });
                if (!mountedRef.current) return;
                if (job.scopeGen !== scopeGenRef.current) {
                  sawStaleScope = true;
                  continue;
                }
                syncServerStatus(result, job.targetDir, false);
                if (job.syncListen) {
                  const syncedListen = extractListenDraft(result.settings);
                  listenDraftRef.current = syncedListen;
                  setListenDraft(syncedListen);
                }
                if (job.syncTuning) {
                  const syncedTuning = extractTuningDraft(result.settings);
                  tuningDraftRef.current = syncedTuning;
                  setTuningDraft(syncedTuning);
                }
                setLoadWarning("");
                shouldNotifyParent = true;
                notifyScopeGen = job.scopeGen;
                if (!queuedCommitRef.current) {
                  latestDesiredRef.current = null;
                  setOptimisticSettings(null);
                  showSavedFeedback(job.feedback);
                }
              } catch (error) {
                if (!mountedRef.current) return;
                if (job.scopeGen !== scopeGenRef.current) {
                  sawStaleScope = true;
                  continue;
                }
                queuedCommitRef.current = null;
                latestDesiredRef.current = null;
                setOptimisticSettings(null);
                if (job.rollbackTuningOnError) {
                  const fallback =
                    scopedRef.current?.dir === job.targetDir
                      ? extractTuningDraft(scopedRef.current.status.settings)
                      : null;
                  tuningDraftRef.current = fallback;
                  setTuningDraft(fallback);
                }
                setSyncState("idle");
                setActionError(errorText(error));
                // Resync authoritative server state after failure
                setRefreshTick((tick) => tick + 1);
                shouldNotifyParent = false;
              }
            }
            if (
              shouldNotifyParent &&
              mountedRef.current &&
              scopeGenRef.current === notifyScopeGen
            ) {
              try {
                await onChangeRef.current?.();
              } catch {
                /* Later status read remains authoritative. */
              }
            }
          } while (mountedRef.current && queuedCommitRef.current);
        } finally {
          committingRef.current = false;
          if (sawStaleScope && mountedRef.current) {
            setRefreshTick((tick) => tick + 1);
          }
        }
      };

      void drain();
    },
    [showSavedFeedback, syncServerStatus, tr],
  );

  const status = scoped?.dir === configDir ? scoped.status : null;
  const effectiveSettings = optimisticSettings ?? status?.settings ?? null;

  const providers = useMemo(
    () => status?.providers.filter((provider) => !provider.official) ?? [],
    [status],
  );
  const eligibleProviders = useMemo(
    () => providers.filter((provider) => provider.eligible),
    [providers],
  );
  const eligibleIds = useMemo(
    () => eligibleProviders.map((provider) => provider.id),
    [eligibleProviders],
  );

  const selected = effectiveSettings?.providerIds ?? [];
  const candidates = useMemo(
    () => providers.filter((provider) => !selected.includes(provider.id)),
    [providers, selected],
  );
  const eligibleCandidates = useMemo(
    () => candidates.filter((provider) => provider.eligible),
    [candidates],
  );
  const invalidQueueIds = useMemo(
    () =>
      selected.filter((item) => !providers.find((provider) => provider.id === item)?.eligible),
    [selected, providers],
  );

  const filteredCandidates = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return candidates;
    return candidates.filter(
      (provider) =>
        provider.providerName.toLowerCase().includes(q) ||
        provider.model.toLowerCase().includes(q) ||
        (provider.baseUrl ?? "").toLowerCase().includes(q),
    );
  }, [candidates, pickerQuery]);

  // Listen & tuning validation (for Advanced card inputs only)
  const effectiveListen = useMemo(
    () =>
      listenDraft ??
      (effectiveSettings
        ? extractListenDraft(effectiveSettings)
        : { listenAddress: "127.0.0.1", listenPort: "15721" }),
    [listenDraft, effectiveSettings],
  );
  const effectiveTuning = useMemo(
    () =>
      tuningDraft ??
      (effectiveSettings ? extractTuningDraft(effectiveSettings) : null),
    [tuningDraft, effectiveSettings],
  );

  const combinedDraft = useMemo(() => {
    if (!effectiveSettings || !effectiveTuning) return null;
    return {
      ...routingDraft(effectiveSettings),
      ...effectiveListen,
      ...effectiveTuning,
    };
  }, [effectiveSettings, effectiveListen, effectiveTuning]);

  const parsedAdvanced = useMemo(
    () => (combinedDraft ? parseRoutingDraft(combinedDraft) : null),
    [combinedDraft],
  );

  const savedListen = useMemo(
    () => (effectiveSettings ? extractListenDraft(effectiveSettings) : null),
    [effectiveSettings],
  );
  const savedTuning = useMemo(
    () => (effectiveSettings ? extractTuningDraft(effectiveSettings) : null),
    [effectiveSettings],
  );

  const listenDirty = Boolean(savedListen && !sameListenDraft(effectiveListen, savedListen));
  const tuningDirty = Boolean(
    savedTuning && effectiveTuning && !sameTuningDraft(effectiveTuning, savedTuning),
  );
  const listenHasError = Boolean(
    parsedAdvanced?.errors.listenAddress || parsedAdvanced?.errors.listenPort,
  );
  const tuningHasError = Boolean(
    parsedAdvanced && routingFields.some((field) => Boolean(parsedAdvanced.errors[field.key])),
  );

  const activePreset = effectiveTuning ? detectRoutingPreset(effectiveTuning) : "balanced";
  const showAdvanced = advancedOpen || listenHasError || tuningHasError;

  const getBaseSettings = () => latestDesiredRef.current ?? status?.settings ?? null;

  // --- Instant-Apply Actions ---
  const handleToggleRouter = (enabled: boolean) => {
    const base = getBaseSettings();
    if (!base) return;
    commitImmediately(buildRouterToggleSettings(base, enabled), {
      feedback: enabled
        ? tr("本地路由已启动", "Local router started")
        : tr("本地路由已停止", "Local router stopped"),
    });
  };

  const handleToggleTakeover = (enabled: boolean) => {
    const base = getBaseSettings();
    if (!base) return;
    commitImmediately(buildTakeoverToggleSettings(base, enabled), {
      feedback: enabled
        ? tr("已接管 Codex 配置", "Codex takeover enabled")
        : tr("已恢复 Codex 直连", "Restored direct mode"),
    });
  };

  const handleToggleAutoFailover = (enabled: boolean) => {
    const base = getBaseSettings();
    if (!base || !status) return;
    const outcome = buildAutoFailoverToggleSettings(base, enabled, {
      primaryId: status.primary?.id,
      primaryEligible: status.primary?.eligible,
      primaryOfficial: status.primary?.official,
      eligibleProviderIds: eligibleIds,
    });
    if (!outcome.settings) {
      setActionError(
        tr(
          "请先在“供应商”页面配置至少一家可用的 API 供应商。",
          "Add at least one usable API provider on the Providers page first.",
        ),
      );
      return;
    }
    commitImmediately(outcome.settings, {
      feedback: enabled
        ? tr("自动故障转移已开启", "Auto-failover enabled")
        : tr("自动故障转移已暂停", "Auto-failover paused"),
    });
  };

  const handleQuickEnable = () => {
    const base = getBaseSettings();
    if (!base || !status) return;
    const outcome = buildQuickEnableSettings(base, {
      primaryId: status.primary?.id,
      primaryEligible: status.primary?.eligible,
      primaryOfficial: status.primary?.official,
      eligibleProviderIds: eligibleIds,
    });
    if (!outcome.settings) {
      setActionError(
        tr(
          "请先在“供应商”页面配置至少一家可用的 API 供应商。",
          "Add at least one usable API provider on the Providers page first.",
        ),
      );
      return;
    }
    commitImmediately(outcome.settings, {
      feedback: tr("已一键开启容灾保护", "Failover protection active"),
    });
  };

  const updateQueue = (nextIds: string[], feedback: string) => {
    const base = getBaseSettings();
    if (!base) return;
    const { settings: next, autoPaused } = buildQueueUpdateSettings(base, nextIds, eligibleIds);
    commitImmediately(next, {
      feedback: autoPaused
        ? tr("队列已更新（自动切换已暂停）", "Queue updated (failover paused)")
        : feedback,
    });
  };

  const reorderQueue = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= selected.length ||
      toIndex >= selected.length
    ) {
      return;
    }
    const nextIds = [...selected];
    const [moved] = nextIds.splice(fromIndex, 1);
    nextIds.splice(toIndex, 0, moved);
    updateQueue(
      nextIds,
      toIndex === 0
        ? tr("已调整主用供应商", "Primary updated")
        : tr("优先级顺序已更新", "Priority updated"),
    );
  };

  const addProviderToQueue = (providerId: string) => {
    if (selected.includes(providerId) || selected.length >= 64) return;
    const remainingAfter = eligibleCandidates.filter((item) => item.id !== providerId).length;
    if (remainingAfter === 0) {
      setPickerOpen(false);
      setPickerQuery("");
    }
    updateQueue(
      [...selected, providerId],
      selected.length === 0
        ? tr("已设为主用供应商", "Added as primary")
        : tr("已添加备用供应商", "Backup added"),
    );
  };

  const addAllCandidates = () => {
    if (!eligibleCandidates.length || selected.length >= 64) return;
    setPickerOpen(false);
    setPickerQuery("");
    updateQueue(
      [...selected, ...eligibleCandidates.map((item) => item.id)].slice(0, 64),
      tr("已加入全部可用供应商", "Added all backups"),
    );
  };

  const removeProviderFromQueue = (providerId: string) => {
    updateQueue(
      selected.filter((item) => item !== providerId),
      tr("已从队列移除", "Removed from queue"),
    );
  };

  const cleanInvalidProviders = () => {
    const validOnly = selected.filter((item) => eligibleIds.includes(item));
    updateQueue(validOnly, tr("已清理不可用项", "Removed unavailable items"));
  };

  const handleSelectPreset = (presetId: RoutingPresetId) => {
    const base = getBaseSettings();
    if (!base) return;
    if (tuningDebounceRef.current) clearTimeout(tuningDebounceRef.current);
    const next = applyPresetToSettings(base, presetId);
    const presetMeta = routingPresets.find((p) => p.id === presetId);
    const nextTuning = extractTuningDraft(next);
    tuningDraftRef.current = nextTuning;
    setTuningDraft(nextTuning);
    commitImmediately(next, {
      syncTuning: true,
      rollbackTuningOnError: true,
      feedback: presetMeta
        ? tr(`已切换至「${presetMeta.zh}」`, `Applied "${presetMeta.en}"`)
        : tr("策略已应用", "Preset applied"),
    });
  };

  const commitListenDraft = () => {
    const base = getBaseSettings();
    const draft = listenDraftRef.current;
    if (!base || !draft) return;
    const parsed = parseRoutingDraft({ ...routingDraft(base), ...draft });
    if (!parsed.settings) return;
    if (
      parsed.settings.listenAddress === base.listenAddress &&
      parsed.settings.listenPort === base.listenPort
    ) {
      setListenDraft(extractListenDraft(base));
      return;
    }
    commitImmediately(
      {
        ...base,
        listenAddress: parsed.settings.listenAddress,
        listenPort: parsed.settings.listenPort,
      },
      {
        syncListen: true,
        feedback: status?.running
          ? tr("监听地址已热重启应用", "Listener rebound")
          : tr("监听地址已更新", "Listen address saved"),
      },
    );
  };

  const commitTuningDraft = useCallback(
    (overrideDraft?: TuningDraft) => {
      if (tuningDebounceRef.current) {
        clearTimeout(tuningDebounceRef.current);
        tuningDebounceRef.current = undefined;
      }
      const base = latestDesiredRef.current ?? scopedRef.current?.status.settings ?? null;
      const draft = overrideDraft ?? tuningDraftRef.current;
      if (!base || !draft) return;
      if (sameTuningDraft(draft, extractTuningDraft(base))) return;
      const parsed = parseRoutingDraft({ ...routingDraft(base), ...draft });
      if (!parsed.settings) return;
      commitImmediately(
        {
          ...base,
          maxRetries: parsed.settings.maxRetries,
          streamingFirstByteTimeout: parsed.settings.streamingFirstByteTimeout,
          streamingIdleTimeout: parsed.settings.streamingIdleTimeout,
          nonStreamingTimeout: parsed.settings.nonStreamingTimeout,
          circuitFailureThreshold: parsed.settings.circuitFailureThreshold,
          circuitSuccessThreshold: parsed.settings.circuitSuccessThreshold,
          circuitTimeoutSeconds: parsed.settings.circuitTimeoutSeconds,
          circuitErrorRateThreshold: parsed.settings.circuitErrorRateThreshold,
          circuitMinRequests: parsed.settings.circuitMinRequests,
        },
        {
          syncTuning: true,
          feedback: tr("熔断参数已应用", "Tuning applied"),
        },
      );
    },
    [commitImmediately, tr],
  );

  const handleTuningInputChange = (field: RoutingField, value: string) => {
    const current =
      tuningDraftRef.current ??
      (effectiveSettings ? extractTuningDraft(effectiveSettings) : null);
    if (!current) return;
    const nextDraft = { ...current, [field]: value };
    tuningDraftRef.current = nextDraft;
    setTuningDraft(nextDraft);
    setActionError("");
    if (tuningDebounceRef.current) clearTimeout(tuningDebounceRef.current);
    tuningDebounceRef.current = setTimeout(() => {
      if (mountedRef.current) commitTuningDraft(nextDraft);
    }, 900);
  };

  const resetHealth = async (providerId: string | null) => {
    if (resettingRef.current || !activeRef.current) return;
    const scopeGen = scopeGenRef.current;
    const targetDir = configDirRef.current;
    resettingRef.current = true;
    setResetting(providerId ?? "__all__");
    setActionError("");
    try {
      const result = await invoke<FailoverStatus>("reset_provider_failover_health", {
        configDir: targetDir || null,
        providerId,
      });
      if (mountedRef.current && scopeGenRef.current === scopeGen) {
        syncServerStatus(result, targetDir, false);
        showSavedFeedback(
          providerId
            ? tr("已恢复该节点", "Circuit reset")
            : tr("已重置全部熔断状态", "All breakers reset"),
        );
      }
    } catch (error) {
      if (mountedRef.current && scopeGenRef.current === scopeGen) {
        setActionError(errorText(error));
      }
    } finally {
      resettingRef.current = false;
      if (mountedRef.current) {
        setResetting(null);
      }
    }
  };

  const runQueuePreflight = async () => {
    if (preflighting || !selected.length) return;
    setPreflighting(true);
    setActionError("");
    try {
      const items = await invoke<QueuePreflightItem[]>("test_failover_queue", {
        configDir: configDir || null,
        providerIds: selected,
      });
      if (!mountedRef.current) return;
      const next: Record<string, QueuePreflightItem> = {};
      for (const item of items) next[item.id] = item;
      setPreflightMap(next);
      const okCount = items.filter((item) => item.ok).length;
      showSavedFeedback(
        tr(`预检完成 ${okCount}/${items.length}`, `Preflight ${okCount}/${items.length}`),
      );
    } catch (error) {
      if (mountedRef.current) setActionError(errorText(error));
    } finally {
      if (mountedRef.current) setPreflighting(false);
    }
  };

  const handleCopyEndpoint = async (address: string) => {
    try {
      await navigator.clipboard.writeText(address);
      setCopiedEndpoint(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopiedEndpoint(false);
      }, 1800);
    } catch {
      /* Clipboard unavailable in non-secure preview */
    }
  };

  const healthFor = (providerId: string) =>
    status?.runtime.providers.find((provider) => provider.id === providerId);

  const anyUnhealthy = Boolean(
    status?.runtime.providers.some(
      (item) => item.state !== "closed" || item.consecutiveFailures > 0 || item.failedRequests > 0,
    ),
  );

  const primary = status?.primary ?? null;
  const recentProvider =
    status?.runtime.lastProviderId === primary?.id
      ? primary
      : providers.find((provider) => provider.id === status?.runtime.lastProviderId);
  const recentLabel =
    recentProvider?.providerName ||
    (status?.runtime.lastProviderId
      ? status.runtime.lastProviderId.startsWith("official:")
        ? tr("官方账号", "Official account")
        : status.runtime.lastProviderId
      : "");

  const recentEvents = status?.runtime.recentEvents ?? [];
  const totalReq = status?.runtime.requestCount ?? 0;
  const successRate =
    totalReq > 0
      ? `${(((status?.runtime.successCount ?? 0) / totalReq) * 100).toFixed(0)}%`
      : "—";

  const presetBadgeLabel =
    activePreset === "custom"
      ? tr("自定义参数", "Custom")
      : (() => {
          const found = routingPresets.find((p) => p.id === activePreset);
          return found ? (zh ? found.zh : found.en) : tr("标准均衡", "Balanced");
        })();

  const endpointDisplay =
    status?.address?.replace(/^https?:\/\//, "").replace(/\/v1$/, "") ||
    (effectiveSettings
      ? formatListenHostPort(effectiveSettings.listenAddress, effectiveSettings.listenPort)
      : "127.0.0.1:15721");

  // Helpful subtle context note inside Hero card (never talks about "saving")
  const contextualHint = !effectiveSettings
    ? ""
    : effectiveSettings.autoFailoverEnabled && primary?.official
      ? tr(
          "当前使用官方账号登录，不参与 API 故障转移队列；切换到 API 供应商后自动按队列容灾。",
          "Official sign-in uses its own session and bypasses the failover queue. Switch to an API provider to activate failover.",
        )
      : effectiveSettings.autoFailoverEnabled && effectiveSettings.maxRetries === 0
        ? tr(
            "高级设置中的「最大重试次数」当前为 0，失败后不会尝试备用节点。",
            "Maximum retries is set to 0 in Advanced settings, so backups will not be tried.",
          )
        : effectiveSettings.autoFailoverEnabled &&
            selected.filter((item) => eligibleIds.includes(item)).length === 1 &&
            eligibleCandidates.length > 0
          ? tr(
              "队列目前只有 1 家供应商，再添加一家备用即可在主节点限流或异常时自动切换。",
              "Only 1 provider is queued. Add a backup below so requests can fail over automatically.",
            )
          : !primary?.eligible && !effectiveSettings.takeoverEnabled
            ? primary?.reason ||
              tr(
                "请先在「供应商」页面选择一家可用的供应商或登录官方账号。",
                "Select a usable provider or official account on the Providers page first.",
              )
            : "";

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

  const heroTone = status?.autoFailoverActive
    ? "protected"
    : status?.running && status.takeoverActive
      ? "routed"
      : status?.running
        ? "running"
        : "idle";

  const showQuickEnable = Boolean(
    status && !status.running && eligibleProviders.length > 0,
  );

  const showInlinePicker =
    (selected.length === 0 && candidates.length > 0) || pickerOpen;

  return (
    <section className="cx-failover" aria-busy={loading || syncState === "saving"}>
      {/* Clean Page Header with subtle live sync indicator */}
      <header className="cx-rf-header">
        <div className="cx-rf-header-copy">
          <h3>{tr("路由与故障转移", "Routing & failover")}</h3>
          <p>
            {tr(
              "本地路由负责协议转换与无感容灾；所有开关和队列调整均即时生效。",
              "Local proxy handles protocol bridging and seamless failover. All toggles and queue edits apply immediately.",
            )}
          </p>
        </div>
        <div className="cx-rf-header-actions">
          {syncState !== "idle" && (
            <span
              className={`cx-rf-sync-pill cx-rf-sync-pill--${syncState}`}
              role="status"
              aria-live="polite"
            >
              {syncState === "saving" ? (
                <Loader2 size={13} className="cx-page-spin" />
              ) : (
                <CheckCircle2 size={13} />
              )}
              <span>{syncLabel}</span>
            </span>
          )}
          <IconButton
            size="sm"
            label={tr("刷新运行状态", "Refresh routing status")}
            icon={<RefreshCw size={15} className={loading ? "cx-page-spin" : ""} />}
            disabled={loading || syncState === "saving"}
            onClick={() => setRefreshTick((value) => value + 1)}
          />
        </div>
      </header>

      {/* Top Inline Alert Banners (immediately visible, dismissible) */}
      {loadWarning && (
        <div className="cx-rf-alert cx-rf-alert--warning" role="status">
          <AlertCircle size={16} />
          <div className="cx-rf-alert-copy">
            {status && (
              <strong>
                {tr("状态刷新失败，当前显示上次数据", "Failed to refresh status; showing last snapshot")}
              </strong>
            )}
            <span>{loadWarning}</span>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setRefreshTick((v) => v + 1)}>
            {tr("重试", "Retry")}
          </Button>
        </div>
      )}

      {actionError && (
        <div className="cx-rf-alert cx-rf-alert--danger" role="alert">
          <AlertCircle size={16} />
          <div className="cx-rf-alert-copy">
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            className="cx-rf-alert-close"
            aria-label={tr("关闭提示", "Dismiss")}
            onClick={() => setActionError("")}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {!status || !effectiveSettings ? (
        loading ? (
          <div className="cx-rf-loading">
            <Loader2 size={18} className="cx-page-spin" />
            <span>{tr("正在读取路由状态…", "Loading routing status…")}</span>
          </div>
        ) : null
      ) : (
        <>
          {/* 1. Top Status & Quick-Control Hero Card */}
          <section className={`cx-rf-card cx-rf-hero cx-rf-hero--${heroTone}`}>
            <div className="cx-rf-hero-banner">
              <div className="cx-rf-hero-main">
                <div className="cx-rf-hero-status-line">
                  <span
                    className={`cx-rf-live-dot${status.running ? " cx-rf-live-dot--on" : ""}`}
                    aria-hidden="true"
                  />
                  <h4>
                    {status.autoFailoverActive
                      ? tr("自动故障转移保护中", "Automatic failover active")
                      : status.running && status.takeoverActive
                        ? tr("本地路由已接管 Codex", "Local proxy active for Codex")
                        : status.running
                          ? tr("本地路由运行中（未接管）", "Local router running (direct)")
                          : tr("本地路由未开启", "Local router is off")}
                  </h4>
                  <span
                    className={`cx-rf-badge ${status.takeoverActive ? "cx-rf-badge--green" : "cx-rf-badge--neutral"}`}
                  >
                    {status.takeoverActive ? tr("已接管 Codex", "Codex routed") : tr("Codex 直连", "Direct")}
                  </span>
                </div>

                <div className="cx-rf-hero-meta">
                  {status.running && status.address && (
                    <button
                      type="button"
                      className="cx-rf-endpoint-chip"
                      title={tr("点击复制本地代理地址", "Copy local proxy endpoint")}
                      onClick={() => void handleCopyEndpoint(status.address!)}
                    >
                      <code>{endpointDisplay}</code>
                      {copiedEndpoint ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  )}
                  <span className="cx-rf-meta-item">
                    {tr("当前主用：", "Active: ")}
                    <strong>{primary?.providerName || tr("未选择", "None")}</strong>
                    {primary?.official && (
                      <span className="cx-rf-mini-tag">{tr("官方账号", "Official")}</span>
                    )}
                  </span>
                </div>
              </div>

              <div className="cx-rf-hero-right">
                {status.running && (
                  <dl className="cx-rf-hero-metrics" aria-label={tr("实时指标", "Live metrics")}>
                    <div>
                      <dt>{tr("请求", "Requests")}</dt>
                      <dd>{totalReq.toLocaleString()}</dd>
                    </div>
                    <div>
                      <dt>{tr("成功率", "Success")}</dt>
                      <dd>{successRate}</dd>
                    </div>
                    <div>
                      <dt>{tr("已切换", "Failovers")}</dt>
                      <dd>{status.runtime.failoverCount.toLocaleString()}</dd>
                    </div>
                    <div>
                      <dt>{tr("运行", "Uptime")}</dt>
                      <dd>{formatUptime(status.runtime.uptimeSeconds, zh)}</dd>
                    </div>
                  </dl>
                )}

                {showQuickEnable && (
                  <Button
                    size="sm"
                    icon={<Sparkles size={14} />}
                    disabled={syncState === "saving"}
                    onClick={handleQuickEnable}
                  >
                    {tr("一键开启容灾", "Quick enable")}
                  </Button>
                )}
              </div>
            </div>

            {(status.message || status.runtime.lastError) && (
              <div className="cx-rf-runtime-strip">
                <AlertCircle size={14} />
                <span>{status.runtime.lastError || status.message}</span>
              </div>
            )}

            {/* Instant-Apply Primary Toggle Rows */}
            <div className="cx-rf-controls">
              <ControlSwitchRow
                id={`${id}-router`}
                icon={<Server size={17} />}
                title={tr("本地路由服务", "Local routing service")}
                hint={tr(
                  "启动本地 HTTP 代理，提供 Anthropic / Gemini / Chat Completions 协议转换与故障转移；关闭窗口后仍在托盘运行。",
                  "Run the local HTTP proxy required for protocol bridging and failover; stays running in the system tray.",
                )}
                meta={
                  status.running ? (
                    <span className="cx-rf-inline-pill cx-rf-inline-pill--green">
                      {tr("运行中", "Running")}
                    </span>
                  ) : null
                }
                checked={effectiveSettings.routerEnabled}
                onChange={handleToggleRouter}
              />

              <ControlSwitchRow
                id={`${id}-takeover`}
                icon={<ShieldCheck size={17} />}
                title={tr("接管 Codex 配置", "Codex config takeover")}
                hint={tr(
                  "将 Codex 请求自动指向本地代理，开启前自动备份原配置，关闭时无损还原。",
                  "Route Codex traffic through the local proxy with automatic config.toml backup and restore.",
                )}
                checked={effectiveSettings.takeoverEnabled}
                disabled={!effectiveSettings.takeoverEnabled && !primary?.eligible}
                onChange={handleToggleTakeover}
              />

              <ControlSwitchRow
                id={`${id}-auto`}
                icon={<Shuffle size={17} />}
                title={tr("自动故障转移", "Automatic failover")}
                hint={tr(
                  "主节点限流、报错或超时时，按下方优先级队列自动顺延到备用供应商，无需手动切换。",
                  "Automatically fall back through the priority queue below on rate limits, errors, or timeouts.",
                )}
                meta={
                  status.autoFailoverActive ? (
                    <span className="cx-rf-inline-pill cx-rf-inline-pill--blue">
                      {tr(`${selected.length} 节点保护中`, `${selected.length} queued`)}
                    </span>
                  ) : null
                }
                checked={effectiveSettings.autoFailoverEnabled}
                disabled={!effectiveSettings.autoFailoverEnabled && eligibleProviders.length === 0}
                onChange={handleToggleAutoFailover}
              />
            </div>

            {contextualHint && (
              <div className="cx-rf-hero-hint" role="status">
                <span>{contextualHint}</span>
              </div>
            )}
          </section>

          {/* 2. Failover Queue Card (Main Workspace) */}
          <section className="cx-rf-card cx-rf-queue-card">
            <div className="cx-rf-card-head">
              <div className="cx-rf-card-head-copy">
                <div className="cx-rf-card-title-row">
                  <h4>{tr("故障转移队列", "Failover queue")}</h4>
                  <span className="cx-rf-count-chip">
                    {selected.length} / 64
                  </span>
                </div>
                <p>
                  {tr(
                    "按「主用 → 备用 1 → 备用 2」依次尝试；拖拽左侧手柄即可调整顺序。",
                    "Tried in order from Primary → Backup 1 → Backup 2. Drag the handle to reorder.",
                  )}
                </p>
              </div>
              <div className="cx-rf-card-toolbar">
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
                    disabled={preflighting}
                    onClick={() => void runQueuePreflight()}
                  >
                    {preflighting ? tr("预检中…", "Checking…") : tr("连通预检", "Preflight")}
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
                    disabled={resetting !== null}
                    onClick={() => void resetHealth(null)}
                  >
                    {tr("重置全部熔断", "Reset all")}
                  </Button>
                )}
                {selected.length > 0 && candidates.length > 0 && selected.length < 64 && (
                  <Button
                    size="sm"
                    variant={pickerOpen ? "secondary" : "primary"}
                    icon={pickerOpen ? <X size={14} /> : <Plus size={14} />}
                    onClick={() => {
                      setPickerOpen((prev) => !prev);
                      setPickerQuery("");
                    }}
                  >
                    {pickerOpen ? tr("收起列表", "Close") : tr("添加备用供应商", "Add backup")}
                  </Button>
                )}
              </div>
            </div>

            {invalidQueueIds.length > 0 && (
              <div className="cx-rf-inline-banner cx-rf-inline-banner--danger">
                <AlertCircle size={15} />
                <span>
                  {tr(
                    `队列中有 ${invalidQueueIds.length} 家供应商已被删除或配置不完整，建议清理以保证切换正常。`,
                    `${invalidQueueIds.length} queued provider(s) are deleted or incomplete.`,
                  )}
                </span>
                <Button size="sm" variant="secondary" onClick={cleanInvalidProviders}>
                  {tr("一键清理", "Clean up")}
                </Button>
              </div>
            )}

            <div className="cx-rf-queue-body">
              {selected.length === 0 ? (
                <div className="cx-rf-empty">
                  <div className="cx-rf-empty-icon" aria-hidden="true">
                    <Shuffle size={20} />
                  </div>
                  <strong>{tr("尚未配置故障转移队列", "No providers in the failover queue yet")}</strong>
                  <p>
                    {eligibleCandidates.length > 0
                      ? tr(
                          "点击下方任意供应商即可立即加入队列，排在第一位将作为主用节点。",
                          "Pick providers below to build your fallback chain. The first item becomes Primary.",
                        )
                      : tr(
                          "暂无可用的 API 供应商。请先在「供应商」页面添加第三方 API 供应商。",
                          "No eligible API providers found. Add API providers on the Providers page first.",
                        )}
                  </p>
                </div>
              ) : (
                <ol className="cx-rf-queue-list">
                  {selected.map((providerId, index) => {
                    const provider = providers.find((item) => item.id === providerId);
                    const health = healthFor(providerId);
                    const preflight = preflightMap[providerId];
                    const host = formatProviderHost(provider?.baseUrl);
                    const isPrimarySlot = index === 0;
                    const isInvalid = !provider?.eligible;
                    const canResetRow = Boolean(
                      health &&
                        (health.state !== "closed" ||
                          health.consecutiveFailures > 0 ||
                          health.failedRequests > 0),
                    );
                    const healthTitle = health
                      ? tr(
                          `连续失败 ${health.consecutiveFailures} 次 · 累计失败 ${health.failedRequests}/${health.totalRequests}${health.lastStatus ? ` · 最近 HTTP ${health.lastStatus}` : ""}`,
                          `${health.consecutiveFailures} consecutive failures · ${health.failedRequests}/${health.totalRequests} failed${health.lastStatus ? ` · Last HTTP ${health.lastStatus}` : ""}`,
                        )
                      : undefined;

                    return (
                      <li
                        key={providerId}
                        draggable
                        onDragStart={(event) => {
                          setDragIndex(index);
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData("text/plain", String(index));
                        }}
                        onDragOver={(event) => {
                          event.preventDefault();
                          event.dataTransfer.dropEffect = "move";
                          if (dragOverIndex !== index) setDragOverIndex(index);
                        }}
                        onDragLeave={() => {
                          if (dragOverIndex === index) setDragOverIndex(null);
                        }}
                        onDrop={(event) => {
                          event.preventDefault();
                          if (dragIndex !== null && dragIndex !== index) {
                            reorderQueue(dragIndex, index);
                          }
                          setDragIndex(null);
                          setDragOverIndex(null);
                        }}
                        onDragEnd={() => {
                          setDragIndex(null);
                          setDragOverIndex(null);
                        }}
                        className={[
                          "cx-rf-queue-item",
                          isPrimarySlot ? "cx-rf-queue-item--primary" : "",
                          isInvalid ? "cx-rf-queue-item--invalid" : "",
                          dragIndex === index ? "cx-rf-queue-item--dragging" : "",
                          dragOverIndex === index && dragIndex !== index
                            ? "cx-rf-queue-item--dragover"
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                      >
                        <span
                          className="cx-rf-drag-handle"
                          aria-hidden="true"
                          title={tr("拖拽调整顺序", "Drag to reorder")}
                        >
                          <GripVertical size={15} />
                        </span>

                        <span
                          className={`cx-rf-rank ${isPrimarySlot ? "cx-rf-rank--primary" : ""}`}
                        >
                          {isPrimarySlot
                            ? tr("主用", "Primary")
                            : tr(`备用 ${index}`, `Backup ${index}`)}
                        </span>

                        <div className="cx-rf-item-info">
                          <div className="cx-rf-item-title-row">
                            <strong>
                              {provider?.providerName || tr("供应商已删除", "Deleted provider")}
                            </strong>
                            {provider?.model && !isInvalid && (
                              <code className="cx-rf-model-tag">{provider.model}</code>
                            )}
                          </div>
                          <span
                            className={`cx-rf-item-sub${isInvalid ? " cx-rf-item-sub--error" : ""}`}
                            title={provider?.baseUrl || provider?.reason || undefined}
                          >
                            {isInvalid
                              ? provider?.reason ||
                                tr("该供应商已不可用，请移除或修复配置。", "Unavailable provider. Remove or fix config.")
                              : host || provider?.baseUrl || "—"}
                          </span>
                        </div>

                        <div className="cx-rf-item-status">
                          {preflight && (
                            <span
                              className={`cx-rf-preflight ${preflight.ok ? "cx-rf-preflight--ok" : "cx-rf-preflight--fail"}`}
                              title={preflight.message}
                            >
                              {preflight.ok
                                ? `${preflight.status ?? 200} · ${preflight.durationMs}ms`
                                : preflight.status
                                  ? `HTTP ${preflight.status}`
                                  : tr("不可达", "Failed")}
                            </span>
                          )}

                          {status.running && health ? (
                            <span
                              className={`cx-rf-health cx-rf-health--${health.state}`}
                              title={healthTitle}
                            >
                              <i />
                              {health.state === "open"
                                ? `${tr("已熔断", "Tripped")} ${Math.ceil(health.cooldownSeconds)}s`
                                : health.state === "half_open"
                                  ? tr("探测中", "Probing")
                                  : tr("健康", "Healthy")}
                              {health.lastStatus && health.state !== "closed"
                                ? ` · ${health.lastStatus}`
                                : ""}
                            </span>
                          ) : (
                            <span className="cx-rf-health cx-rf-health--idle">
                              <i />
                              {tr("待命", "Standby")}
                            </span>
                          )}

                          {canResetRow && (
                            <button
                              type="button"
                              className="cx-rf-recover-btn"
                              disabled={resetting !== null}
                              onClick={() => void resetHealth(providerId)}
                            >
                              <RotateCcw
                                size={12}
                                className={resetting === providerId ? "cx-page-spin" : ""}
                              />
                              <span>{tr("恢复", "Reset")}</span>
                            </button>
                          )}
                        </div>

                        <div className="cx-rf-item-actions">
                          {index > 0 && (
                            <IconButton
                              size="sm"
                              variant="ghost"
                              label={`${tr("置顶为主用", "Promote to primary")} ${provider?.providerName || ""}`}
                              icon={<ChevronsUp size={15} />}
                              onClick={() => reorderQueue(index, 0)}
                            />
                          )}
                          <IconButton
                            size="sm"
                            variant="ghost"
                            label={`${tr("上移", "Move up")} ${provider?.providerName || ""}`}
                            icon={<ArrowUp size={15} />}
                            disabled={index === 0}
                            onClick={() => reorderQueue(index, index - 1)}
                          />
                          <IconButton
                            size="sm"
                            variant="ghost"
                            label={`${tr("下移", "Move down")} ${provider?.providerName || ""}`}
                            icon={<ArrowDown size={15} />}
                            disabled={index === selected.length - 1}
                            onClick={() => reorderQueue(index, index + 1)}
                          />
                          <IconButton
                            size="sm"
                            variant="ghost"
                            className="cx-rf-remove-btn"
                            label={`${tr("移除", "Remove")} ${provider?.providerName || ""}`}
                            icon={<Trash2 size={15} />}
                            onClick={() => removeProviderFromQueue(providerId)}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}

              {/* Effortless One-Click Add Backup Picker */}
              {candidates.length > 0 && selected.length < 64 && (
                showInlinePicker ? (
                  <div className="cx-rf-picker">
                    <div className="cx-rf-picker-head">
                      <span className="cx-rf-picker-label">
                        {selected.length === 0
                          ? tr("选择要加入队列的供应商（点击即添加）", "Click a provider to add it immediately")
                          : tr(`可选备用供应商 (${eligibleCandidates.length})`, `Available backups (${eligibleCandidates.length})`)}
                      </span>
                      <div className="cx-rf-picker-tools">
                        {candidates.length > 5 && (
                          <div className="cx-rf-picker-search">
                            <Search size={13} />
                            <input
                              type="text"
                              value={pickerQuery}
                              placeholder={tr("筛选名称或模型…", "Filter by name or model…")}
                              onChange={(event) => setPickerQuery(event.target.value)}
                            />
                          </div>
                        )}
                        {eligibleCandidates.length > 1 && (
                          <Button size="sm" variant="secondary" icon={<Plus size={13} />} onClick={addAllCandidates}>
                            {tr(`全部加入 (${eligibleCandidates.length})`, `Add all (${eligibleCandidates.length})`)}
                          </Button>
                        )}
                        {selected.length > 0 && (
                          <button
                            type="button"
                            className="cx-rf-text-btn"
                            onClick={() => {
                              setPickerOpen(false);
                              setPickerQuery("");
                            }}
                          >
                            {tr("收起", "Done")}
                          </button>
                        )}
                      </div>
                    </div>

                    {filteredCandidates.length === 0 ? (
                      <p className="cx-rf-picker-empty">
                        {tr("没有匹配的供应商。", "No matching providers.")}
                      </p>
                    ) : (
                      <div className="cx-rf-picker-grid">
                        {filteredCandidates.map((provider) => {
                          const host = formatProviderHost(provider.baseUrl);
                          return (
                            <button
                              key={provider.id}
                              type="button"
                              className="cx-rf-candidate"
                              disabled={!provider.eligible}
                              title={provider.reason || provider.baseUrl || undefined}
                              onClick={() => addProviderToQueue(provider.id)}
                            >
                              <div className="cx-rf-candidate-copy">
                                <div className="cx-rf-candidate-title">
                                  <strong>{provider.providerName}</strong>
                                  {provider.model && provider.eligible && (
                                    <code>{provider.model}</code>
                                  )}
                                </div>
                                <small>
                                  {provider.eligible
                                    ? host || provider.baseUrl || "—"
                                    : provider.reason}
                                </small>
                              </div>
                              <span className="cx-rf-candidate-plus" aria-hidden="true">
                                <Plus size={15} />
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <button
                    type="button"
                    className="cx-rf-add-trigger"
                    onClick={() => setPickerOpen(true)}
                  >
                    <Plus size={15} />
                    <span>
                      {eligibleCandidates.length > 0
                        ? tr(
                            `添加备用供应商（还有 ${eligibleCandidates.length} 家可用）`,
                            `Add backup provider (${eligibleCandidates.length} available)`,
                          )
                        : tr(
                            `查看未就绪供应商（${candidates.length} 家待完善配置）`,
                            `View unready providers (${candidates.length} need setup)`,
                          )}
                    </span>
                  </button>
                )
              )}

              {selected.length > 0 && candidates.length === 0 && (
                <p className="cx-rf-queue-footnote">
                  {tr(
                    "全部可用 API 供应商已加入队列；使用默认模型时备用节点自动使用各自默认模型。",
                    "All eligible API providers are queued. Default-model requests automatically map to each backup's default model.",
                  )}
                </p>
              )}
            </div>
          </section>

          {/* 3. Collapsible Advanced & Circuit Breaker Card (collapsed by default!) */}
          <section className="cx-rf-card cx-rf-collapsible">
            <button
              type="button"
              className="cx-rf-disclosure-trigger"
              aria-expanded={showAdvanced}
              onClick={() => setAdvancedOpen((prev) => !prev)}
            >
              <span className="cx-rf-disclosure-icon" aria-hidden="true">
                <SlidersHorizontal size={16} />
              </span>
              <div className="cx-rf-disclosure-copy">
                <strong>{tr("高级设置与熔断策略", "Advanced & circuit breaker")}</strong>
                <span>
                  {tr(
                    "策略预设、监听端口、超时与熔断恢复参数",
                    "Strategy presets, local listen port, timeouts, and circuit breaker thresholds",
                  )}
                </span>
              </div>
              <div className="cx-rf-disclosure-pills">
                <span className="cx-rf-summary-chip">{presetBadgeLabel}</span>
                <span className="cx-rf-summary-chip cx-rf-summary-chip--mono">
                  {formatListenHostPort(effectiveSettings.listenAddress, effectiveSettings.listenPort)}
                </span>
                {(listenDirty || tuningDirty) && (
                  <span className="cx-rf-summary-chip cx-rf-summary-chip--accent">
                    {tr("编辑中", "Editing")}
                  </span>
                )}
              </div>
              <span className="cx-rf-chevron" aria-hidden="true">
                {showAdvanced ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </span>
            </button>

            {showAdvanced && effectiveTuning && (
              <div className="cx-rf-advanced-body">
                {/* 3a. Strategy Presets (Instant 1-click apply) */}
                <div className="cx-rf-adv-section">
                  <div className="cx-rf-adv-section-head">
                    <div>
                      <h5>{tr("容灾策略预设", "Failover presets")}</h5>
                      <p>
                        {tr(
                          "点击预设立即应用并生效，也可在下方微调任意单项参数。",
                          "Click a preset to apply immediately, or fine-tune individual fields below.",
                        )}
                      </p>
                    </div>
                    {activePreset !== "balanced" && (
                      <button
                        type="button"
                        className="cx-rf-text-btn"
                        data-skip-tuning-blur="true"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => handleSelectPreset("balanced")}
                      >
                        {tr("恢复标准均衡", "Reset to balanced")}
                      </button>
                    )}
                  </div>
                  <div className="cx-rf-presets">
                    {routingPresets.map((preset) => {
                      const isSelected = activePreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          className={`cx-rf-preset${isSelected ? " cx-rf-preset--active" : ""}`}
                          aria-pressed={isSelected}
                          data-skip-tuning-blur="true"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => handleSelectPreset(preset.id)}
                        >
                          <div className="cx-rf-preset-top">
                            <strong>{zh ? preset.zh : preset.en}</strong>
                            <span className="cx-rf-preset-tag">
                              {isSelected && <Check size={12} />}
                              {zh ? preset.summaryZh : preset.summaryEn}
                            </span>
                          </div>
                          <small>{zh ? preset.descZh : preset.descEn}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 3b. Local Listener Address & Port */}
                <div className="cx-rf-adv-section">
                  <div className="cx-rf-adv-section-head">
                    <div>
                      <h5>{tr("本地监听地址与端口", "Local listener")}</h5>
                      <p>
                        {tr(
                          "默认仅绑定本机 127.0.0.1；修改后点击右侧应用即可热重启监听。",
                          "Binds locally to 127.0.0.1 by default. Apply changes to rebind the listener.",
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="cx-rf-listen-row">
                    <label htmlFor={`${id}-listen-address`}>
                      <span>{tr("监听地址", "Listen address")}</span>
                      <input
                        id={`${id}-listen-address`}
                        value={effectiveListen.listenAddress}
                        aria-invalid={Boolean(parsedAdvanced?.errors.listenAddress)}
                        spellCheck={false}
                        onChange={(event) => {
                          setListenDraft({
                            ...effectiveListen,
                            listenAddress: event.target.value,
                          });
                          setActionError("");
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && listenDirty && !listenHasError) {
                            event.preventDefault();
                            commitListenDraft();
                          }
                        }}
                      />
                      <small className={parsedAdvanced?.errors.listenAddress ? "cx-rf-error-text" : ""}>
                        {parsedAdvanced?.errors.listenAddress
                          ? tr("请输入有效 IPv4、IPv6 或 localhost", "Enter valid IPv4, IPv6, or localhost")
                          : tr("支持 IPv4 / IPv6 / localhost", "IPv4 / IPv6 / localhost")}
                      </small>
                    </label>

                    <label htmlFor={`${id}-listen-port`}>
                      <span>{tr("监听端口", "Port")}</span>
                      <input
                        id={`${id}-listen-port`}
                        type="number"
                        min={1024}
                        max={65535}
                        value={effectiveListen.listenPort}
                        aria-invalid={Boolean(parsedAdvanced?.errors.listenPort)}
                        onChange={(event) => {
                          setListenDraft({
                            ...effectiveListen,
                            listenPort: event.target.value,
                          });
                          setActionError("");
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && listenDirty && !listenHasError) {
                            event.preventDefault();
                            commitListenDraft();
                          }
                        }}
                      />
                      <small className={parsedAdvanced?.errors.listenPort ? "cx-rf-error-text" : ""}>
                        {parsedAdvanced?.errors.listenPort
                          ? tr("端口范围 1024–65535", "Range: 1024–65535")
                          : "1024–65535"}
                      </small>
                    </label>

                    <div className="cx-rf-listen-actions">
                      {listenDirty && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setListenDraft(extractListenDraft(effectiveSettings))}
                        >
                          {tr("还原", "Revert")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant={listenDirty ? "primary" : "secondary"}
                        disabled={!listenDirty || listenHasError}
                        onClick={commitListenDraft}
                      >
                        {status.running
                          ? tr("应用并重启监听", "Apply & rebind")
                          : tr("应用端口", "Apply")}
                      </Button>
                    </div>
                  </div>
                </div>

                {/* 3c. Fine-Grained Timeouts & Circuit Breaker */}
                <div className="cx-rf-adv-section">
                  <div className="cx-rf-adv-section-head">
                    <div>
                      <h5>{tr("超时与熔断微调", "Timeouts & circuit breaker")}</h5>
                      <p>
                        {tr(
                          "遇到 429 限流、5xx 异常或网络/超时错误自动切换；4xx 参数错误直接返回。输入失焦或按回车自动保存。",
                          "Fails over on HTTP 429, 5xx, network errors, and timeouts (4xx client errors pass through). Saves automatically on blur or Enter.",
                        )}
                      </p>
                    </div>
                    {tuningDirty && (
                      <div className="cx-rf-inline-actions">
                        <Button
                          size="sm"
                          variant="ghost"
                          data-skip-tuning-blur="true"
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => {
                            if (tuningDebounceRef.current) clearTimeout(tuningDebounceRef.current);
                            const reverted = extractTuningDraft(effectiveSettings);
                            tuningDraftRef.current = reverted;
                            setTuningDraft(reverted);
                          }}
                        >
                          {tr("撤销", "Revert")}
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          data-skip-tuning-blur="true"
                          disabled={tuningHasError}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => commitTuningDraft()}
                        >
                          {tr("立即应用", "Apply now")}
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className="cx-rf-tuning-groups">
                    {(["retry", "timeout", "recovery"] as const).map((group) => (
                      <div
                        key={group}
                        className={`cx-rf-field-group cx-rf-field-group--${group}`}
                      >
                        <h6>
                          {group === "retry"
                            ? tr("重试与触发", "Retries & trip threshold")
                            : group === "timeout"
                              ? tr("超时控制", "Timeouts")
                              : tr("熔断与半开探测", "Cooldown & half-open recovery")}
                        </h6>
                        <div className="cx-rf-field-grid">
                          {routingFields
                            .filter((field) => field.group === group)
                            .map((field) => {
                              const err = parsedAdvanced?.errors[field.key];
                              return (
                                <label key={field.key} htmlFor={`${id}-${field.key}`}>
                                  <span>{zh ? field.zh : field.en}</span>
                                  <div className="cx-failover-field-input">
                                    <input
                                      id={`${id}-${field.key}`}
                                      type="number"
                                      min={field.min}
                                      max={field.max}
                                      step={field.key === "circuitErrorRateThreshold" ? "any" : 1}
                                      value={effectiveTuning[field.key]}
                                      aria-invalid={Boolean(err)}
                                      aria-describedby={`${id}-${field.key}-hint`}
                                      onChange={(event) =>
                                        handleTuningInputChange(field.key, event.target.value)
                                      }
                                      onBlur={(event) => {
                                        if (
                                          event.relatedTarget instanceof Element &&
                                          event.relatedTarget.closest("[data-skip-tuning-blur='true']")
                                        ) {
                                          return;
                                        }
                                        commitTuningDraft();
                                      }}
                                      onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                          event.preventDefault();
                                          commitTuningDraft();
                                        }
                                      }}
                                    />
                                    <span>{zh ? field.unitZh : field.unitEn}</span>
                                  </div>
                                  <small
                                    id={`${id}-${field.key}-hint`}
                                    className={err ? "cx-rf-error-text" : ""}
                                  >
                                    {err
                                      ? tr(
                                          `范围：${field.min}–${field.max}${field.key === "circuitErrorRateThreshold" ? "" : "（整数）"}`,
                                          `Range: ${field.min}–${field.max}${field.key === "circuitErrorRateThreshold" ? "" : " (integer)"}`,
                                        )
                                      : zh
                                        ? `${field.hintZh} (${field.min}–${field.max})`
                                        : `${field.hintEn} (${field.min}–${field.max})`}
                                  </small>
                                </label>
                              );
                            })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 4. Collapsible Recent Routing Events Card */}
          <section className="cx-rf-card cx-rf-collapsible">
            <button
              type="button"
              className="cx-rf-disclosure-trigger"
              aria-expanded={eventsOpen}
              onClick={() => setEventsOpen((prev) => !prev)}
            >
              <span className="cx-rf-disclosure-icon" aria-hidden="true">
                <Activity size={16} />
              </span>
              <div className="cx-rf-disclosure-copy">
                <strong>{tr("最近路由日志", "Recent routing events")}</strong>
                <span>
                  {recentLabel
                    ? tr(`最近命中：${recentLabel}`, `Last served by: ${recentLabel}`)
                    : tr("展示最新 20 条转发与自动切换记录", "Shows the latest 20 forwarding & failover events")}
                </span>
              </div>
              <div className="cx-rf-disclosure-pills">
                <span className="cx-rf-summary-chip">
                  {recentEvents.length > 0
                    ? tr(`${recentEvents.length} 条记录`, `${recentEvents.length} events`)
                    : tr("暂无记录", "No events")}
                </span>
              </div>
              <span className="cx-rf-chevron" aria-hidden="true">
                {eventsOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
              </span>
            </button>

            {eventsOpen && (
              <div className="cx-rf-events-body">
                {recentEvents.length === 0 ? (
                  <p className="cx-rf-events-empty">
                    {tr(
                      "暂无请求记录。开启路由并在 Codex 发起对话后，这里会实时展示每次命中与自动切换详情。",
                      "No requests yet. Enable routing and send a prompt in Codex to see live hits and failovers here.",
                    )}
                  </p>
                ) : (
                  <ul className="cx-rf-event-list">
                    {recentEvents.map((event, idx) => (
                      <li key={`${event.timestamp}-${event.providerId}-${idx}`}>
                        <span className={`cx-rf-event-badge cx-rf-event-badge--${event.outcome}`}>
                          {outcomeLabel(event.outcome)}
                        </span>
                        <strong className="cx-rf-event-provider">{event.providerName}</strong>
                        {event.status !== null && (
                          <code className="cx-rf-event-status">HTTP {event.status}</code>
                        )}
                        {event.durationMs > 0 && (
                          <span className="cx-rf-event-ms">{event.durationMs}ms</span>
                        )}
                        {event.detail && (
                          <span className="cx-rf-event-detail">{event.detail}</span>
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
            )}
          </section>

          <p className="cx-rf-footnote">
            {tr(
              "提示：回复已开始流式输出后不会重复发送；关闭主窗口后路由会在系统托盘保持运行，完全退出 Codex-X 后停止。",
              "Note: Started streamed replies are never replayed. Closing the window keeps routing running in the tray; fully quitting Codex-X stops the router.",
            )}
          </p>
        </>
      )}
    </section>
  );
}
