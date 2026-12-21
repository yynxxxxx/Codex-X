import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ProviderHeadersEditor } from "./ProviderHeadersEditor";
import { normalizeProviderHeaders, validateProviderHeaders } from "../providerHeaders";
import type { ProviderHeader } from "../providerHeaders";
import { createProviderHeadersControl } from "../providerHeadersControl";
import type { ProviderHeadersControlState } from "../providerHeadersControl";

const READ_BUSY_DELAY_MS = 180;

export function ProviderHeadersControl({ lang, configText, resetToken, disabled = false, onConfigChange, onBusyChange, onValidityChange }: {
  lang: "zh" | "en";
  configText: string;
  resetToken?: string;
  disabled?: boolean;
  onConfigChange: (configText: string) => void;
  onBusyChange: (busy: boolean) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  const runtime = useRef({ configText, onConfigChange, onBusyChange, onValidityChange });
  runtime.current = { configText, onConfigChange, onBusyChange, onValidityChange };
  const control = useRef<ReturnType<typeof createProviderHeadersControl> | null>(null);
  const hasLoadedOnce = useRef(false);
  const busyDelayTimer = useRef<number | null>(null);
  const [rows, setRows] = useState<ProviderHeader[]>([]);
  const [state, setState] = useState<ProviderHeadersControlState>({ busy: true, reading: true, valid: false, error: null });
  // Keep initial SSR render visible so SSR tests see the initial loading state;
  // once the first local read finishes on the client, delay subsequent read indicators
  // so rapid preset switches (<15ms) never flash disabled controls or jump layout.
  const [showBusyUi, setShowBusyUi] = useState(true);

  useEffect(() => {
    const clearBusyTimer = () => {
      if (busyDelayTimer.current !== null) {
        window.clearTimeout(busyDelayTimer.current);
        busyDelayTimer.current = null;
      }
    };

    const instance = createProviderHeadersControl({
      read: (text) => invoke<ProviderHeader[]>("read_provider_headers", { configText: text }),
      update: (text, headers) => invoke<string>("update_provider_headers", { configText: text, headers }),
      getConfigText: () => runtime.current.configText,
      isValid: (next) => validateProviderHeaders(next).valid,
      normalize: normalizeProviderHeaders,
      onRowsChange: setRows,
      onConfigChange: (text) => runtime.current.onConfigChange(text),
      onStateChange: (next) => {
        setState(next);
        clearBusyTimer();
        if (!next.busy) {
          hasLoadedOnce.current = true;
          setShowBusyUi(false);
          runtime.current.onBusyChange(false);
          runtime.current.onValidityChange(next.valid);
          return;
        }
        // Writes always report busy immediately; fast subsequent reads wait 180ms
        // before showing busy status or dimming parent buttons.
        if (!next.reading) {
          setShowBusyUi(true);
          runtime.current.onBusyChange(true);
          runtime.current.onValidityChange(next.valid);
          return;
        }
        if (hasLoadedOnce.current) {
          busyDelayTimer.current = window.setTimeout(() => {
            busyDelayTimer.current = null;
            setShowBusyUi(true);
            runtime.current.onBusyChange(true);
          }, READ_BUSY_DELAY_MS);
        } else {
          setShowBusyUi(true);
          runtime.current.onBusyChange(true);
          runtime.current.onValidityChange(next.valid);
        }
      },
    });
    control.current = instance;
    void instance.load(runtime.current.configText);
    return () => {
      clearBusyTimer();
      instance.dispose();
      if (control.current === instance) control.current = null;
      runtime.current.onBusyChange(false);
      runtime.current.onValidityChange(true);
    };
  }, []);

  const prevResetToken = useRef(resetToken);
  useEffect(() => {
    if (prevResetToken.current === resetToken) return;
    prevResetToken.current = resetToken;
    void control.current?.reset(runtime.current.configText);
  }, [resetToken]);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return undefined;
    }
    const timer = window.setTimeout(() => {
      void control.current?.load(configText);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [configText]);

  const errorText = state.error === "read"
    ? lang === "zh" ? "无法读取 Headers，请检查供应商 TOML 后重试。" : "Could not read headers. Check the provider TOML and retry."
    : lang === "zh" ? "无法更新 Headers，请重试或检查供应商 TOML。" : "Could not update headers. Retry or check the provider TOML.";

  return <div className="cx-provider-headers-control">
    <ProviderHeadersEditor lang={lang} rows={rows} disabled={disabled || (state.reading && showBusyUi)} onChange={(next) => { void control.current?.changeRows(next); }} />
    {state.busy && showBusyUi && <p className="cx-provider-headers-hint" role="status">{state.reading
      ? lang === "zh" ? "正在读取 Headers…" : "Reading headers…"
      : lang === "zh" ? "正在更新配置…" : "Updating configuration…"}</p>}
    {state.error && <div className="cx-provider-headers-feedback"><p className="cx-provider-headers-error" role="status">{errorText}</p><button type="button" className="cx-providers-button cx-providers-button--secondary cx-providers-button--small" disabled={disabled || state.busy} onClick={() => { void control.current?.retry(); }}>{lang === "zh" ? "重试" : "Retry"}</button></div>}
  </div>;
}
