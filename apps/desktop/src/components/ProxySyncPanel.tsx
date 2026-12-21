import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileKey2,
  Globe,
  Loader2,
  Lock,
  Radar,
  Save,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { Button } from "./ui";
import type { Lang } from "../types";
import "../styles/proxy-sync.css";

export type GlobalProxyMode = "system" | "direct" | "custom";
export type ProviderProxyMode = "inherit" | "direct" | "custom";

export type NetworkProxySettings = {
  global: { mode: GlobalProxyMode; url: string | null };
  overrides: Record<string, { providerId: string; mode: ProviderProxyMode; url: string | null }>;
};

type ProxyTestResult = {
  ok: boolean;
  status: number | null;
  durationMs: number;
  message: string;
  effectiveMode: string;
};

type EncryptedSyncExportResult = {
  path: string;
  providerCount: number;
  promptCount: number;
  workspaceCount: number;
  includeSecrets: boolean;
  message: string;
};

type EncryptedSyncPreview = {
  path: string;
  exportedAt: string;
  appVersion: string;
  includeSecrets: boolean;
  providerCount: number;
  newProviderCount: number;
  promptCount: number;
  newPromptCount: number;
  workspaceCount: number;
  hasProxySettings: boolean;
  hasUsagePricing: boolean;
  providerNames: string[];
};

