import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FilePlus2,
  Gauge,
  GripVertical,
  Link2,
  Loader2,
  PencilLine,
  Plus,
  RefreshCw,
  Share2,
  Trash2,
  Users,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { Ref } from "react";
import { PageTransition } from "../components/PageTransition";
import { OfficialQuotaDialog } from "../components/OfficialQuotaDialog";
import { ProviderBalanceBadge } from "../components/ProviderBalanceBadge";
import { supportsProviderBalance, type ProviderBalanceState } from "../providerBalance";
import { OfficialAccountBadge } from "../components/OfficialAccountBadge";
import { ProviderModelMappings, validateProviderModelMappings } from "../components/ProviderModelMappings";
import { ProviderHeadersControl } from "../components/ProviderHeadersControl";
import { providerUpstreamApi } from "../providerProtocol";
import { OfficialAuthImportError, readOfficialAuthImport } from "../officialAuthImport";
import { ProviderPresetPicker } from "../components/ProviderPresetPicker";
import { PROVIDER_PRESETS, SPONSORED_PROVIDER_PRESETS, getProviderPreset, getProviderPresetVariant, type ProviderPreset } from "../providerPresets";
import { BUNDLED_OFFICIAL_MODELS, officialModelOptions, type OfficialModelCatalog } from "../officialModels";
import { Button, Checkbox, ComboBox, ModalShell, Select } from "../components/ui";
import type { ProviderMode, ProviderModelMapping } from "../types";
import { moveProviderRow, providerRowKey } from "../providerRowOrder";
import "../styles/providers-page.css";

export type ProviderRowSource = "official" | "local" | "detected";

export type ProviderRow = {
  id: string;
  source: ProviderRowSource;
  providerName: string;
  baseUrl: string;
  model: string;
  modelDisplayName?: string;
  apiKey?: string;
  wireApi: string;
  upstreamApi?: string | null;
  requiresOpenaiAuth: boolean;
  isCurrent: boolean;
  isDefaultOfficial?: boolean;
  email?: string | null;
  planType?: string | null;
  hasAuth?: boolean;
  canQueryQuota?: boolean;
  sourceLabel?: string;
  editable?: boolean;
  duplicable?: boolean;
  deletable?: boolean;
  testable?: boolean;
  testingKey?: string;
  meta?: ReactNode;
};

export type ProviderFormValue = {
  apiKey: string;
  baseUrl: string;
  providerName: string;
  model: string;
  wireApi: string;
  upstreamApi?: string | null;
  requiresOpenaiAuth: boolean;
};

export type OfficialFormValue = {
  providerName: string;
  model: string;
  authJson: string;
  configText: string;
};

export type ProviderCopy = {
  eyebrow: string;
  title: string;
  subtitle: string;
  importLabel: string;
  addLabel: string;
  noProviders: string;
  currentLabel: string;
  enableLabel: string;
  testLabel: string;
  editLabel: string;
  duplicateLabel: string;
  removeLabel: string;
  deleteTitle: string;
  deleteDescription: (providerName: string) => string;
  deleteCurrentDescription: (providerName: string) => string;
  deleteCancelLabel: string;
  deleteConfirmLabel: string;
  noBaseUrlLabel: string;
  officialEyebrow: string;
  officialTitle: string;
  officialHint: string;
  officialUrlLabel: string;
  authPathLabel: string;
  officialCurrentLabel: string;
  officialAuthLabel: string;
  officialTomlLabel: string;
  officialSaveLabel: string;
  loadCcSwitchOfficialLabel: string;
  resetOfficialLabel: string;
  resetOfficialTitle: string;
  resetOfficialDescription: string;
  resetOfficialCancelLabel: string;
  resetOfficialConfirmLabel: string;
  cancelLabel: string;
  formEyebrow: string;
  formAddTitle: string;
  formEditTitle: string;
  formHint: string;
  apiConfigTitle: string;
  apiConfigDescription: string;
  apiKeyLabel: string;
  apiKeyPlaceholder: string;
  showApiKeyLabel: string;
  hideApiKeyLabel: string;
  baseUrlLabel: string;
  nameLabel: string;
  modelLabel: string;
  fetchModelsLabel: string;
  fetchingModelsLabel: string;
  chooseModelLabel: (count: number) => string;
  wireApiLabel: string;
  requiresAuthLabel: string;
  authPreviewTitle: string;
  authPreviewDescription: string;
  tomlTitle: string;
  tomlDescription: string;
  resetTomlLabel: string;
  saveLabel: string;
  savingLabel: string;
};

export type ProviderOfficialInfo = {
  officialUrl: ReactNode;
  authPath: ReactNode;
  current: ReactNode;
};

export type ProvidersPageProps = {
  lang: "zh" | "en";
  configDir: string;
  copy: ProviderCopy;
  mode: ProviderMode;
  providerRows: readonly ProviderRow[];
  providerBalances?: ProviderBalanceState;
  loading: boolean;
  testingId: string;
  actionBusy?: string;
  activationBusy?: boolean;
  orderBusy?: boolean;
  onReorderProviders: (order: string[]) => Promise<boolean>;
  editingProviderId: string | null;
  creatingProvider: boolean;
  sponsoredPresets?: readonly ProviderPreset[];
  selectedPresetId: string;
  selectedPresetVariantId: string;
  providerForm: ProviderFormValue;
  providerModelMappings: readonly ProviderModelMapping[];
  onProviderModelMappingsChange: (rows: ProviderModelMapping[]) => void;
  officialForm: OfficialFormValue;
  officialModels?: OfficialModelCatalog;
  officialModelsLoading?: boolean;
  officialDraftSyncing?: boolean;
  officialDraftSyncError?: string;
  onRefreshOfficialModels?: () => void;
  officialProfileIsDefault: boolean;
  canLoadCurrentOfficial: boolean;
  officialAuthRef?: Ref<HTMLTextAreaElement>;
  officialTomlRef?: Ref<HTMLTextAreaElement>;
  officialInfo: ProviderOfficialInfo;
  providerAuthPreview: ReactNode;
  providerTomlDraft: string;
  providerTomlRef?: Ref<HTMLTextAreaElement>;
  apiKeyVisible: boolean;
  availableModels: readonly string[];
  fetchingModels: boolean;
  onImportCcSwitch: () => void;
  onAddProvider: () => void;
  onOpenBatchOfficialImport?: () => void;
  onOpenDeepLinkImport?: () => void;
  onShareProviderLink?: (row: ProviderRow) => void;
  onOpenFailoverSettings?: () => void;
  providerLatencies?: Record<string, { ok: boolean; durationMs: number; status?: number | null }>;
  providerProxyMode?: "inherit" | "direct" | "custom";
  providerProxyUrl?: string;
  onProviderProxyChange?: (mode: "inherit" | "direct" | "custom", url: string) => void;
  onPresetSelect: (id: string) => void;
  onPresetVariantSelect: (id: string) => void;
  onOpenExternalUrl?: (url?: string | null) => void;
  onLoadCcSwitchOfficial: () => void;
  onLoadCurrentOfficial: () => void;
  onResetOfficial: () => void;
  onEnableProvider: (row: ProviderRow) => void;
  onTestProvider: (row: ProviderRow) => void;
  onEditProvider: (row: ProviderRow) => void;
  onDuplicateProvider: (row: ProviderRow) => void;
  onDeleteProvider: (row: ProviderRow) => Promise<boolean>;
  onCancelMode: () => void;
  onOfficialNameChange: (value: string) => void;
  onOfficialModelChange: (value: string) => void;
  onOfficialAuthChange: (value: string) => void;
  onOfficialConfigChange: (value: string) => void;
  onSaveOfficial: () => void;
  onApiKeyChange: (value: string) => void;
  onBaseUrlChange: (value: string) => void;
  onProviderNameChange: (value: string) => void;
  onProviderModelChange: (value: string) => void;
  onFetchModels: () => void;
  onUpstreamApiChange: (value: string) => void;
  onRequiresAuthChange: (value: boolean) => void;
  onToggleApiKeyVisibility: () => void;
  onProviderTomlDraftChange: (value: string, origin?: "manual" | "context") => void;
  onProviderHeadersConfigChange: (value: string) => void;
  onResetProviderToml: () => void;
  onSaveProvider: () => void;
};

