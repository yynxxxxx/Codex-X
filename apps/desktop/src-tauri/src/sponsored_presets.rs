use crate::error::{CodexxError, Result};
#[cfg(test)]
use crate::remote::fetch_first_valid_with;
use crate::remote::{fetch_first_valid, remote_client, RemoteSource};
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::io::Read;

const PRESETS_API_KEY: &str = "Codex-X Sponsored Presets API";
const PRESETS_STATIC_KEY: &str = "Codex-X Sponsored Presets";
const PRESET_SOURCES: [RemoteSource<'static>; 2] = [
    RemoteSource::new(
        PRESETS_API_KEY,
        "https://codex-x.site/api/sponsored-presets",
        Some("application/json"),
    ),
    RemoteSource::new(
        PRESETS_STATIC_KEY,
        "https://codex-x.site/sponsored-presets.json",
        Some("application/json"),
    ),
];

const MAX_CATALOG_JSON_BYTES: usize = 256 * 1024;
const MAX_PRESETS: usize = 12;
const MAX_VARIANTS_PER_PRESET: usize = 6;
const MAX_MODELS_PER_VARIANT: usize = 20;
const MAX_ICON_BYTES: u64 = 128 * 1024;
const ALLOWED_ICON_PREFIX: &str = "https://codex-x.site/assets/";
const BUNDLED_ICON_PATHS: &[&str] = &[
    "/provider-logos/codecat.png",
    "/provider-logos/88api.png",
    "/provider-logos/pateway.png",
];

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSponsoredCatalog {
    schema_version: u32,
    #[serde(default)]
    updated_at: Option<String>,
    presets: Vec<RawSponsoredPreset>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSponsoredPreset {
    id: String,
    name: String,
    #[serde(default)]
    name_en: Option<String>,
    brand: String,
    #[serde(default)]
    icon_path: Option<String>,
    #[serde(default)]
    icon_url: Option<String>,
    #[serde(default)]
    subtitle: Option<String>,
    #[serde(default)]
    subtitle_en: Option<String>,
    variants: Vec<RawSponsoredVariant>,
    #[serde(default)]
    sources: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawSponsoredVariant {
    id: String,
    label: String,
    #[serde(default)]
    label_en: Option<String>,
    provider_name: String,
    base_url: String,
    #[serde(default)]
    upstream_api: Option<String>,
    models: Vec<RawModelMapping>,
    note: String,
    #[serde(default)]
    note_en: Option<String>,
    #[serde(default)]
    action_label: Option<String>,
    #[serde(default)]
    action_label_en: Option<String>,
    #[serde(default)]
    action_url: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SponsoredModelMapping {
    pub(crate) model: String,
    pub(crate) display_name: String,
    pub(crate) context_window: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawModelMapping {
    model: String,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    context_window: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SponsoredPresetVariant {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) label_en: String,
    pub(crate) provider_name: String,
    pub(crate) base_url: String,
    pub(crate) upstream_api: String,
    pub(crate) models: Vec<SponsoredModelMapping>,
    pub(crate) note: String,
    pub(crate) note_en: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) action_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) action_label_en: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) action_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SponsoredPreset {
    pub(crate) id: String,
    pub(crate) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) name_en: Option<String>,
    pub(crate) brand: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) icon_src: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) subtitle: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) subtitle_en: Option<String>,
    pub(crate) variants: Vec<SponsoredPresetVariant>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(crate) sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RemoteSponsoredPresetsCatalog {
    pub(crate) schema_version: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) updated_at: Option<String>,
    pub(crate) presets: Vec<SponsoredPreset>,
}

