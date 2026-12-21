import { useId } from "react";
import { Plus, RotateCcw, Trash2 } from "lucide-react";
import { Select } from "./ui";
import {
  createProviderHeader,
  removeProviderHeader,
  updateProviderHeader,
  validateProviderHeaders,
} from "../providerHeaders";
import type { ProviderHeader, ProviderHeaderSource } from "../providerHeaders";
import {
  applyProviderHeaderPreset,
  inspectProviderUserAgentState,
  PROVIDER_HEADER_NATIVE_PRESET,
  providerHeaderPresetOptions,
  providerHeaderValuePlaceholder,
} from "../providerHeaderPresets";
import "../styles/provider-headers.css";

export function ProviderHeadersEditor({ lang, rows, disabled = false, onChange }: {
  lang: "zh" | "en";
  rows: readonly ProviderHeader[];
  disabled?: boolean;
  onChange: (rows: ProviderHeader[]) => void;
}) {
  const id = useId();
  const copy = lang === "zh" ? {
    title: "自定义请求头 Headers", optional: "可选", hint: "按供应商要求设置 User-Agent（客户端标识）或其他附加请求头；不填写时使用默认设置。",
    presets: "User-Agent 预设", presetHint: "预设只管理 User-Agent，其他请求头保留；选“原生默认（不覆盖）”或删除 User-Agent 行即可恢复程序原生请求头。预设是否适用以供应商要求为准。",
    uaStatusLabel: "当前 User-Agent",
    uaNativeBadge: "原生默认",
    uaNativeDesc: "未覆盖 User-Agent：直连使用 Codex 原生请求头，本地路由透传客户端原生请求头。",
    uaPresetBadge: (name: string) => `预设覆盖 · ${name}`,
    uaPresetDesc: "将使用所选预设覆盖 User-Agent，其他自定义请求头保留。",
    uaCustomStaticBadge: "自定义固定值",
    uaCustomStaticDesc: "已配置自定义 User-Agent 覆盖程序原生请求头。",
    uaCustomEnvBadge: "环境变量",
    uaCustomEnvDesc: "将从指定环境变量读取 User-Agent 并覆盖原生请求头。",
    uaEmptyOverrideBadge: "空值覆盖",
    uaEmptyOverrideDesc: "当前存在空的 User-Agent 行，保存后会覆盖原生请求头；如需使用程序原生请求头请点击“恢复原生默认”移除。",
    uaDuplicateBadge: "重复项",
    uaDuplicateDesc: "检测到多条 User-Agent 请求头，请删除重复项或点击“恢复原生默认”一键清除。",
    restoreNativeUa: "恢复原生默认",
    envHint: "环境变量模式只保存变量名；直连由 Codex 读取，路由由 Codex-X 读取，请在启动对应应用前设置。",
    add: "添加 Header", empty: "尚未配置自定义 Headers", name: "名称", value: "值", source: "值来源", literal: "固定值", env: "环境变量", remove: "删除 Header",
    placeholder: "例如 User-Agent", envPlaceholder: "例如 PROVIDER_HEADER_VALUE", fix: "请先修正标红的 Headers，再保存供应商。",
    row: (index: number) => `第 ${index + 1} 行`,
  } : {
    title: "Custom headers", optional: "Optional", hint: "Set User-Agent (client identification) or other HTTP headers required by your provider. Leave them empty to keep the defaults.",
    presets: "User-Agent presets", presetHint: "Presets manage only User-Agent and keep other headers. Choose \"Native default (no override)\" or remove the User-Agent row to restore the program's native header. Check your provider requirements before choosing one.",
    uaStatusLabel: "Active User-Agent",
    uaNativeBadge: "Native default",
    uaNativeDesc: "No User-Agent override: direct requests use Codex's native header, and local routing forwards the client's native header.",
    uaPresetBadge: (name: string) => `Preset · ${name}`,
    uaPresetDesc: "Overrides User-Agent with the selected preset while keeping all other headers.",
    uaCustomStaticBadge: "Custom literal",
    uaCustomStaticDesc: "Overrides the native User-Agent with a custom literal value.",
    uaCustomEnvBadge: "Environment variable",
    uaCustomEnvDesc: "Reads User-Agent from the configured environment variable, overriding the native header.",
    uaEmptyOverrideBadge: "Empty override",
    uaEmptyOverrideDesc: "An empty User-Agent row still overrides the native header. Click \"Restore native default\" to remove it.",
    uaDuplicateBadge: "Duplicate",
    uaDuplicateDesc: "Multiple User-Agent rows are present. Remove extras or click \"Restore native default\" to clear them.",
    restoreNativeUa: "Restore native default",
    envHint: "Environment mode saves only the variable name. Set it before launching Codex for direct requests, or Codex-X for routed requests.",
    add: "Add header", empty: "No custom headers configured", name: "Name", value: "Value", source: "Value source", literal: "Literal value", env: "Environment variable", remove: "Remove header",
    placeholder: "e.g. User-Agent", envPlaceholder: "e.g. PROVIDER_HEADER_VALUE", fix: "Correct the highlighted headers before saving this provider.",
    row: (index: number) => `Row ${index + 1}`,
  };
  const validation = validateProviderHeaders(rows, lang);
  const uaState = inspectProviderUserAgentState(rows);
  const uaStatus = (() => {
    switch (uaState.mode) {
      case "native_default":
        return { tone: "native", badge: copy.uaNativeBadge, desc: copy.uaNativeDesc };
      case "custom_static":
        return { tone: "override", badge: copy.uaCustomStaticBadge, desc: copy.uaCustomStaticDesc };
      case "custom_env":
        return { tone: "override", badge: copy.uaCustomEnvBadge, desc: copy.uaCustomEnvDesc };
      case "empty_override":
        return { tone: "warn", badge: copy.uaEmptyOverrideBadge, desc: copy.uaEmptyOverrideDesc };
      case "duplicate":
        return { tone: "warn", badge: copy.uaDuplicateBadge, desc: copy.uaDuplicateDesc };
      default:
        return {
          tone: "override",
          badge: copy.uaPresetBadge(uaState.presetLabel ? uaState.presetLabel[lang] : uaState.mode),
          desc: copy.uaPresetDesc,
        };
    }
  })();
  const update = (index: number, patch: Partial<ProviderHeader>) => {
    if (!disabled) onChange(updateProviderHeader(rows, index, patch));
  };

  return <section className="cx-provider-headers" aria-labelledby={`${id}-title`}>
    <div className="cx-provider-headers-heading">
      <div><strong id={`${id}-title`}>{copy.title}<span>{copy.optional}</span></strong><p>{copy.hint}</p></div>
      <div className="cx-provider-headers-actions">
        <Select className="cx-provider-headers-presets" size="md" aria-label={copy.presets} aria-describedby={`${id}-preset-hint`} value="" placeholder={copy.presets} disabled={disabled}
          options={providerHeaderPresetOptions(lang)}
          onValueChange={(selected) => {
            if (!disabled && selected) onChange(applyProviderHeaderPreset(rows, selected));
          }} />
        <button type="button" className="cx-providers-button cx-providers-button--secondary cx-provider-headers-add" disabled={disabled} onClick={() => onChange([...rows, createProviderHeader()])}><Plus size={14} aria-hidden="true" />{copy.add}</button>
      </div>
    </div>
    <p className="cx-provider-headers-hint cx-provider-headers-preset-hint" id={`${id}-preset-hint`}>{copy.presetHint}</p>
    <div className={`cx-provider-ua-status cx-provider-ua-status--${uaStatus.tone}`} data-ua-mode={uaState.mode}>
      <div className="cx-provider-ua-status-copy">
        <span className="cx-provider-ua-status-label">{copy.uaStatusLabel}</span>
        <span className="cx-provider-ua-status-badge">{uaStatus.badge}</span>
        <span className="cx-provider-ua-status-desc">{uaStatus.desc}</span>
      </div>
      {uaState.overridesNative && <button type="button" className="cx-providers-button cx-providers-button--secondary cx-providers-button--small cx-provider-ua-reset" disabled={disabled} onClick={() => { if (!disabled) onChange(applyProviderHeaderPreset(rows, PROVIDER_HEADER_NATIVE_PRESET.id)); }}><RotateCcw size={13} aria-hidden="true" />{copy.restoreNativeUa}</button>}
    </div>
    {rows.length === 0 ? <p className="cx-provider-headers-empty">{copy.empty}</p> : <div className="cx-provider-headers-rows">
      {rows.map((row, index) => {
        const error = validation.errors[index];
        return <div key={index} className="cx-provider-header-row" role="group" aria-label={copy.row(index)}>
          <div className="cx-provider-header-field cx-provider-header-field--name">
            <label htmlFor={`${id}-${index}-name`}>{copy.name}</label>
            <input id={`${id}-${index}-name`} value={row.name} placeholder={copy.placeholder} aria-label={`${copy.name} · ${copy.row(index)}`} aria-invalid={Boolean(error.name)} aria-describedby={error.name ? `${id}-${index}-name-error` : undefined} onChange={(event) => update(index, { name: event.currentTarget.value })} disabled={disabled} autoComplete="off" autoCapitalize="none" spellCheck={false} />
            {error.name && <small id={`${id}-${index}-name-error`}>{error.name}</small>}
          </div>
          <div className="cx-provider-header-field cx-provider-header-field--source">
            <label htmlFor={`${id}-${index}-source`}>{copy.source}</label>
            <Select id={`${id}-${index}-source`} className="cx-provider-header-source" size="md" value={row.source} aria-label={`${copy.source} · ${copy.row(index)}`} aria-invalid={Boolean(error.source)} aria-describedby={error.source ? `${id}-${index}-source-error` : undefined} disabled={disabled}
              options={[{ value: "static", label: copy.literal }, { value: "env", label: copy.env }]}
              onValueChange={(source) => update(index, { source: source as ProviderHeaderSource })} />
            {error.source && <small id={`${id}-${index}-source-error`}>{error.source}</small>}
          </div>
          <div className="cx-provider-header-field cx-provider-header-field--value">
            <label htmlFor={`${id}-${index}-value`}>{row.source === "env" ? copy.env : copy.value}</label>
            <input id={`${id}-${index}-value`} value={row.value} placeholder={row.source === "env" ? copy.envPlaceholder : providerHeaderValuePlaceholder(row.name, lang)} aria-label={`${row.source === "env" ? copy.env : copy.value} · ${copy.row(index)}`} aria-invalid={Boolean(error.value)} aria-describedby={error.value ? `${id}-${index}-value-error` : row.source === "env" ? `${id}-env-hint` : undefined} onChange={(event) => update(index, { value: event.currentTarget.value })} disabled={disabled} autoComplete="off" autoCapitalize="none" spellCheck={false} />
            {error.value && <small id={`${id}-${index}-value-error`}>{error.value}</small>}
          </div>
          <button type="button" className="cx-providers-icon-button cx-providers-icon-button--danger cx-provider-header-remove" title={`${copy.remove} · ${copy.row(index)}`} aria-label={`${copy.remove} · ${copy.row(index)}`} disabled={disabled} onClick={() => onChange(removeProviderHeader(rows, index))}><Trash2 size={14} aria-hidden="true" /></button>
        </div>;
      })}
    </div>}
    <p className="cx-provider-headers-hint" id={`${id}-env-hint`}>{copy.envHint}</p>
    {rows.some((row) => row.name.trim().toLowerCase() === "authorization") && <p className="cx-provider-headers-hint">{lang === "zh" ? "直连使用 Authorization Header 认证时，请留空 API Key；填写 API Key 会替换原有 Authorization。" : "For direct Authorization header authentication, leave API Key empty. An explicit API Key replaces the existing Authorization header."}</p>}
    {!validation.valid && <p className="cx-provider-headers-error" role="status">{copy.fix}</p>}
  </section>;
}