type FieldProps = {
  label: string;
  children: ReactNode;
  className?: string;
};

function Field({ label, children, className }: FieldProps) {
  return (
    <label className={`cx-providers-field${className ? ` ${className}` : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

function FieldGroup({ label, children, className }: FieldProps) {
  return (
    <div className={`cx-providers-field${className ? ` ${className}` : ""}`}>
      <span>{label}</span>
      {children}
    </div>
  );
}

type ContextWindowValues = {
  contextWindow: number | null;
  compactTokenLimit: number | null;
};

type ContextWindowConfig = ContextWindowValues & {
  configText: string;
  enabled: boolean;
};

function ContextWindowControl({
  lang,
  configText,
  disabled,
  onConfigChange,
  onBusyChange,
}: {
  lang: "zh" | "en";
  configText: string;
  disabled: boolean;
  onConfigChange: (text: string) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [settings, setSettings] = useState<ContextWindowConfig | null>(null);
  const [error, setError] = useState("");
  const [changing, setChanging] = useState(false);
  const currentText = useRef(configText);
  const requestId = useRef(0);
  const previousValues = useRef<ContextWindowValues | null>(null);
  currentText.current = configText;

  useEffect(() => {
    const id = ++requestId.current;
    let mounted = true;
    setError("");
    const timer = setTimeout(() => {
      void invoke<ContextWindowConfig>("update_codex_context_window", {
        configText,
        enabled: null,
        previousValues: null,
      }).then((result) => {
        if (mounted && requestId.current === id && currentText.current === configText) {
          setSettings(result);
        }
      }).catch((cause: unknown) => {
        if (mounted && requestId.current === id && currentText.current === configText) {
          setSettings(null);
          setError(String(cause));
        }
      });
    }, 100);
    return () => {
      mounted = false;
      ++requestId.current;
      clearTimeout(timer);
    };
  }, [configText]);

  const toggle = async (enabled: boolean) => {
    if (disabled || changing || !settings || settings.configText !== configText) return;
    const originalText = configText;
    const id = ++requestId.current;
    setChanging(true);
    onBusyChange(true);
    setError("");
    try {
      const result = await invoke<ContextWindowConfig>("update_codex_context_window", {
        configText: originalText,
        enabled,
        previousValues: enabled ? null : previousValues.current,
      });
      if (requestId.current !== id || currentText.current !== originalText) return;
      previousValues.current = enabled
        ? { contextWindow: settings.contextWindow, compactTokenLimit: settings.compactTokenLimit }
        : null;
      setSettings(result);
      onConfigChange(result.configText);
    } catch (cause: unknown) {
      if (requestId.current === id && currentText.current === originalText) setError(String(cause));
    } finally {
      setChanging(false);
      onBusyChange(false);
    }
  };

  return (
    <div className="cx-providers-context-control">
      <Checkbox
        className="cx-providers-checkbox cx-providers-context-checkbox"
        label={lang === "zh" ? "开启 1M 上下文窗口" : "Enable 1M context window"}
        checked={Boolean(settings?.enabled)}
        onCheckedChange={(enabled) => void toggle(enabled)}
        disabled={disabled || changing}
      />
      {error ? (
        <span className="cx-providers-context-error" role="status" title={error}>
          {lang === "zh" ? "请先修正 config.toml 的格式或上下文字段" : "Check the TOML syntax and context settings first"}
        </span>
      ) : settings?.enabled && settings.configText === configText ? (
        <span className="cx-providers-context-hint">
          {settings.compactTokenLimit !== null
            ? lang === "zh"
              ? `自动压缩阈值：${settings.compactTokenLimit.toLocaleString("zh-CN")} tokens`
              : `Auto-compact at ${settings.compactTokenLimit.toLocaleString("en-US")} tokens`
            : lang === "zh" ? "自动压缩使用 Codex 默认值" : "Codex determines the compaction limit"}
        </span>
      ) : (
        <span className="cx-providers-context-hint">
          {lang === "zh" ? "保存后生效，需模型支持" : "Applies on save; requires model support"}
        </span>
      )}
    </div>
  );
}

function ProviderPresetSection({ lang, creatingProvider, sponsoredPresets = SPONSORED_PROVIDER_PRESETS, selectedPresetId, selectedPresetVariantId, onPresetSelect, onPresetVariantSelect, onOpenExternalUrl, disabled }: Pick<ProvidersPageProps, "lang" | "creatingProvider" | "sponsoredPresets" | "selectedPresetId" | "selectedPresetVariantId" | "onPresetSelect" | "onPresetVariantSelect" | "onOpenExternalUrl"> & { disabled: boolean }) {
  if (!creatingProvider) return null;
  const preset = getProviderPreset(selectedPresetId, sponsoredPresets);
  const variant = getProviderPresetVariant(selectedPresetId, selectedPresetVariantId, sponsoredPresets);
  const actionUrl = variant?.actionUrl;
  const actionLabel = variant ? (lang === "zh" ? variant.actionLabel : variant.actionLabelEn ?? variant.actionLabel) : undefined;
  return <ProviderPresetPicker lang={lang} presets={PROVIDER_PRESETS} sponsoredPresets={sponsoredPresets} selectedId={selectedPresetId} onSelect={onPresetSelect} disabled={disabled}>
    {variant && <div className="cx-preset-variant-panel">
      {preset && preset.variants.length > 1 && <div className="cx-preset-variants" role="group" aria-label={lang === "zh" ? "接入方式" : "API service"}>
        <span>{lang === "zh" ? "接入方式" : "API service"}</span>
        {preset.variants.map((item) => <button key={item.id} type="button" aria-pressed={item.id === variant.id} disabled={disabled} onClick={() => onPresetVariantSelect(item.id)}>{lang === "zh" ? item.label : item.labelEn}</button>)}
      </div>}
      <div className="cx-preset-cta-row">
        <p>{lang === "zh" ? variant.note : variant.noteEn}</p>
        {actionUrl && actionLabel && onOpenExternalUrl && (
          <button
            type="button"
            className="cx-preset-cta-button"
            disabled={disabled}
            onClick={() => onOpenExternalUrl(actionUrl)}
          >
            {actionLabel}
            <ExternalLink size={13} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>}
  </ProviderPresetPicker>;
}

function ProviderAvatar({ row }: { row: ProviderRow }) {
  const initial = row.providerName.trim().slice(0, 1).toUpperCase() || "?";
  const className = [
    "cx-providers-avatar",
    row.source === "official" ? "cx-providers-avatar--official" : "",
    row.isCurrent ? "cx-providers-avatar--current" : "",
  ].filter(Boolean).join(" ");

  return (
    <div className={className} aria-hidden="true">
      {row.source === "official" ? <span className="cx-providers-openai-logo" /> : initial}
    </div>
  );
}

function ActionIconButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  danger = false,
}: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      className={`cx-providers-icon-button${danger ? " cx-providers-icon-button--danger" : ""}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon size={15} strokeWidth={1.9} aria-hidden="true" />
    </button>
  );
}

function ListPage({
  lang,
  configDir,
  copy,
  providerRows,
  providerBalances,
  loading,
  testingId,
  actionBusy,
  activationBusy,
  orderBusy,
  onImportCcSwitch,
  onAddProvider,
  onOpenBatchOfficialImport,
  onOpenDeepLinkImport,
  onShareProviderLink,
  providerLatencies,
  onEnableProvider,
  onTestProvider,
  onEditProvider,
  onDuplicateProvider,
  onDeleteProvider,
  onReorderProviders,
}: Pick<ProvidersPageProps, "lang" | "configDir" | "copy" | "providerRows" | "providerBalances" | "providerLatencies" | "loading" | "testingId" | "actionBusy" | "activationBusy" | "orderBusy" | "onReorderProviders" | "onImportCcSwitch" | "onAddProvider" | "onOpenBatchOfficialImport" | "onOpenDeepLinkImport" | "onShareProviderLink" | "onEnableProvider" | "onTestProvider" | "onEditProvider" | "onDuplicateProvider" | "onDeleteProvider">) {
  const [providerToDelete, setProviderToDelete] = useState<ProviderRow | null>(null);
  const [quotaSelection, setQuotaSelection] = useState<{ id: string; configDir: string; email: string | null } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const providerActionsBusy = loading || Boolean(actionBusy);
  const providerActivationBusy = activationBusy ?? providerActionsBusy;
  const sortingDisabled = providerActionsBusy || Boolean(orderBusy) || providerRows.length < 2;
  const listRef = useRef<HTMLDivElement>(null);
  const pointerDragRef = useRef<{ key: string; pointerId: number; startY: number; moved: boolean } | null>(null);
  const pointerPositionRef = useRef({ x: 0, y: 0 });
  const scrollFrameRef = useRef<number | null>(null);
  const dropTargetRef = useRef<{ key: string; position: "before" | "after" } | null>(null);
  const [draggedKey, setDraggedKey] = useState("");
  const [dropTarget, setDropTarget] = useState<{ key: string; position: "before" | "after" } | null>(null);
  const finishDrag = () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
    scrollFrameRef.current = null;
    pointerDragRef.current = null;
    dropTargetRef.current = null;
    setDraggedKey("");
    setDropTarget(null);
  };
  useEffect(() => { finishDrag(); }, [configDir]);
  useEffect(() => () => { if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current); }, []);
  const reorder = async (source: string, target: string, position: "before" | "after") => {
    const current = providerRows.map(providerRowKey);
    const next = moveProviderRow(current, source, target, position);
    if (next.some((key, index) => key !== current[index])) {
      await onReorderProviders(next);
      if (document.activeElement === document.body || document.activeElement?.classList.contains("cx-providers-drag-handle")) {
        const card = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-provider-key]") || []).find((item) => item.dataset.providerKey === source);
        card?.querySelector<HTMLButtonElement>(".cx-providers-drag-handle")?.focus();
      }
    }
  };
  const updateDropTarget = (clientX: number, clientY: number) => {
    const list = listRef.current;
    if (!list) return;
    const bounds = list.getBoundingClientRect();
    if (clientX < bounds.left || clientX > bounds.right) {
      dropTargetRef.current = null;
      setDropTarget(null);
      return;
    }
    const cards = Array.from(list.querySelectorAll<HTMLElement>("[data-provider-key]"));
    const card = cards.find((item) => clientY < item.getBoundingClientRect().bottom) || cards[cards.length - 1];
    if (!card) return;
    const rect = card.getBoundingClientRect();
    const target = { key: card.dataset.providerKey!, position: clientY < rect.top + rect.height / 2 ? "before" as const : "after" as const };
    dropTargetRef.current = target;
    setDropTarget(target);
  };
  const startAutoScroll = () => {
    if (scrollFrameRef.current !== null) return;
    const tick = () => {
      const list = listRef.current;
      if (!pointerDragRef.current?.moved || !list) { scrollFrameRef.current = null; return; }
      const { x, y } = pointerPositionRef.current;
      const bounds = list.getBoundingClientRect();
      if (x >= bounds.left && x <= bounds.right) {
        const speed = y < bounds.top + 48 ? -Math.min(16, (bounds.top + 48 - y) / 3)
          : y > bounds.bottom - 48 ? Math.min(16, (y - bounds.bottom + 48) / 3) : 0;
        const previous = list.scrollTop;
        list.scrollTop += speed;
        if (list.scrollTop !== previous) updateDropTarget(x, y);
      }
      scrollFrameRef.current = requestAnimationFrame(tick);
    };
    scrollFrameRef.current = requestAnimationFrame(tick);
  };
  const quotaProfile = quotaSelection?.configDir === configDir
    ? providerRows.find((row) => row.source === "official" && row.id === quotaSelection.id && row.canQueryQuota && (row.email ?? null) === quotaSelection.email)
    : undefined;

  useEffect(() => {
    if (quotaSelection && !quotaProfile) setQuotaSelection(null);
  }, [quotaSelection, quotaProfile]);

  const closeDeleteDialog = () => {
    if (!deleting) setProviderToDelete(null);
  };

  const confirmDelete = async () => {
    if (!providerToDelete || deleting || providerActionsBusy) return;
    const latest = providerRows.find((row) => row.source === providerToDelete.source && row.id === providerToDelete.id);
    if (!latest?.deletable) {
      setProviderToDelete(null);
      return;
    }
    setDeleting(true);
    try {
      if (await onDeleteProvider(latest)) setProviderToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <header className="cx-providers-header">
        <div className="cx-providers-header-copy">
          <div className="cx-providers-eyebrow">{copy.eyebrow}</div>
          <h2>{copy.title}</h2>
          <p>{copy.subtitle}</p>
        </div>
        <div className="cx-providers-header-actions">
          {onOpenBatchOfficialImport && (
            <button
              type="button"
              className="cx-providers-button cx-providers-button--secondary"
              onClick={onOpenBatchOfficialImport}
              disabled={providerActionsBusy}
              title={lang === "zh" ? "一次选择多个官方 auth.json 文件或粘贴 JSON 数组批量导入" : "Batch import multiple official auth.json files or a JSON array"}
            >
              <Users size={15} aria-hidden="true" />
              {lang === "zh" ? "批量导入账号" : "Batch accounts"}
            </button>
          )}
          {onOpenDeepLinkImport && (
            <button
              type="button"
              className="cx-providers-button cx-providers-button--secondary"
              onClick={onOpenDeepLinkImport}
              disabled={providerActionsBusy}
              title={lang === "zh" ? "粘贴他人分享的 codexx:// 供应商模板链接，一键填充接口地址与模型" : "Paste a shared codexx:// provider template link"}
            >
              <Link2 size={15} aria-hidden="true" />
              {lang === "zh" ? "导入配置链接" : "Import link"}
            </button>
          )}
          <button
            type="button"
            className="cx-providers-button cx-providers-button--secondary"
            onClick={onImportCcSwitch}
            disabled={providerActionsBusy}
          >
            {actionBusy === "importCcSwitch" ? <Loader2 size={15} className="cx-providers-spin" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
            {copy.importLabel}
          </button>
          <button type="button" className="cx-providers-button cx-providers-button--dark" onClick={onAddProvider} disabled={providerActionsBusy}>
            <Plus size={15} aria-hidden="true" />
            {copy.addLabel}
          </button>
        </div>
      </header>

      <p className="cx-providers-sort-hint">{lang === "zh" ? "拖动卡片左侧手柄调整顺序，自动保存。" : "Drag the handle on the left to reorder. Changes save automatically."}</p>
      <div className="cx-providers-list" role="list" aria-label={lang === "zh" ? "供应商列表" : "Providers"} tabIndex={0} ref={listRef}>
        {providerRows.length === 0 ? (
          <div className="cx-providers-empty" role="status">{copy.noProviders}</div>
        ) : providerRows.map((row) => {
          const balance = providerBalances?.balances.find(item => item.source === row.source && item.providerId === row.id);
          const showBalance = row.source !== "official" && (balance?.vendor === "sub2api"
            ? balance.supported && !balance.errorCode && balance.balances.length > 0
            : balance ? balance.supported : supportsProviderBalance(row.baseUrl));
          const testingKey = row.testingKey || `${row.source}-${row.id}`;
          const isTesting = testingId === testingKey;
          const isProtectedOfficial = row.source === "official" && !row.deletable;
          const key = providerRowKey(row);
          const modelName = row.modelDisplayName || row.model || (lang === "zh" ? "跟随 Codex" : "Follow Codex");
          return (
            <article className={`cx-providers-row${row.isCurrent ? " cx-providers-row--current" : ""}${row.source === "official" ? " cx-providers-row--official" : showBalance ? " cx-providers-row--balance" : ""}${draggedKey === key ? " cx-providers-row--dragging" : ""}${dropTarget?.key === key && draggedKey !== key ? ` cx-providers-row--drop-${dropTarget.position}` : ""}`} key={key} role="listitem" data-provider-key={key}>
              <button type="button" className="cx-providers-drag-handle" disabled={sortingDisabled}
                aria-label={lang === "zh" ? `排序 ${row.providerName}：拖动或按上下箭头移动` : `Reorder ${row.providerName}: drag or use Up and Down arrows`}
                title={lang === "zh" ? "拖动排序，也可按上下箭头移动" : "Drag to reorder, or use Up and Down arrows"}
                onPointerDown={(event) => {
                  if (sortingDisabled || event.button !== 0) return;
                  event.preventDefault();
                  event.currentTarget.focus();
                  event.currentTarget.setPointerCapture(event.pointerId);
                  pointerDragRef.current = { key, pointerId: event.pointerId, startY: event.clientY, moved: false };
                }}
                onPointerMove={(event) => {
                  const drag = pointerDragRef.current;
                  if (!drag || drag.pointerId !== event.pointerId || sortingDisabled) return;
                  if (!drag.moved && Math.abs(event.clientY - drag.startY) < 5) return;
                  drag.moved = true;
                  pointerPositionRef.current = { x: event.clientX, y: event.clientY };
                  setDraggedKey(drag.key);
                  updateDropTarget(event.clientX, event.clientY);
                  startAutoScroll();
                }}
                onPointerUp={(event) => {
                  const drag = pointerDragRef.current;
                  const target = dropTargetRef.current;
                  if (!drag || drag.pointerId !== event.pointerId) return;
                  finishDrag();
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                  const bounds = listRef.current?.getBoundingClientRect();
                  const inside = bounds && event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
                  if (drag.moved && target && inside && !sortingDisabled) void reorder(drag.key, target.key, target.position);
                }}
                onPointerCancel={finishDrag}
                onLostPointerCapture={finishDrag}
                onKeyDown={(event) => {
                  if (sortingDisabled || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
                  event.preventDefault();
                  const index = providerRows.findIndex((entry) => providerRowKey(entry) === key);
                  const target = providerRows[index + (event.key === "ArrowUp" ? -1 : 1)];
                  if (target) void reorder(key, providerRowKey(target), event.key === "ArrowUp" ? "before" : "after");
                }}
              ><GripVertical size={16} aria-hidden="true" /></button>
              <ProviderAvatar row={row} />
              <div className="cx-providers-row-content">
                <div className="cx-providers-row-main">
                  <div className="cx-providers-row-title">
                    <strong title={row.providerName}>{row.providerName}</strong>
                    {row.sourceLabel && (
                      <span className={`cx-providers-source-badge${row.source === "official" ? " cx-providers-source-badge--official" : ""}`}>
                        {row.sourceLabel}
                      </span>
                    )}
                    {providerLatencies?.[testingKey] && (
                      <span
                        className={`cx-providers-latency-badge ${providerLatencies[testingKey].ok ? "is-ok" : "is-fail"}`}
                        title={
                          providerLatencies[testingKey].ok
                            ? (lang === "zh" ? `最近测速连通正常：${providerLatencies[testingKey].durationMs}ms` : `Reachable in ${providerLatencies[testingKey].durationMs}ms`)
                            : (lang === "zh" ? `最近测速失败${providerLatencies[testingKey].status ? ` (HTTP ${providerLatencies[testingKey].status})` : ""}` : "Last connection test failed")
                        }
                      >
                        {providerLatencies[testingKey].ok
                          ? `${providerLatencies[testingKey].durationMs}ms`
                          : providerLatencies[testingKey].status
                            ? `HTTP ${providerLatencies[testingKey].status}`
                            : (lang === "zh" ? "失败" : "Fail")}
                      </span>
                    )}
                  </div>
                  <code title={row.baseUrl || copy.noBaseUrlLabel}>{row.baseUrl || copy.noBaseUrlLabel}</code>
                  <div className="cx-providers-row-model" title={row.model || modelName}><span>{lang === "zh" ? "模型" : "Model"}</span><b>{modelName}</b>{row.modelDisplayName && row.modelDisplayName !== row.model && <code>{row.model}</code>}</div>
                  {row.source !== "official" && row.meta && <div className="cx-providers-row-meta">{row.meta}</div>}
                </div>
              </div>
              {row.source === "official" && <OfficialAccountBadge lang={lang} email={row.email} planType={row.planType} hasAuth={Boolean(row.hasAuth)} canQueryQuota={Boolean(row.canQueryQuota)} className="cx-providers-login-badge" />}
              {showBalance && <ProviderBalanceBadge balance={balance} loading={providerBalances?.loading ?? true} refreshing={providerBalances?.refreshingKeys.includes(`${row.source}:${row.id}`)} failed={providerBalances?.failed ?? false} lang={lang} onRefresh={row.source !== "official" && providerBalances ? () => { void providerBalances.refreshBalance(row.source as "local" | "detected", row.id); } : undefined} />}
              <div className="cx-providers-row-actions">
                {row.isCurrent && <span className="cx-providers-current-badge"><span aria-hidden="true" />{copy.currentLabel}</span>}
                <button
                  type="button"
                  className="cx-providers-button cx-providers-button--small cx-providers-button--secondary"
                  onClick={() => onEnableProvider(row)}
                  disabled={providerActivationBusy || row.isCurrent}
                >
                  {copy.enableLabel}
                </button>
                {row.source === "official" && (
                  <ActionIconButton
                    icon={Gauge}
                    label={row.canQueryQuota
                      ? (lang === "zh" ? "查看额度" : "View quota")
                      : row.hasAuth
                        ? (lang === "zh" ? "查看额度：此认证不支持订阅额度查询" : "View quota: these credentials do not support subscription quota queries")
                        : (lang === "zh" ? "查看额度：请先登录官方 Codex" : "View quota: sign in to official Codex first")}
                    onClick={() => setQuotaSelection({ id: row.id, configDir, email: row.email ?? null })}
                    disabled={providerActionsBusy || !row.canQueryQuota}
                  />
                )}
                {row.testable !== false && (
                  <ActionIconButton
                    icon={isTesting ? Loader2 : Activity}
                    label={copy.testLabel}
                    onClick={() => onTestProvider(row)}
                    disabled={providerActionsBusy || isTesting}
                  />
                )}
                {row.editable !== false && (
                  <ActionIconButton icon={PencilLine} label={copy.editLabel} onClick={() => onEditProvider(row)} disabled={providerActionsBusy} />
                )}
                {row.duplicable && (
                  <ActionIconButton icon={Copy} label={copy.duplicateLabel} onClick={() => onDuplicateProvider(row)} disabled={providerActionsBusy} />
                )}
                {row.source === "local" && onShareProviderLink && (
                  <ActionIconButton
                    icon={Share2}
                    label={lang === "zh" ? "复制 codexx:// 分享链接（不含密钥）" : "Copy codexx:// share link (without key)"}
                    onClick={() => onShareProviderLink(row)}
                    disabled={providerActionsBusy}
                  />
                )}
                {(row.deletable || isProtectedOfficial) && (
                  <ActionIconButton
                    icon={Trash2}
                    label={isProtectedOfficial ? (lang === "zh" ? "至少保留一个官方账号" : "Keep at least one official account") : copy.removeLabel}
                    onClick={() => { if (!isProtectedOfficial) setProviderToDelete(row); }}
                    disabled={providerActionsBusy || isProtectedOfficial}
                    danger={!isProtectedOfficial}
                  />
                )}
              </div>
            </article>
          );
        })}
      </div>

      <OfficialQuotaDialog
        lang={lang}
        configDir={configDir}
        profile={quotaProfile ? { id: quotaProfile.id, name: quotaProfile.providerName, email: quotaProfile.email ?? null, planType: quotaProfile.planType } : null}
        onClose={() => setQuotaSelection(null)}
      />

      <ModalShell
        open={Boolean(providerToDelete)}
        onClose={closeDeleteDialog}
        title={copy.deleteTitle}
        description={providerToDelete
          ? providerToDelete.isCurrent
            ? copy.deleteCurrentDescription(providerToDelete.providerName)
            : copy.deleteDescription(providerToDelete.providerName)
          : undefined}
        size="sm"
        closeLabel={copy.deleteCancelLabel}
        closeOnBackdrop={!deleting}
        closeOnEscape={!deleting}
        showCloseButton={!deleting}
        className="cx-provider-delete-dialog"
        bodyClassName="cx-provider-delete-dialog-body"
        footer={(
          <>
            <Button variant="secondary" onClick={closeDeleteDialog} disabled={deleting} data-initial-focus>
              {copy.deleteCancelLabel}
            </Button>
            <Button variant="danger" icon={deleting ? <Loader2 size={16} className="cx-providers-spin" /> : <Trash2 size={16} />} onClick={() => void confirmDelete()} disabled={deleting}>
              {copy.deleteConfirmLabel}
            </Button>
          </>
        )}
      >
        <div className="cx-provider-delete-warning">
          <span aria-hidden="true"><AlertTriangle size={22} /></span>
          <strong>{providerToDelete?.providerName}</strong>
        </div>
      </ModalShell>
    </>
  );
}

function ModeHeader({ eyebrow, title, description, cancelLabel, onCancel, disabled = false }: { eyebrow: string; title: string; description: string; cancelLabel: string; onCancel: () => void; disabled?: boolean }) {
  return (
    <header className="cx-providers-form-header">
      <div>
        <div className="cx-providers-eyebrow">{eyebrow}</div>
        <h2>{title}</h2>
        <p>{description}</p>
      </div>
      <button type="button" className="cx-providers-button cx-providers-button--secondary" onClick={onCancel} disabled={disabled}>
        <ArrowLeft size={15} aria-hidden="true" />
        {cancelLabel}
      </button>
    </header>
  );
}

function OfficialForm({
  lang,
  copy,
  creatingProvider,
  sponsoredPresets,
  selectedPresetId,
  selectedPresetVariantId,
  onPresetSelect,
  onPresetVariantSelect,
  onOpenExternalUrl,
  officialForm,
  officialModels = BUNDLED_OFFICIAL_MODELS,
  officialModelsLoading = false,
  officialDraftSyncing = false,
  officialDraftSyncError = "",
  onRefreshOfficialModels,
  officialProfileIsDefault,
  canLoadCurrentOfficial,
  officialAuthRef,
  officialTomlRef,
  officialInfo,
  loading,
  actionBusy,
  onCancelMode,
  onOfficialNameChange,
  onOfficialModelChange,
  onOfficialAuthChange,
  onOfficialConfigChange,
  onSaveOfficial,
  onLoadCcSwitchOfficial,
  onLoadCurrentOfficial,
  onResetOfficial,
  hideHeaderAndPresets = false,
}: Pick<ProvidersPageProps, "lang" | "copy" | "creatingProvider" | "sponsoredPresets" | "selectedPresetId" | "selectedPresetVariantId" | "onPresetSelect" | "onPresetVariantSelect" | "onOpenExternalUrl" | "officialForm" | "officialModels" | "officialModelsLoading" | "officialDraftSyncing" | "officialDraftSyncError" | "onRefreshOfficialModels" | "officialProfileIsDefault" | "canLoadCurrentOfficial" | "officialAuthRef" | "officialTomlRef" | "officialInfo" | "loading" | "actionBusy" | "onCancelMode" | "onOfficialNameChange" | "onOfficialModelChange" | "onOfficialAuthChange" | "onOfficialConfigChange" | "onSaveOfficial" | "onLoadCcSwitchOfficial" | "onLoadCurrentOfficial" | "onResetOfficial"> & { hideHeaderAndPresets?: boolean }) {
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [contextWindowBusy, setContextWindowBusy] = useState(false);
  const [authImportBusy, setAuthImportBusy] = useState(false);
  const [authImportError, setAuthImportError] = useState("");
  const [authImportName, setAuthImportName] = useState("");
  const authFileRef = useRef<HTMLInputElement>(null);
  const authImportRequest = useRef(0);
  const models = officialModelOptions(officialModels.models, officialForm.model);
  useEffect(() => () => { authImportRequest.current += 1; }, []);
  const loadingCcSwitch = actionBusy === "loadCcSwitchOfficial";
  const loadingCurrent = actionBusy === "loadCurrentOfficial";
  const loadingDraft = actionBusy === "loadOfficialDraft";
  // Avoid flashing inputs disabled during fast (<180ms) local template reads while
  // still guarding destructive/save actions until the draft finishes hydrating.
  const inputsBusy = loading || loadingCcSwitch || loadingCurrent || contextWindowBusy || authImportBusy;
  const formBusy = inputsBusy || loadingDraft;
  const showDefaultActions = officialProfileIsDefault && !creatingProvider;
  const profileHint = lang === "zh"
    ? "认证内容可留空；保存并启用后，在 Codex 中完成登录。复制官方供应商会保留原认证，并可修改名称。"
    : "Authentication may be left empty. Save and enable this provider, then sign in through Codex. A copied official provider keeps its authentication and can be renamed.";

  const confirmReset = () => {
    if (!showDefaultActions || formBusy || officialDraftSyncing || officialDraftSyncError) return;
    setResetConfirmOpen(false);
    onResetOfficial();
  };

  const importAuthFile = async (file: File) => {
    if (formBusy) return;
    const request = ++authImportRequest.current;
    setAuthImportBusy(true); setAuthImportError(""); setAuthImportName("");
    try {
      const text = await readOfficialAuthImport(file);
      if (request !== authImportRequest.current) return;
      onOfficialAuthChange(text);
      setAuthImportName(file.name);
    } catch (error) {
      if (request !== authImportRequest.current) return;
      setAuthImportError(error instanceof OfficialAuthImportError && error.code === "too_large"
        ? (lang === "zh" ? "认证文件超过 1 MiB，请选择单个 auth.json。" : "Choose a single auth.json file smaller than 1 MiB.")
        : (lang === "zh" ? "请选择有效的单个 Codex auth.json；批量账号或其他工具的封装格式暂不支持。" : "Choose a valid single Codex auth.json. Account arrays and other export formats are not supported yet."));
    } finally { if (request === authImportRequest.current) setAuthImportBusy(false); }
  };

  return (
    <>
      {!hideHeaderAndPresets && (
        <>
          <ModeHeader
            eyebrow={copy.officialEyebrow}
            title={creatingProvider ? copy.formAddTitle : copy.officialTitle}
            description={showDefaultActions ? `${copy.officialHint} ${profileHint}` : profileHint}
            cancelLabel={copy.cancelLabel}
            onCancel={onCancelMode}
            disabled={inputsBusy}
          />
          <ProviderPresetSection lang={lang} creatingProvider={creatingProvider} sponsoredPresets={sponsoredPresets} selectedPresetId={selectedPresetId} selectedPresetVariantId={selectedPresetVariantId} onPresetSelect={onPresetSelect} onPresetVariantSelect={onPresetVariantSelect} onOpenExternalUrl={onOpenExternalUrl} disabled={loading} />
        </>
      )}
      {hideHeaderAndPresets && <p className="cx-providers-official-create-hint">{profileHint}</p>}
      <div className="cx-providers-info-grid">
        <div><span>{copy.officialUrlLabel}</span><code>{officialInfo.officialUrl}</code></div>
        <div><span>{copy.authPathLabel}</span><code>{officialInfo.authPath}</code></div>
        <div><span>{copy.officialCurrentLabel}</span><code>{officialInfo.current}</code></div>
      </div>
      <div className="cx-providers-form-grid cx-providers-form-grid--official">
        <Field label={copy.nameLabel}><input value={officialForm.providerName} onChange={(event) => onOfficialNameChange(event.target.value)} disabled={inputsBusy} /></Field>
        <FieldGroup label={copy.modelLabel}>
          <div className="cx-providers-model-input-row">
            <ComboBox value={officialForm.model} aria-label={copy.modelLabel}
              placeholder={lang === "zh" ? "输入或选择模型" : "Enter or choose a model"}
              options={[
                { value: "", label: lang === "zh" ? "跟随 Codex" : "Follow Codex" },
                ...models.map(model => ({ value: model.id, label: model.displayName || model.id,
                  description: model.displayName && model.displayName !== model.id ? model.id : undefined,
                  badge: model.isDefault ? (lang === "zh" ? "推荐" : "Recommended") : undefined })),
              ]}
              emptyText={lang === "zh" ? "没有匹配项，可直接输入模型 ID" : "No matches. You can enter a model ID."}
              onValueChange={onOfficialModelChange} disabled={inputsBusy} />
            <button type="button" className="cx-providers-button cx-providers-button--secondary cx-providers-button--small cx-providers-fetch-models"
              disabled={inputsBusy || officialModelsLoading || !onRefreshOfficialModels} onClick={onRefreshOfficialModels}
              title={lang === "zh" ? "刷新官方模型目录" : "Refresh official model catalog"} aria-label={lang === "zh" ? "刷新官方模型目录" : "Refresh official model catalog"}>
              <RefreshCw size={14} className={officialModelsLoading ? "cx-providers-spin" : undefined} aria-hidden="true" />
              {lang === "zh" ? "刷新" : "Refresh"}
            </button>
          </div>
          <small className="cx-providers-context-hint">{lang === "zh" ? "无需登录；实际可用性以账号为准。" : "No sign-in needed; availability depends on your account."} {officialModels.source === "local"
            ? (lang === "zh" ? "本机模型目录。" : "Local model catalog.") : (lang === "zh" ? "内置模型目录。" : "Bundled model catalog.")}</small>
          {officialModels.warning && <small className="cx-providers-context-hint" role="status">{officialModels.warning}</small>}
          {officialDraftSyncing && <small className="cx-providers-context-hint" role="status">{lang === "zh" ? "正在同步模型与 TOML…" : "Synchronizing the model and TOML…"}</small>}
          {officialDraftSyncError && <small className="cx-providers-context-error" role="alert">{officialDraftSyncError}</small>}
        </FieldGroup>
      </div>
      <div className="cx-providers-editor-field">
        <div className="cx-providers-context-heading">
          <span>{copy.officialTomlLabel}</span>
          <ContextWindowControl lang={lang} configText={officialForm.configText} onConfigChange={onOfficialConfigChange} disabled={inputsBusy || officialDraftSyncing} onBusyChange={setContextWindowBusy} />
        </div>
        <textarea
          ref={officialTomlRef}
          className="cx-providers-code-editor cx-providers-toml-editor"
          value={officialForm.configText}
          aria-label={copy.officialTomlLabel}
          onChange={(event) => onOfficialConfigChange(event.target.value)}
          disabled={inputsBusy}
          spellCheck={false}
        />
      </div>
      <FieldGroup label={copy.officialAuthLabel} className="cx-providers-editor-field">
        <div className="cx-providers-context-heading">
          <button type="button" className="cx-providers-button cx-providers-button--secondary" disabled={inputsBusy || officialDraftSyncing} onClick={() => authFileRef.current?.click()}>
            <Download size={14} aria-hidden="true" />{lang === "zh" ? "导入 auth.json 文件" : "Import auth.json file"}
          </button>
          <input ref={authFileRef} type="file" accept=".json,application/json" hidden onChange={event => {
            const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
            if (file) void importAuthFile(file);
          }} />
        </div>
        {authImportError && <span className="cx-providers-context-error" role="alert">{authImportError}</span>}
        {authImportName && <span className="cx-providers-context-hint" role="status">{lang === "zh" ? `已读入 ${authImportName}，保存官方账号后生效。` : `Loaded ${authImportName}. Save the official account to apply it.`}</span>}
        <textarea
          ref={officialAuthRef}
          className="cx-providers-code-editor cx-providers-auth-editor"
          aria-label={copy.officialAuthLabel}
          value={officialForm.authJson}
          onChange={(event) => onOfficialAuthChange(event.target.value)}
          disabled={inputsBusy}
          wrap="soft"
          spellCheck={false}
        />
      </FieldGroup>
      <div className="cx-providers-form-actions cx-providers-form-actions--save cx-providers-official-actions">
        <button type="button" className="cx-providers-button cx-providers-button--secondary" onClick={onLoadCurrentOfficial} disabled={formBusy || officialDraftSyncing || !canLoadCurrentOfficial}>
          {loadingCurrent
            ? <Loader2 size={15} className="cx-providers-spin" aria-hidden="true" />
            : <Download size={15} aria-hidden="true" />}
          {lang === "zh" ? "读取当前官方登录" : "Load current official login"}
        </button>
        <button type="button" className="cx-providers-button cx-providers-button--secondary" onClick={onLoadCcSwitchOfficial} disabled={formBusy || officialDraftSyncing}>
          {loadingCcSwitch
            ? <Loader2 size={15} className="cx-providers-spin" aria-hidden="true" />
            : <Download size={15} aria-hidden="true" />}
          {copy.loadCcSwitchOfficialLabel}
        </button>
        {showDefaultActions && (
          <button type="button" className="cx-providers-button cx-providers-button--secondary" onClick={() => setResetConfirmOpen(true)} disabled={formBusy || officialDraftSyncing || Boolean(officialDraftSyncError)}>
            <FilePlus2 size={15} aria-hidden="true" />{copy.resetOfficialLabel}
          </button>
        )}
        <button type="button" className="cx-providers-button cx-providers-button--primary" onClick={onSaveOfficial} disabled={formBusy || officialDraftSyncing || Boolean(officialDraftSyncError)}><CheckCircle2 size={15} aria-hidden="true" />{copy.officialSaveLabel}</button>
      </div>
      <ModalShell
        open={resetConfirmOpen && showDefaultActions}
        onClose={() => setResetConfirmOpen(false)}
        title={copy.resetOfficialTitle}
        description={copy.resetOfficialDescription}
        size="sm"
        closeLabel={copy.resetOfficialCancelLabel}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setResetConfirmOpen(false)} data-initial-focus>{copy.resetOfficialCancelLabel}</Button>
            <Button variant="danger" icon={<FilePlus2 size={16} />} onClick={confirmReset}>{copy.resetOfficialConfirmLabel}</Button>
          </>
        )}
      >
        <div className="cx-provider-delete-warning">
          <span aria-hidden="true"><AlertTriangle size={22} /></span>
          <strong>config.toml + auth.json</strong>
        </div>
      </ModalShell>
    </>
  );
}