fn valid_slug(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 32
        && trimmed
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn valid_https_url(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.chars().any(char::is_whitespace) {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" || parsed.host_str().is_none() {
        return None;
    }
    Some(trimmed.to_string())
}

fn valid_upstream_api(value: Option<&str>) -> Option<String> {
    let normalized = value.unwrap_or("responses").trim();
    match normalized {
        "responses" | "chat_completions" | "anthropic_messages" | "gemini" => {
            Some(normalized.to_string())
        }
        _ => None,
    }
}

fn valid_icon_url(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if !trimmed.starts_with(ALLOWED_ICON_PREFIX)
        || trimmed.contains("..")
        || trimmed.contains('@')
        || trimmed.contains('?')
        || trimmed.contains('#')
        || trimmed.chars().any(char::is_whitespace)
    {
        return None;
    }
    let parsed = reqwest::Url::parse(trimmed).ok()?;
    if parsed.scheme() != "https" || parsed.host_str() != Some("codex-x.site") {
        return None;
    }
    Some(trimmed.to_string())
}

fn detect_safe_image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn encode_icon_data_uri(bytes: &[u8]) -> Option<String> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_ICON_BYTES {
        return None;
    }
    let mime = detect_safe_image_mime(bytes)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Some(format!("data:{mime};base64,{encoded}"))
}

fn fetch_icon_bytes(url: &str) -> Option<Vec<u8>> {
    let client = remote_client().ok()?;
    let response = client.get(url).send().ok()?;
    if !response.status().is_success() {
        return None;
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_ICON_BYTES)
    {
        return None;
    }
    let mut bytes = Vec::new();
    response
        .take(MAX_ICON_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_ICON_BYTES {
        return None;
    }
    Some(bytes)
}

fn parse_catalog_with_icon_fetcher<F>(
    body: &str,
    mut fetch_icon: F,
) -> Result<RemoteSponsoredPresetsCatalog>
where
    F: FnMut(&str) -> Option<Vec<u8>>,
{
    if body.len() > MAX_CATALOG_JSON_BYTES {
        return Err(CodexxError::Config("推荐供应商清单超过大小上限".to_string()));
    }
    let raw: RawSponsoredCatalog = serde_json::from_str(body)
        .map_err(|_| CodexxError::Config("推荐供应商清单格式无效".to_string()))?;
    if raw.schema_version != 1 {
        return Err(CodexxError::Config("推荐供应商清单版本不受支持".to_string()));
    }
    if raw.presets.len() > MAX_PRESETS {
        return Err(CodexxError::Config("推荐供应商清单条目过多".to_string()));
    }

    let mut presets = Vec::with_capacity(raw.presets.len());
    for entry in raw.presets {
        if !valid_slug(&entry.id) || !valid_slug(&entry.brand) {
            continue;
        }
        let name = entry.name.trim();
        if name.is_empty() || name.len() > 80 {
            continue;
        }
        if entry.variants.is_empty() || entry.variants.len() > MAX_VARIANTS_PER_PRESET {
            continue;
        }

        let mut variants = Vec::with_capacity(entry.variants.len());
        for variant in entry.variants {
            if !valid_slug(&variant.id) {
                continue;
            }
            let Some(base_url) = valid_https_url(&variant.base_url) else {
                continue;
            };
            let Some(upstream_api) = valid_upstream_api(variant.upstream_api.as_deref()) else {
                continue;
            };
            let label = variant.label.trim();
            let provider_name = variant.provider_name.trim();
            let note = variant.note.trim();
            if label.is_empty() || provider_name.is_empty() || note.is_empty() {
                continue;
            }
            let models: Vec<SponsoredModelMapping> = variant
                .models
                .into_iter()
                .take(MAX_MODELS_PER_VARIANT)
                .filter_map(|item| {
                    let model = item.model.trim();
                    if model.is_empty() || model.len() > 120 {
                        return None;
                    }
                    let display_name = item
                        .display_name
                        .as_deref()
                        .map(str::trim)
                        .filter(|value| !value.is_empty())
                        .unwrap_or(model)
                        .to_string();
                    Some(SponsoredModelMapping {
                        model: model.to_string(),
                        display_name,
                        context_window: item.context_window,
                    })
                })
                .collect();
            if models.is_empty() {
                continue;
            }

            let action_url = variant
                .action_url
                .as_deref()
                .and_then(valid_https_url);
            let action_label = action_url.as_ref().and_then(|_| {
                variant
                    .action_label
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .map(ToString::to_string)
            });
            let action_label_en = action_label.as_ref().map(|fallback| {
                variant
                    .action_label_en
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(fallback)
                    .to_string()
            });

            variants.push(SponsoredPresetVariant {
                id: variant.id.trim().to_string(),
                label: label.to_string(),
                label_en: variant
                    .label_en
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(label)
                    .to_string(),
                provider_name: provider_name.to_string(),
                base_url,
                upstream_api,
                models,
                note: note.to_string(),
                note_en: variant
                    .note_en
                    .as_deref()
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
                    .unwrap_or(note)
                    .to_string(),
                action_label,
                action_label_en,
                action_url,
            });
        }

        if variants.is_empty() {
            continue;
        }

        let icon_src = entry
            .icon_path
            .as_deref()
            .map(str::trim)
            .filter(|path| BUNDLED_ICON_PATHS.contains(path))
            .map(ToString::to_string)
            .or_else(|| {
                let url = entry.icon_url.as_deref().and_then(valid_icon_url)?;
                let bytes = fetch_icon(&url)?;
                encode_icon_data_uri(&bytes)
            });

        let sources: Vec<String> = entry
            .sources
            .iter()
            .filter_map(|url| valid_https_url(url))
            .collect();

        presets.push(SponsoredPreset {
            id: entry.id.trim().to_string(),
            name: name.to_string(),
            name_en: entry
                .name_en
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string),
            brand: entry.brand.trim().to_string(),
            icon_src,
            subtitle: entry
                .subtitle
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string),
            subtitle_en: entry
                .subtitle_en
                .as_deref()
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(ToString::to_string),
            variants,
            sources,
        });
    }

    Ok(RemoteSponsoredPresetsCatalog {
        schema_version: raw.schema_version,
        updated_at: raw
            .updated_at
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(ToString::to_string),
        presets,
    })
}

