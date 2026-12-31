import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, Link2, Loader2, ShieldAlert } from "lucide-react";
import { Button, ModalShell } from "./ui";
import type { Lang } from "../types";
import type { ProviderProxyMode } from "./ProxySyncPanel";

export type DeepLinkProviderPayload = {
  rawUrl: string;
  providerName: string;
  baseUrl: string;
  model: string;
  apiKey: string | null;
  upstreamApi: string | null;
  wireApi: string;
  proxyMode: ProviderProxyMode | null;
  proxyUrl: string | null;
};

export function DeepLinkImportModal({
  open,
  lang,
  initialUrl,
  onClose,
  onConfirmSave,
}: {
  open: boolean;
  lang: Lang;
  initialUrl?: string;
  onClose: () => void;
  onConfirmSave: (payload: DeepLinkProviderPayload) => Promise<void> | void;
}) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const [urlInput, setUrlInput] = useState(initialUrl ?? "");
  const [parsed, setParsed] = useState<DeepLinkProviderPayload | null>(null);
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const parseUrl = async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setParsed(null);
      setError("");
      return;
    }
    setParsing(true);
    setError("");
    try {
      const result = await invoke<DeepLinkProviderPayload>("parse_deep_link", { url: trimmed });
      setParsed(result);
    } catch (e) {
      setParsed(null);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setParsing(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setUrlInput(initialUrl ?? "");
    setError("");
    if (initialUrl?.trim()) {
      void parseUrl(initialUrl);
    } else {
      setParsed(null);
    }
  }, [open, initialUrl]);

  const handleSave = async () => {
    if (!parsed || saving) return;
    setSaving(true);
    setError("");
    try {
      await onConfirmSave(parsed);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      open={open}
      onClose={() => { if (!saving) onClose(); }}
      title={tr("导入供应商分享链接 (codexx://)", "Import provider share link (codexx://)")}
      description={tr(
        "用于快速接收他人或另一台电脑分享的供应商配置模板（包含名称、接口地址、默认模型与协议，默认不含 API Key）。核对域名可信后再保存，绝不自动写入当前配置。",
        "Import a shared provider template (name, Base URL, default model, protocol — API key excluded by default). Always review the domain before saving.",
      )}
      size="md"
      closeLabel={tr("取消", "Cancel")}
      footer={(
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            {tr("取消", "Cancel")}
          </Button>
          <Button
            disabled={!parsed || saving}
            icon={saving ? <Loader2 size={15} className="cx-page-spin" /> : <Link2 size={15} />}
            onClick={() => void handleSave()}
          >
            {saving ? tr("保存中…", "Saving…") : tr("确认保存到供应商列表", "Save provider")}
          </Button>
        </>
      )}
    >
      <div className="cx-deeplink-modal">
        <div className="cx-deeplink-input-row">
          <input
            type="text"
            spellCheck={false}
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="codexx://provider?name=...&baseUrl=https://...&model=gpt-5.4"
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={parsing || !urlInput.trim()}
            onClick={() => void parseUrl(urlInput)}
          >
            {parsing ? tr("解析中…", "Parsing…") : tr("解析", "Parse")}
          </Button>
        </div>

        {error && (
          <div className="cx-ps-banner cx-ps-banner--error" role="alert">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        {parsed && (
          <div className="cx-deeplink-preview">
            <div className="cx-deeplink-warn">
              <ShieldAlert size={15} />
              <span>
                {tr(
                  "请确认下方接口域名可信。保存后不会自动覆盖你当前正在使用的供应商，你可以在列表中自行启用。",
                  "Verify the API domain below before saving. This adds to your list without switching your active provider.",
                )}
              </span>
            </div>
            <label>
              {tr("供应商名称", "Provider name")}
              <input
                value={parsed.providerName}
                onChange={(e) => setParsed({ ...parsed, providerName: e.target.value })}
              />
            </label>
            <label>
              {tr("接口地址 (Base URL)", "Base URL")}
              <input value={parsed.baseUrl} readOnly />
            </label>
            <div className="cx-deeplink-two">
              <label>
                {tr("默认模型", "Default model")}
                <input
                  value={parsed.model}
                  onChange={(e) => setParsed({ ...parsed, model: e.target.value })}
                />
              </label>
              <label>
                {tr("上游协议", "Upstream protocol")}
                <input value={parsed.upstreamApi || "responses"} readOnly />
              </label>
            </div>
            {parsed.proxyMode && parsed.proxyMode !== "inherit" && (
              <label>
                {tr("代理（链接指定，保存后生效）", "Proxy (set by this link)")}
                <input
                  value={
                    parsed.proxyMode === "custom"
                      ? parsed.proxyUrl ?? ""
                      : tr("直连（不使用代理）", "Direct (no proxy)")
                  }
                  readOnly
                />
              </label>
            )}
            <label>
              {tr("API Key（链接未携带时可留空或在此填入）", "API Key (optional)")}
              <input
                type="password"
                value={parsed.apiKey ?? ""}
                onChange={(e) => setParsed({ ...parsed, apiKey: e.target.value || null })}
                placeholder="sk-..."
              />
            </label>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