type EncryptedSyncImportResult = {
  providersApplied: number;
  promptsApplied: number;
  workspacesApplied: number;
  proxyApplied: boolean;
  pricingApplied: boolean;
  message: string;
};

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function ProxySyncPanel({
  lang,
  active = true,
  onSyncImported,
}: {
  lang: Lang;
  active?: boolean;
  onSyncImported?: () => void | Promise<void>;
}) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);

  // --- Proxy State ---
  const [proxyMode, setProxyMode] = useState<GlobalProxyMode>("system");
  const [proxyUrl, setProxyUrl] = useState("");
  const [proxyLoading, setProxyLoading] = useState(false);
  const [proxySaving, setProxySaving] = useState(false);
  const [proxyTesting, setProxyTesting] = useState(false);
  const [proxyTest, setProxyTest] = useState<ProxyTestResult | null>(null);
  const [proxyNotice, setProxyNotice] = useState("");
  const [proxyError, setProxyError] = useState("");

  // --- Encrypted Sync State ---
  const [exportPass, setExportPass] = useState("");
  const [exportPassConfirm, setExportPassConfirm] = useState("");
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [exportBusy, setExportBusy] = useState(false);

  const [importPath, setImportPath] = useState("");
  const [importPass, setImportPass] = useState("");
  const [importPreview, setImportPreview] = useState<EncryptedSyncPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);

  const [syncNotice, setSyncNotice] = useState("");
  const [syncError, setSyncError] = useState("");

  const loadProxy = useCallback(async () => {
    setProxyLoading(true);
    setProxyError("");
    try {
      const settings = await invoke<NetworkProxySettings>("get_network_proxy_settings");
      setProxyMode(settings.global.mode);
      setProxyUrl(settings.global.url ?? "");
    } catch (e) {
      setProxyError(errMsg(e));
    } finally {
      setProxyLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) void loadProxy();
  }, [active, loadProxy]);

  const handleSaveProxy = async () => {
    setProxySaving(true);
    setProxyError("");
    setProxyNotice("");
    try {
      const saved = await invoke<NetworkProxySettings>("save_global_proxy_settings", {
        mode: proxyMode,
        url: proxyMode === "custom" ? proxyUrl.trim() : null,
      });
      setProxyMode(saved.global.mode);
      setProxyUrl(saved.global.url ?? "");
      setProxyNotice(
        tr(
          "全局出口代理已保存，并已同步刷新本地故障转移路由。",
          "Global outbound proxy saved and applied to live failover routes.",
        ),
      );
    } catch (e) {
      setProxyError(errMsg(e));
    } finally {
      setProxySaving(false);
    }
  };

  const handleTestProxy = async () => {
    setProxyTesting(true);
    setProxyError("");
    setProxyTest(null);
    try {
      const result = await invoke<ProxyTestResult>("test_outbound_proxy", {
        mode: proxyMode,
        url: proxyMode === "custom" ? proxyUrl.trim() : null,
        targetUrl: null,
      });
      setProxyTest(result);
    } catch (e) {
      setProxyError(errMsg(e));
    } finally {
      setProxyTesting(false);
    }
  };

  const handleExportSync = async () => {
    setSyncError("");
    setSyncNotice("");
    if (exportPass.length < 6) {
      setSyncError(tr("请先设置至少 6 位字符的加密口令。", "Enter an encryption passphrase of at least 6 characters."));
      return;
    }
    if (exportPass !== exportPassConfirm) {
      setSyncError(tr("两次输入的加密口令不一致。", "Passphrases do not match."));
      return;
    }
    setExportBusy(true);
    try {
      const res = await invoke<EncryptedSyncExportResult | null>("export_encrypted_sync_bundle", {
        password: exportPass,
        includeSecrets,
        lang,
      });
      if (res) {
        setSyncNotice(res.message);
        setExportPass("");
        setExportPassConfirm("");
      }
    } catch (e) {
      setSyncError(errMsg(e));
    } finally {
      setExportBusy(false);
    }
  };

  const handlePickSyncFile = async () => {
    setSyncError("");
    setSyncNotice("");
    try {
      const picked = await invoke<string | null>("pick_encrypted_sync_file", { lang });
      if (picked) {
        setImportPath(picked);
        setImportPreview(null);
      }
    } catch (e) {
      setSyncError(errMsg(e));
    }
  };

  const handlePreviewSync = async () => {
    if (!importPath || importPass.length < 6) {
      setSyncError(tr("请先选择 .codexx-sync 文件并输入口令。", "Choose a .codexx-sync file and enter its passphrase."));
      return;
    }
    setImportBusy(true);
    setSyncError("");
    setSyncNotice("");
    try {
      const preview = await invoke<EncryptedSyncPreview>("preview_encrypted_sync_bundle", {
        path: importPath,
        password: importPass,
      });
      setImportPreview(preview);
    } catch (e) {
      setImportPreview(null);
      setSyncError(errMsg(e));
    } finally {
      setImportBusy(false);
    }
  };

  const handleConfirmImportSync = async () => {
    if (!importPath || !importPreview) return;
    setImportBusy(true);
    setSyncError("");
    setSyncNotice("");
    try {
      const res = await invoke<EncryptedSyncImportResult>("import_encrypted_sync_bundle", {
        path: importPath,
        password: importPass,
      });
      setSyncNotice(res.message);
      setImportPreview(null);
      setImportPass("");
      setImportPath("");
      await loadProxy();
      await onSyncImported?.();
    } catch (e) {
      setSyncError(errMsg(e));
    } finally {
      setImportBusy(false);
    }
  };

  return (
    <section className="cx-proxy-sync">
      {/* Card 1: Outbound Network Proxy */}
      <article className="cx-ps-card">
        <header className="cx-ps-card-head">
          <div>
            <h3><Globe size={17} />{tr("出口网络代理", "Outbound network proxy")}</h3>
            <p>
              {tr(
                "统一控制测速、余额/配额查询、Skills/提示词同步、在线更新与本地路由转发的网络出口；单个供应商也可在“供应商编辑”中单独覆盖。",
                "Controls outbound traffic for connection checks, balance/quota lookups, Skills/prompt sync, updates, and local failover. Individual providers can override this in Provider Editor.",
              )}
            </p>
          </div>
          <Button
            size="sm"
            icon={proxySaving ? <Loader2 size={14} className="cx-page-spin" /> : <Save size={14} />}
            disabled={proxyLoading || proxySaving}
            onClick={() => void handleSaveProxy()}
          >
            {tr("保存代理", "Save proxy")}
          </Button>
        </header>

        <div className="cx-ps-modes" role="radiogroup" aria-label={tr("代理模式", "Proxy mode")}>
          {(
            [
              {
                id: "system" as const,
                zhTitle: "跟随系统代理（默认）",
                enTitle: "System proxy (default)",
                zhDesc: "自动使用操作系统或环境变量里的代理设置。",
                enDesc: "Follows OS and environment proxy settings automatically.",
              },
              {
                id: "direct" as const,
                zhTitle: "强制直连",
                enTitle: "Direct connection",
                zhDesc: "忽略系统代理直接连接，适合国内中转或局域网服务。",
                enDesc: "Bypass system proxy directly. Ideal for local or domestic relays.",
              },
              {
                id: "custom" as const,
                zhTitle: "自定义代理",
                enTitle: "Custom HTTP / SOCKS5",
                zhDesc: "显式指定 http://、https:// 或 socks5h:// 代理地址。",
                enDesc: "Route through an explicit http://, https://, or socks5h:// proxy.",
              },
            ]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={proxyMode === item.id}
              className={`cx-ps-mode-card${proxyMode === item.id ? " is-active" : ""}`}
              onClick={() => {
                setProxyMode(item.id);
                setProxyTest(null);
                setProxyError("");
                setProxyNotice("");
              }}
            >
              <strong>{zh ? item.zhTitle : item.enTitle}</strong>
              <small>{zh ? item.zhDesc : item.enDesc}</small>
            </button>
          ))}
        </div>

        <div className="cx-ps-proxy-row">
          {proxyMode === "custom" ? (
            <input
              type="text"
              spellCheck={false}
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="http://127.0.0.1:7890  /  socks5h://127.0.0.1:1080"
              aria-label={tr("自定义代理地址", "Custom proxy URL")}
            />
          ) : (
            <span className="cx-ps-proxy-hint">
              {proxyMode === "system"
                ? tr("当前模式：自动跟随系统代理（localhost / 127.0.0.1 请求始终直连）。", "Current: System proxy (loopback requests always bypass proxy).")
                : tr("当前模式：强制直连，不走系统代理。", "Current: Direct connection without proxy.")}
            </span>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={proxyTesting ? <Loader2 size={14} className="cx-page-spin" /> : <Radar size={14} />}
            disabled={proxyTesting || (proxyMode === "custom" && !proxyUrl.trim())}
            onClick={() => void handleTestProxy()}
          >
            {proxyTesting ? tr("测速中…", "Testing…") : tr("测试连通性", "Test connectivity")}
          </Button>
        </div>

        {proxyTest && (
          <div className={`cx-ps-banner ${proxyTest.ok ? "cx-ps-banner--ok" : "cx-ps-banner--error"}`}>
            {proxyTest.ok ? <CheckCircle2 size={15} /> : <AlertCircle size={15} />}
            <span>
              {proxyTest.message.includes("ms")
                ? proxyTest.message
                : `${proxyTest.message}（${proxyTest.durationMs} ms）`}
            </span>
          </div>
        )}
        {proxyNotice && (
          <div className="cx-ps-banner cx-ps-banner--ok" role="status">
            <CheckCircle2 size={15} />
            <span>{proxyNotice}</span>
          </div>
        )}
        {proxyError && (
          <div className="cx-ps-banner cx-ps-banner--error" role="alert">
            <AlertCircle size={15} />
            <span>{proxyError}</span>
          </div>
        )}
      </article>

      {/* Card 2: AES-256-GCM Encrypted Snapshot Sync */}
      <article className="cx-ps-card">
        <header className="cx-ps-card-head">
          <div>
            <h3><Lock size={17} />{tr("跨设备加密配置同步（.codexx-sync）", "Encrypted Cross-Device Sync (.codexx-sync)")}</h3>
            <p>
              {tr(
                "两步完成电脑间迁移：导出为本地 AES-256-GCM 加密快照文件（可存放在 iCloud / OneDrive / 网盘），在另一台设备选择该文件并输入口令即可预览并安全合并。口令仅在本地派生密钥，绝不上传任何服务器。",
                "Two-click encrypted backup & migration: export an AES-256-GCM encrypted .codexx-sync file to iCloud/OneDrive/USB, then preview and merge on another machine. Your passphrase never leaves your device.",
              )}
            </p>
          </div>
          <span className="cx-ps-crypto-pill">
            <ShieldCheck size={13} />
            AES-256-GCM · PBKDF2
          </span>
        </header>

        <div className="cx-ps-sync-grid">
          {/* Export Column */}
          <div className="cx-ps-sync-box">
            <h4><Download size={15} />{tr("1. 导出加密快照", "1. Export encrypted snapshot")}</h4>
            <p className="cx-ps-box-desc">
              {tr(
                "打包你的 API 供应商、自定义提示词、出口代理、费用预算与项目工作区清单。",
                "Bundles saved API providers, custom prompts, proxy settings, cost/budget settings, and workspace list.",
              )}
            </p>
            <input
              type="password"
              value={exportPass}
              onChange={(e) => setExportPass(e.target.value)}
              placeholder={tr("设置加密口令（至少 6 位）", "Set passphrase (min 6 chars)")}
              autoComplete="new-password"
            />
            <input
              type="password"
              value={exportPassConfirm}
              onChange={(e) => setExportPassConfirm(e.target.value)}
              placeholder={tr("再次输入口令确认", "Confirm passphrase")}
              autoComplete="new-password"
            />
            <label className="cx-ps-checkbox">
              <input
                type="checkbox"
                checked={includeSecrets}
                onChange={(e) => setIncludeSecrets(e.target.checked)}
              />
              <span>
                {tr(
                  "同时加密打包供应商 API Key（仅本人换机时勾选；默认不导出密钥）",
                  "Include provider API keys inside ciphertext (off by default)",
                )}
              </span>
            </label>
            <Button
              size="sm"
              icon={exportBusy ? <Loader2 size={14} className="cx-page-spin" /> : <Download size={14} />}
              disabled={exportBusy || exportPass.length < 6}
              onClick={() => void handleExportSync()}
            >
              {exportBusy ? tr("加密导出中…", "Exporting…") : tr("导出加密快照…", "Export snapshot…")}
            </Button>
          </div>

          {/* Import Column */}
          <div className="cx-ps-sync-box">
            <h4><Upload size={15} />{tr("2. 从加密快照还原 / 合并", "2. Preview & merge snapshot")}</h4>
            <p className="cx-ps-box-desc">
              {tr(
                "解密后先展示差异预览，确认无误再合并到本地，不会误删本机已有配置。",
                "Decrypts to a read-only preview first before merging safely with your local setup.",
              )}
            </p>
            <div className="cx-ps-file-pick">
              <Button size="sm" variant="secondary" icon={<FileKey2 size={14} />} onClick={() => void handlePickSyncFile()}>
                {tr("选择 .codexx-sync 文件", "Choose .codexx-sync file")}
              </Button>
              {importPath && <code title={importPath}>{importPath.split(/[\\/]/).pop()}</code>}
            </div>
            <input
              type="password"
              value={importPass}
              onChange={(e) => {
                setImportPass(e.target.value);
                setImportPreview(null);
              }}
              placeholder={tr("输入导出时设置的加密口令", "Enter snapshot passphrase")}
              autoComplete="current-password"
            />
            <div className="cx-ps-import-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={importBusy || !importPath || importPass.length < 6}
                icon={importBusy ? <Loader2 size={14} className="cx-page-spin" /> : undefined}
                onClick={() => void handlePreviewSync()}
              >
                {tr("解密并预览", "Decrypt & preview")}
              </Button>
              {importPreview && (
                <Button
                  size="sm"
                  disabled={importBusy}
                  icon={<CheckCircle2 size={14} />}
                  onClick={() => void handleConfirmImportSync()}
                >
                  {tr("确认合并导入", "Confirm merge")}
                </Button>
              )}
            </div>

            {importPreview && (
              <div className="cx-ps-preview">
                <strong>
                  {tr(
                    `快照解密成功（导出自 v${importPreview.appVersion}）`,
                    `Decrypted snapshot (from v${importPreview.appVersion})`,
                  )}
                </strong>
                <ul>
                  <li>
                    {tr(
                      `供应商：共 ${importPreview.providerCount} 家（其中新增 ${importPreview.newProviderCount} 家）`,
                      `Providers: ${importPreview.providerCount} total (${importPreview.newProviderCount} new)`,
                    )}
                  </li>
                  <li>
                    {tr(
                      `自定义提示词：共 ${importPreview.promptCount} 条（新增 ${importPreview.newPromptCount} 条）`,
                      `Custom prompts: ${importPreview.promptCount} total (${importPreview.newPromptCount} new)`,
                    )}
                  </li>
                  <li>
                    {importPreview.includeSecrets
                      ? tr("包含加密 API Key，导入后将更新对应密钥。", "Contains encrypted API keys.")
                      : tr("不含 API Key，合并时会自动保留本机已有密钥。", "Secret-free snapshot; existing local API keys are preserved.")}
                  </li>
                </ul>
              </div>
            )}
          </div>
        </div>

        {syncNotice && (
          <div className="cx-ps-banner cx-ps-banner--ok" role="status">
            <CheckCircle2 size={15} />
            <span>{syncNotice}</span>
          </div>
        )}
        {syncError && (
          <div className="cx-ps-banner cx-ps-banner--error" role="alert">
            <AlertCircle size={15} />
            <span>{syncError}</span>
          </div>
        )}
      </article>
    </section>
  );
}
