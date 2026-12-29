import { useId } from "react";
import type { ReactNode } from "react";
import { Check, SlidersHorizontal } from "lucide-react";
import "../styles/provider-preset-picker.css";

export type KnownProviderPresetBrand = "custom" | "openai" | "deepseek" | "minimax" | "mimo" | "qwen" | "kimi" | "glm" | "doubao" | "codecat" | "88api" | "pateway";
export type ProviderPresetBrand = KnownProviderPresetBrand | (string & {});

const MASKED_BRAND_LOGOS = new Set<string>(["openai", "deepseek", "minimax", "mimo", "qwen", "kimi", "glm"]);

export type ProviderPresetChoice = {
  id: string;
  name: string;
  nameEn?: string;
  brand: ProviderPresetBrand;
  iconSrc?: string;
  subtitle?: string;
  subtitleEn?: string;
};

function PresetMark({ brand, name, iconSrc }: { brand: ProviderPresetBrand; name: string; iconSrc?: string }) {
  if (iconSrc) {
    return <span className={`cx-preset-mark cx-preset-mark--image cx-preset-mark--${brand}`} aria-hidden="true">
      <img className="cx-preset-brand-img" src={iconSrc} alt="" />
    </span>;
  }
  if (brand === "custom") {
    return <span className="cx-preset-mark cx-preset-mark--custom" aria-hidden="true">
      <SlidersHorizontal size={19} strokeWidth={1.8} />
    </span>;
  }
  if (brand === "doubao") {
    return <span className="cx-preset-mark cx-preset-mark--doubao" aria-hidden="true">豆</span>;
  }
  if (!MASKED_BRAND_LOGOS.has(brand)) {
    const initial = name.trim().slice(0, 1).toUpperCase() || "?";
    return <span className="cx-preset-mark cx-preset-mark--fallback" aria-hidden="true">{initial}</span>;
  }
  const logo = brand === "openai" ? "/openai.svg" : `/provider-logos/${brand}.svg`;
  return <span className={`cx-preset-mark cx-preset-mark--${brand}`} aria-hidden="true">
    <span className="cx-preset-brand-logo" style={{ WebkitMaskImage: `url("${logo}")`, maskImage: `url("${logo}")` }} />
  </span>;
}

export function ProviderPresetPicker({ lang, presets, sponsoredPresets = [], selectedId, disabled = false, onSelect, children }: {
  lang: "zh" | "en";
  presets: readonly ProviderPresetChoice[];
  sponsoredPresets?: readonly ProviderPresetChoice[];
  selectedId: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
  children?: ReactNode;
}) {
  const id = useId();
  const title = lang === "zh" ? "预设供应商" : "Provider presets";
  const sponsoredTitle = lang === "zh" ? "第三方 API 供应商推荐" : "Recommended API Providers";

  const renderPresetOption = (preset: ProviderPresetChoice) => {
    const name = lang === "en" ? preset.nameEn ?? preset.name : preset.name;
    return <label className="cx-preset-option" key={preset.id}>
      <input className="cx-preset-radio" type="radio" name={`${id}-provider-preset`} value={preset.id} checked={preset.id === selectedId} onChange={() => onSelect(preset.id)} aria-label={name} />
      <span className="cx-preset-card">
        <PresetMark brand={preset.brand} name={name} iconSrc={preset.iconSrc} />
        <span className="cx-preset-copy"><strong>{name}</strong></span>
        <span className="cx-preset-selected" aria-hidden="true"><Check size={13} strokeWidth={2.8} /></span>
      </span>
    </label>;
  };

  return <section className="cx-preset-picker" aria-label={title}>
    <fieldset className="cx-preset-fieldset" disabled={disabled} aria-label={title}>
      <div className="cx-preset-grid">
        {presets.map(renderPresetOption)}
      </div>
      {sponsoredPresets.length > 0 && (
        <div className="cx-preset-group cx-preset-group--sponsored" role="group" aria-label={sponsoredTitle}>
          <div className="cx-preset-group-label">{sponsoredTitle}</div>
          <div className="cx-preset-grid">
            {sponsoredPresets.map(renderPresetOption)}
          </div>
        </div>
      )}
    </fieldset>
    {children && <div className="cx-preset-details">{children}</div>}
  </section>;
}