fn fetch_sponsored_presets_inner() -> Result<RemoteSponsoredPresetsCatalog> {
    fetch_first_valid(&PRESET_SOURCES, |_, body| {
        parse_catalog_with_icon_fetcher(body, fetch_icon_bytes)
    })
}

#[tauri::command]
pub(crate) async fn fetch_sponsored_presets() -> Result<RemoteSponsoredPresetsCatalog> {
    tauri::async_runtime::spawn_blocking(fetch_sponsored_presets_inner)
        .await
        .map_err(|error| CodexxError::Config(format!("拉取推荐供应商清单失败: {error}")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG_HEADER: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01];

    #[test]
    fn parses_bundled_and_remote_icon_presets_safely() {
        let json = r#"{
            "schemaVersion": 1,
            "updatedAt": "2026-12-29T09:30:00Z",
            "presets": [
                {
                    "id": "codecat",
                    "name": "Codecat AI",
                    "brand": "codecat",
                    "iconPath": "/provider-logos/codecat.png",
                    "iconUrl": "https://codex-x.site/assets/provider-logos/codecat.png",
                    "variants": [{
                        "id": "default",
                        "label": "OpenAI / Codex (Responses)",
                        "providerName": "Codecat AI",
                        "baseUrl": "https://api.codecat.fun/v1",
                        "upstreamApi": "responses",
                        "models": [{"model": "gpt-6.3-astra", "displayName": "GPT-6.3 Astra"}],
                        "note": "测试简介",
                        "actionLabel": "获取 API Key",
                        "actionUrl": "https://codecat.fun/register?aff=CODEXXAPP"
                    }]
                },
                {
                    "id": "new-partner",
                    "name": "New Partner",
                    "brand": "new-partner",
                    "iconUrl": "https://codex-x.site/assets/provider-logos/new-partner.png",
                    "variants": [{
                        "id": "default",
                        "label": "OpenAI Responses",
                        "providerName": "New Partner",
                        "baseUrl": "https://api.partner.example/v1",
                        "upstreamApi": "responses",
                        "models": [{"model": "gpt-6.3-astra"}],
                        "note": "新合作方",
                        "actionLabel": "获取 API Key",
                        "actionUrl": "https://partner.example/signup"
                    }]
                }
            ]
        }"#;

        let mut icon_calls = Vec::new();
        let catalog = parse_catalog_with_icon_fetcher(json, |url| {
            icon_calls.push(url.to_string());
            Some(PNG_HEADER.to_vec())
        })
        .expect("parse valid catalog");

        assert_eq!(catalog.presets.len(), 2);
        assert_eq!(
            catalog.presets[0].icon_src.as_deref(),
            Some("/provider-logos/codecat.png")
        );
        assert_eq!(
            icon_calls,
            vec!["https://codex-x.site/assets/provider-logos/new-partner.png"]
        );
        assert!(catalog.presets[1]
            .icon_src
            .as_deref()
            .unwrap()
            .starts_with("data:image/png;base64,"));
    }

    #[test]
    fn allows_empty_remote_preset_list_to_clear_expired_sponsors() {
        let json = r#"{"schemaVersion": 1, "presets": []}"#;
        let catalog = parse_catalog_with_icon_fetcher(json, |_| None).expect("parse empty catalog");
        assert!(catalog.presets.is_empty());
    }

    #[test]
    fn rejects_unsafe_urls_protocols_and_non_site_icons() {
        let json = r#"{
            "schemaVersion": 1,
            "presets": [
                {
                    "id": "bad-scheme",
                    "name": "Bad Scheme",
                    "brand": "bad",
                    "variants": [{
                        "id": "default",
                        "label": "HTTP",
                        "providerName": "Bad",
                        "baseUrl": "http://insecure.example/v1",
                        "upstreamApi": "responses",
                        "models": [{"model": "m"}],
                        "note": "bad"
                    }]
                },
                {
                    "id": "good-with-untrusted-icon",
                    "name": "Good",
                    "brand": "good",
                    "iconUrl": "https://evil.example/logo.png",
                    "variants": [{
                        "id": "default",
                        "label": "OK",
                        "providerName": "Good",
                        "baseUrl": "https://api.good.example/v1",
                        "upstreamApi": "chat_completions",
                        "models": [{"model": "gpt-6-sol"}],
                        "note": "ok",
                        "actionLabel": "Click",
                        "actionUrl": "javascript:alert(1)"
                    }]
                }
            ]
        }"#;

        let mut icon_fetched = false;
        let catalog = parse_catalog_with_icon_fetcher(json, |_| {
            icon_fetched = true;
            Some(PNG_HEADER.to_vec())
        })
        .expect("parse filtered catalog");

        assert!(!icon_fetched);
        assert_eq!(catalog.presets.len(), 1);
        assert_eq!(catalog.presets[0].id, "good-with-untrusted-icon");
        assert_eq!(catalog.presets[0].icon_src, None);
        assert_eq!(catalog.presets[0].variants[0].action_url, None);
        assert_eq!(catalog.presets[0].variants[0].action_label, None);
    }

    #[test]
    fn falls_back_from_api_to_static_source() {
        let mut calls = Vec::new();
        let catalog = fetch_first_valid_with(
            &PRESET_SOURCES,
            |source| {
                calls.push(source.key);
                if source.key == PRESETS_API_KEY {
                    Err(CodexxError::Config("unavailable".to_string()))
                } else {
                    Ok(r#"{"schemaVersion":1,"presets":[]}"#.to_string())
                }
            },
            |_, body| parse_catalog_with_icon_fetcher(body, |_| None),
        )
        .expect("static source succeeds");

        assert_eq!(calls, [PRESETS_API_KEY, PRESETS_STATIC_KEY]);
        assert!(catalog.presets.is_empty());
    }
}