function ProviderForm({
  lang,
  copy,
  creatingProvider,
  sponsoredPresets,
  selectedPresetId,
  selectedPresetVariantId,
  onPresetSelect,
  onPresetVariantSelect,
  onOpenExternalUrl,
  providerForm,
  providerModelMappings,
  onProviderModelMappingsChange,
  loading,
  editingProviderId,
  providerAuthPreview,
  providerTomlDraft,
  providerTomlRef,
  apiKeyVisible,
  availableModels,
  fetchingModels,
  onCancelMode,
  onApiKeyChange,
  onBaseUrlChange,
  onProviderNameChange,
  onProviderModelChange,
  onFetchModels,
  onUpstreamApiChange,
  onRequiresAuthChange,
  onToggleApiKeyVisibility,
  onProviderTomlDraftChange,
  onProviderHeadersConfigChange,
  onResetProviderToml,
  onSaveProvider,
  onOpenFailoverSettings,
  providerProxyMode = "inherit",
  providerProxyUrl = "",
  onProviderProxyChange,
  hideHeaderAndPresets = false,
}: Pick<ProvidersPageProps, "lang" | "copy" | "creatingProvider" | "sponsoredPresets" | "selectedPresetId" | "selectedPresetVariantId" | "onPresetSelect" | "onPresetVariantSelect" | "onOpenExternalUrl" | "providerForm" | "providerModelMappings" | "onProviderModelMappingsChange" | "loading" | "editingProviderId" | "providerAuthPreview" | "providerTomlDraft" | "providerTomlRef" | "apiKeyVisible" | "availableModels" | "fetchingModels" | "onCancelMode" | "onApiKeyChange" | "onBaseUrlChange" | "onProviderNameChange" | "onProviderModelChange" | "onFetchModels" | "onUpstreamApiChange" | "onRequiresAuthChange" | "onToggleApiKeyVisibility" | "onProviderTomlDraftChange" | "onProviderHeadersConfigChange" | "onResetProviderToml" | "onSaveProvider" | "onOpenFailoverSettings" | "providerProxyMode" | "providerProxyUrl" | "onProviderProxyChange"> & { hideHeaderAndPresets?: boolean }) {
  const [contextWindowBusy, setContextWindowBusy] = useState(false);
  const [headersBusy, setHeadersBusy] = useState(false);
  const [headersValid, setHeadersValid] = useState(true);
  const [headersRevision, setHeadersRevision] = useState(0);
  const canFetchModels = Boolean(providerForm.baseUrl.trim());
  const inputsBusy = loading || fetchingModels || contextWindowBusy;
  const formBusy = inputsBusy || headersBusy;
  const mappingsValid = validateProviderModelMappings(providerModelMappings, providerForm.model, lang).valid;

  return (
    <>
      {!hideHeaderAndPresets && (
        <>
          <ModeHeader
            eyebrow={copy.formEyebrow}
            title={editingProviderId ? copy.formEditTitle : copy.formAddTitle}
            description={copy.formHint}
            cancelLabel={copy.cancelLabel}
            onCancel={onCancelMode}
            disabled={inputsBusy}
          />
          <ProviderPresetSection lang={lang} creatingProvider={creatingProvider} sponsoredPresets={sponsoredPresets} selectedPresetId={selectedPresetId} selectedPresetVariantId={selectedPresetVariantId} onPresetSelect={onPresetSelect} onPresetVariantSelect={onPresetVariantSelect} onOpenExternalUrl={onOpenExternalUrl} disabled={loading} />
        </>
      )}

      <section className="cx-providers-form-section">
        <div className="cx-providers-section-heading">
          <div><h3>{copy.apiConfigTitle}</h3><p>{copy.apiConfigDescription}</p></div>
        </div>
        <div className="cx-providers-form-grid cx-providers-form-grid--provider">
          <FieldGroup label={copy.apiKeyLabel} className="cx-providers-field--full">
            <div className="cx-providers-secret-input">
              <input
                type={apiKeyVisible ? "text" : "password"}
                aria-label={copy.apiKeyLabel}
                value={providerForm.apiKey}
                onChange={(event) => onApiKeyChange(event.target.value)}
                placeholder={copy.apiKeyPlaceholder}
                disabled={inputsBusy}
              />
              <button type="button" onClick={onToggleApiKeyVisibility} title={apiKeyVisible ? copy.hideApiKeyLabel : copy.showApiKeyLabel} aria-label={apiKeyVisible ? copy.hideApiKeyLabel : copy.showApiKeyLabel} disabled={inputsBusy}>
                {apiKeyVisible ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}
              </button>
            </div>
          </FieldGroup>
          <Field label={copy.baseUrlLabel} className="cx-providers-field--full"><input value={providerForm.baseUrl} onChange={(event) => onBaseUrlChange(event.target.value)} disabled={inputsBusy} /></Field>
          <Field label={copy.nameLabel}><input value={providerForm.providerName} onChange={(event) => onProviderNameChange(event.target.value)} disabled={inputsBusy} /></Field>
          <FieldGroup label={copy.modelLabel}>
            <div className="cx-providers-model-input-row">
              <ComboBox
                value={providerForm.model}
                options={availableModels.map(model => ({ value: model, label: model }))}
                aria-label={copy.modelLabel}
                placeholder={lang === "zh" ? "输入或选择模型" : "Enter or choose a model"}
                emptyText={lang === "zh" ? (availableModels.length ? "没有匹配项，可直接输入模型 ID" : "可手动输入，或刷新获取模型列表") : (availableModels.length ? "No matches. You can enter a model ID." : "Enter a model ID or refresh the model list.")}
                onValueChange={onProviderModelChange}
                disabled={inputsBusy}
              />
              <button
                type="button"
                className="cx-providers-button cx-providers-button--secondary cx-providers-button--small cx-providers-fetch-models"
                onClick={onFetchModels}
                disabled={formBusy || !canFetchModels || !headersValid}
                title={copy.fetchModelsLabel}
                aria-label={copy.fetchModelsLabel}
              >
                {fetchingModels
                  ? <Loader2 size={14} className="cx-providers-spin" aria-hidden="true" />
                  : <RefreshCw size={14} aria-hidden="true" />}
                {lang === "zh" ? "刷新" : "Refresh"}
              </button>
            </div>
          </FieldGroup>
          <FieldGroup label={lang === "zh" ? "上游接口协议" : "Upstream API protocol"} className="cx-providers-protocol-field">
            <Select value={providerUpstreamApi(providerForm)} onValueChange={onUpstreamApiChange} disabled={inputsBusy}
              aria-label={lang === "zh" ? "上游接口协议" : "Upstream API protocol"}
              options={[
                { value: "responses", label: "OpenAI Responses" },
                { value: "chat_completions", label: "OpenAI Chat Completions" },
                { value: "anthropic_messages", label: "Claude Messages" },
                { value: "gemini", label: "Gemini generateContent" },
                ...(!["responses", "chat_completions", "anthropic_messages", "gemini"].includes(providerUpstreamApi(providerForm))
                  ? [{ value: providerUpstreamApi(providerForm), label: lang === "zh" ? "不支持的协议，请重新选择" : "Unsupported protocol — choose again", disabled: true }] : []),
              ]} />
          </FieldGroup>
          {providerUpstreamApi(providerForm) !== "responses" && (
            <p className="cx-providers-field--full cx-providers-protocol-hint">
              {lang === "zh"
                ? "Codex 仍使用 Responses。本协议需在设置中开启本地路由和配置接管；使用期间请保持 Codex-X 运行。关闭路由前请切回 Responses 供应商或官方账号；退出期间请求会暂停，重开后自动恢复。"
                : "Codex still uses Responses. Enable the local router and config takeover in Settings, and keep Codex-X running. Switch to a Responses provider or official account before disabling the router. Requests pause while Codex-X is closed and resume after reopening."}
              {onOpenFailoverSettings && (
                <button
                  type="button"
                  className="cx-providers-inline-jump"
                  onClick={onOpenFailoverSettings}
                >
                  {lang === "zh" ? "前往开启本地路由 →" : "Open Routing & Failover →"}
                </button>
              )}
            </p>
          )}
          {onProviderProxyChange && (
            <FieldGroup label={lang === "zh" ? "此供应商出口代理（可选覆盖）" : "Per-provider outbound proxy (optional)"} className="cx-providers-field--full">
              <div className="cx-providers-proxy-override">
                <Select
                  value={providerProxyMode}
                  onValueChange={(value) => onProviderProxyChange(value as "inherit" | "direct" | "custom", providerProxyUrl)}
                  disabled={inputsBusy}
                  aria-label={lang === "zh" ? "供应商出口代理模式" : "Provider proxy mode"}
                  options={[
                    { value: "inherit", label: lang === "zh" ? "跟随全局代理设置（默认）" : "Inherit global proxy (default)" },
                    { value: "direct", label: lang === "zh" ? "强制直连（不走代理）" : "Force direct (no proxy)" },
                    { value: "custom", label: lang === "zh" ? "为此供应商单独指定代理" : "Custom proxy URL for this provider" },
                  ]}
                />
                {providerProxyMode === "custom" && (
                  <input
                    type="text"
                    spellCheck={false}
                    value={providerProxyUrl}
                    onChange={(event) => onProviderProxyChange("custom", event.target.value)}
                    placeholder="http://127.0.0.1:7890 / socks5h://127.0.0.1:1080"
                    disabled={inputsBusy}
                  />
                )}
              </div>
            </FieldGroup>
          )}
          <Checkbox
            className="cx-providers-checkbox cx-providers-checkbox--full"
            checked={providerForm.requiresOpenaiAuth}
            onCheckedChange={onRequiresAuthChange}
            label={copy.requiresAuthLabel}
            disabled={inputsBusy}
          />
        </div>
      </section>

      <ProviderHeadersControl
        key={`headers:${editingProviderId ?? "new-provider"}`}
        resetToken={`${selectedPresetId}:${selectedPresetVariantId}:${headersRevision}`}
        lang={lang}
        configText={providerTomlDraft}
        disabled={inputsBusy}
        onConfigChange={onProviderHeadersConfigChange}
        onBusyChange={setHeadersBusy}
        onValidityChange={setHeadersValid}
      />

      <ProviderModelMappings
        key={editingProviderId ?? "new-provider"}
        lang={lang}
        rows={providerModelMappings}
        currentModel={providerForm.model}
        availableModels={availableModels}
        disabled={inputsBusy}
        onChange={onProviderModelMappingsChange}
      />

      <section className="cx-providers-form-section">
        <div className="cx-providers-section-heading"><div><h3>{copy.authPreviewTitle}</h3><p>{copy.authPreviewDescription}</p></div></div>
        <div className="cx-providers-preview">{providerAuthPreview}</div>
      </section>

      <section className="cx-providers-form-section">
        <div className="cx-providers-section-heading cx-providers-section-heading--with-action">
          <div><h3>{copy.tomlTitle}</h3><p>{copy.tomlDescription}</p></div>
          <div className="cx-providers-context-actions">
            <ContextWindowControl lang={lang} configText={providerTomlDraft} onConfigChange={(value) => onProviderTomlDraftChange(value, "context")} disabled={formBusy} onBusyChange={setContextWindowBusy} />
            <button type="button" className="cx-providers-button cx-providers-button--secondary cx-providers-button--small" onClick={() => { setHeadersRevision((value) => value + 1); onResetProviderToml(); }} disabled={formBusy}><RefreshCw size={14} aria-hidden="true" />{copy.resetTomlLabel}</button>
          </div>
        </div>
        <textarea ref={providerTomlRef} className="cx-providers-code-editor cx-providers-toml-editor" aria-label={copy.tomlTitle} value={providerTomlDraft} onChange={(event) => onProviderTomlDraftChange(event.target.value)} disabled={inputsBusy} spellCheck={false} />
      </section>

      <div className="cx-providers-form-actions cx-providers-form-actions--save">
        {!headersValid && <span className="cx-provider-mappings-save-hint">{lang === "zh" ? "请先修正请求头中的错误。" : "Correct the HTTP header errors before saving."}</span>}
        {!mappingsValid && <span className="cx-provider-mappings-save-hint">{lang === "zh" ? "请先修正模型映射中的错误。" : "Correct the model mapping errors before saving."}</span>}
        <button type="button" className="cx-providers-button cx-providers-button--primary" onClick={onSaveProvider} disabled={formBusy || !mappingsValid || !headersValid}>
          {loading ? <Loader2 size={15} className="cx-providers-spin" aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
          {loading ? copy.savingLabel : copy.saveLabel}
        </button>
      </div>
    </>
  );
}

export function ProvidersPage(props: ProvidersPageProps) {
  const isCreating = props.creatingProvider && props.mode !== "list";
  const pageKey = isCreating
    ? "providers:add"
    : `providers:${props.mode}`;

  return (
    <PageTransition pageKey={pageKey}>
      <section className={`cx-providers cx-page cx-providers--${props.mode}`}>
        {props.mode === "list" && <ListPage {...props} />}
        {isCreating && (
          <>
            <ModeHeader
              eyebrow={props.copy.formEyebrow}
              title={props.copy.formAddTitle}
              description={props.copy.formHint}
              cancelLabel={props.copy.cancelLabel}
              onCancel={props.onCancelMode}
              disabled={props.loading}
            />
            <ProviderPresetSection
              lang={props.lang}
              creatingProvider={props.creatingProvider}
              sponsoredPresets={props.sponsoredPresets}
              selectedPresetId={props.selectedPresetId}
              selectedPresetVariantId={props.selectedPresetVariantId}
              onPresetSelect={props.onPresetSelect}
              onPresetVariantSelect={props.onPresetVariantSelect}
              onOpenExternalUrl={props.onOpenExternalUrl}
              disabled={props.loading}
            />
          </>
        )}
        {props.mode === "official" && <OfficialForm {...props} hideHeaderAndPresets={isCreating} />}
        {props.mode === "form" && <ProviderForm {...props} hideHeaderAndPresets={isCreating} />}
      </section>
    </PageTransition>
  );
}
