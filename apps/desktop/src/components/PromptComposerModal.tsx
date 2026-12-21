import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronUp, Layers, Loader2, Power, Search, Sparkles, X } from "lucide-react";
import { Button, IconButton, ModalShell } from "./ui";
import type { InstructionTemplate, Lang, PromptInjectionMode, SavedPrompt } from "../types";

export type PromptCompositionPreview = {
  keys: string[];
  items: { key: string; title: string; contentSource: string; chars: number }[];
  mergedContent: string;
  totalChars: number;
  estimatedTokens: number;
};

type PromptComposerModalProps = {
  open: boolean;
  lang: Lang;
  injectionMode: PromptInjectionMode;
  activeKeys: string[];
  instructionTemplates: InstructionTemplate[];
  savedPrompts: SavedPrompt[];
  busy: boolean;
  onClose: () => void;
  onApply: (keys: string[]) => Promise<void> | void;
  onDisableAll?: () => Promise<void> | void;
};

export function PromptComposerModal({
  open,
  lang,
  injectionMode,
  activeKeys,
  instructionTemplates,
  savedPrompts,
  busy,
  onClose,
  onApply,
  onDisableAll,
}: PromptComposerModalProps) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [preview, setPreview] = useState<PromptCompositionPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [error, setError] = useState("");
  const [showMarkdown, setShowMarkdown] = useState(false);

  const catalog = useMemo(
    () => [
      ...instructionTemplates.map((t) => ({
        key: `builtin:${t.id}`,
        title: t.title,
        badge: zh ? "内置" : "Built-in",
      })),
      ...savedPrompts.map((p) => ({
        key: `saved:${p.id}`,
        title: p.title,
        badge: zh ? "自定义" : "Custom",
      })),
    ],
    [instructionTemplates, savedPrompts, zh],
  );

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter((item) => item.title.toLowerCase().includes(q));
  }, [catalog, searchQuery]);

  useEffect(() => {
    if (!open) return;
    setSelectedKeys(activeKeys.filter((k) => catalog.some((item) => item.key === k)));
    setSearchQuery("");
    setError("");
    setShowMarkdown(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (selectedKeys.length === 0) {
      setPreview(null);
      return;
    }
    let alive = true;
    setPreviewLoading(true);
    setError("");
    void invoke<PromptCompositionPreview>("preview_prompt_composition", {
      templateKeys: selectedKeys,
    })
      .then((res) => {
        if (alive) setPreview(res);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setPreviewLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, selectedKeys]);

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : prev.length < 16 ? [...prev, key] : prev,
    );
  };

  const removeKey = (key: string) => {
    setSelectedKeys((prev) => prev.filter((item) => item !== key));
  };

  const moveKey = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= selectedKeys.length) return;
    const next = [...selectedKeys];
    [next[index], next[target]] = [next[target], next[index]];
    setSelectedKeys(next);
  };

  const titleByKey = useMemo(() => new Map(catalog.map((item) => [item.key, item])), [catalog]);

  return (
    <ModalShell
      open={open}
      onClose={() => { if (!busy) onClose(); }}
      title={tr("组合多条指令提示词", "Compose multiple prompts")}
      description={tr(
        `勾选多条提示词并按顺序拼接，一次应用到当前模式（${injectionMode === "append" ? "追加到 AGENTS.md" : "替换指令文件"}）。只勾选 1 条时与普通单条启用完全兼容。`,
        `Select and order multiple prompts to merge cleanly into ${injectionMode === "append" ? "AGENTS.md (append)" : "model_instructions_file (replace)"}.`,
      )}
      size="lg"
      closeLabel={tr("取消", "Cancel")}
      footer={(
        <div className="cx-composer-footer">
          {activeKeys.length > 0 && selectedKeys.length > 0 && onDisableAll && (
            <Button
              variant="ghost"
              disabled={busy}
              icon={<Power size={14} />}
              onClick={() => void onDisableAll()}
              className="cx-composer-footer-disable"
            >
              {activeKeys.length > 1
                ? tr("停用当前组合", "Disable composition")
                : tr("停用当前提示词", "Disable prompt")}
            </Button>
          )}
          <div className="cx-composer-footer-right">
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              {tr("取消", "Cancel")}
            </Button>
            {selectedKeys.length === 0 && activeKeys.length > 0 && onDisableAll ? (
              <Button
                variant="danger"
                disabled={busy}
                icon={busy ? <Loader2 size={15} className="cx-prompts-spin" /> : <Power size={15} />}
                onClick={() => void onDisableAll()}
              >
                {tr("停用全部提示词", "Disable all prompts")}
              </Button>
            ) : (
              <Button
                disabled={busy || selectedKeys.length === 0}
                icon={busy ? <Loader2 size={15} className="cx-prompts-spin" /> : <Sparkles size={15} />}
                onClick={() => void onApply(selectedKeys)}
              >
                {tr(`应用组合 (${selectedKeys.length})`, `Apply composition (${selectedKeys.length})`)}
              </Button>
            )}
          </div>
        </div>
      )}
    >
      <div className="cx-composer-layout">
        <div className="cx-composer-col">
          <div className="cx-composer-col-head">
            <h4>
              <span className="cx-composer-col-num">1</span>
              {tr("勾选要组合的提示词", "Select prompts")}
            </h4>
            <span className="cx-composer-col-count">
              {tr(`共 ${catalog.length} 条`, `${catalog.length} total`)}
            </span>
          </div>
          <div className="cx-composer-search">
            <Search size={14} aria-hidden="true" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr("筛选提示词名称…", "Filter prompts…")}
              aria-label={tr("筛选提示词", "Filter prompts")}
            />
            {searchQuery && (
              <button
                type="button"
                className="cx-composer-search-clear"
                onClick={() => setSearchQuery("")}
                aria-label={tr("清除筛选", "Clear filter")}
              >
                <X size={13} />
              </button>
            )}
          </div>
          <div className="cx-composer-pane">
            {filteredCatalog.length === 0 ? (
              <div className="cx-composer-empty-inline">
                {tr("没有匹配的提示词", "No matching prompts")}
              </div>
            ) : (
              <ul className="cx-composer-pick-list">
                {filteredCatalog.map((item) => {
                  const checked = selectedKeys.includes(item.key);
                  const order = checked ? selectedKeys.indexOf(item.key) + 1 : null;
                  return (
                    <li key={item.key}>
                      <button
                        type="button"
                        className={`cx-composer-pick-item${checked ? " is-checked" : ""}`}
                        onClick={() => toggleKey(item.key)}
                      >
                        <span className="cx-composer-check" aria-hidden="true">
                          {checked ? <Check size={12} strokeWidth={2.6} /> : null}
                        </span>
                        <span className="cx-composer-pick-title" title={item.title}>{item.title}</span>
                        <span className={`cx-composer-pick-badge${order ? " is-order" : ""}`}>
                          {order ? `#${order}` : item.badge}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>

        <div className="cx-composer-col">
          <div className="cx-composer-col-head">
            <h4>
              <span className="cx-composer-col-num">2</span>
              {tr("拼接顺序与预览", "Order & live preview")}
            </h4>
            {selectedKeys.length > 0 && (
              <button
                type="button"
                className="cx-composer-clear-btn"
                onClick={() => setSelectedKeys([])}
              >
                {tr("清空已选", "Clear all")}
              </button>
            )}
          </div>
          <div className="cx-composer-pane cx-composer-pane--order">
            {selectedKeys.length === 0 ? (
              <div className="cx-composer-empty">
                <Layers size={22} aria-hidden="true" />
                <strong>{tr("尚未选择提示词", "No prompts selected")}</strong>
                <p>
                  {tr(
                    "从左侧勾选 1 条或多条提示词（推荐 2–4 条模块化组合，如通用规则 + 语言规范 + 代码审查）。",
                    "Pick 1 or more prompts on the left (e.g. general rules + language style + code review).",
                  )}
                </p>
              </div>
            ) : (
              <ol className="cx-composer-order-list">
                {selectedKeys.map((key, index) => (
                  <li key={key}>
                    <span className="cx-composer-step">{index + 1}</span>
                    <strong title={titleByKey.get(key)?.title ?? key}>
                      {titleByKey.get(key)?.title ?? key}
                    </strong>
                    <div className="cx-composer-order-actions">
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={tr("上移", "Move up")}
                        icon={<ArrowUp size={13} />}
                        disabled={index === 0}
                        onClick={() => moveKey(index, -1)}
                      />
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={tr("下移", "Move down")}
                        icon={<ArrowDown size={13} />}
                        disabled={index === selectedKeys.length - 1}
                        onClick={() => moveKey(index, 1)}
                      />
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={tr("移除", "Remove")}
                        icon={<X size={13} />}
                        onClick={() => removeKey(key)}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>

          {selectedKeys.length > 0 && (
            <div className="cx-composer-stats">
              {previewLoading ? (
                <span className="cx-composer-stat-pill">
                  <Loader2 size={12} className="cx-prompts-spin" />
                  {tr("计算中…", "Previewing…")}
                </span>
              ) : preview ? (
                <>
                  <span className="cx-composer-stat-pill">
                    {tr(`共 ${preview.totalChars.toLocaleString()} 字符`, `${preview.totalChars.toLocaleString()} chars`)}
                  </span>
                  <span className="cx-composer-stat-pill">
                    {tr(`约 ${preview.estimatedTokens.toLocaleString()} Token`, `~${preview.estimatedTokens.toLocaleString()} tokens`)}
                  </span>
                  <button
                    type="button"
                    className="cx-composer-preview-toggle"
                    onClick={() => setShowMarkdown((v) => !v)}
                  >
                    {showMarkdown ? tr("收起合并内容", "Hide preview") : tr("查看合并内容", "Preview text")}
                    {showMarkdown ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                </>
              ) : null}
            </div>
          )}

          {showMarkdown && preview && (
            <pre className="cx-composer-markdown">{preview.mergedContent}</pre>
          )}
          {error && <p className="cx-composer-error" role="alert">{error}</p>}
        </div>
      </div>
    </ModalShell>
  );
}
