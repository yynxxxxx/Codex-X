use crate::error::{CodexxError, Result};
use crate::network_proxy::{validate_proxy_url, ProviderProxyMode};
use crate::providers::open_store;
use crate::providers::provider_by_id_on_connection;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::Emitter;

const MAX_DEEP_LINK_LEN: usize = 4096;
const MAX_PENDING_LINKS: usize = 8;

static PENDING_DEEP_LINKS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

fn pending_queue() -> &'static Mutex<Vec<String>> {
    PENDING_DEEP_LINKS.get_or_init(|| Mutex::new(Vec::new()))
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeepLinkProviderPayload {
    pub(crate) raw_url: String,
    pub(crate) provider_name: String,
    pub(crate) base_url: String,
    pub(crate) model: String,
    pub(crate) api_key: Option<String>,
    pub(crate) upstream_api: Option<String>,
    pub(crate) wire_api: String,
    pub(crate) proxy_mode: Option<ProviderProxyMode>,
    pub(crate) proxy_url: Option<String>,
}

pub(crate) fn is_codexx_deep_link(raw: &str) -> bool {
    let trimmed = raw.trim();
    trimmed.len() <= MAX_DEEP_LINK_LEN
        && trimmed
            .get(..9)
            .is_some_and(|prefix| prefix.eq_ignore_ascii_case("codexx://"))
}

pub(crate) fn enqueue_deep_links(app: Option<&tauri::AppHandle>, raw_urls: Vec<String>) {
    let valid: Vec<String> = raw_urls
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| is_codexx_deep_link(s))
        .collect();
    if valid.is_empty() {
        return;
    }
    if let Ok(mut queue) = pending_queue().lock() {
        for url in &valid {
            if queue.len() >= MAX_PENDING_LINKS {
                queue.remove(0);
            }
            if !queue.contains(url) {
                queue.push(url.clone());
            }
        }
    }
    if let Some(app) = app {
        crate::desktop_lifecycle::restore_main_window(app);
        for url in valid {
            let _ = app.emit("codexx-deep-link", url);
        }
    }
}

pub(crate) fn take_pending_deep_links_inner() -> Vec<String> {
    let Ok(mut queue) = pending_queue().lock() else {
        return Vec::new();
    };
    std::mem::take(&mut *queue)
}

pub(crate) fn parse_deep_link_inner(raw: String) -> Result<DeepLinkProviderPayload> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_DEEP_LINK_LEN {
        return Err(CodexxError::Config("深链为空或超过长度上限".into()));
    }
    if trimmed.bytes().any(|b| b.is_ascii_control()) {
        return Err(CodexxError::Config("深链包含非法控制字符".into()));
    }
    let parsed =
        reqwest::Url::parse(trimmed).map_err(|_| CodexxError::Config("深链 URL 格式无效".into()))?;
    if !parsed.scheme().eq_ignore_ascii_case("codexx") {
        return Err(CodexxError::Config("仅支持 codexx:// 协议链接".into()));
    }
    let action = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    if !matches!(action.as_str(), "provider" | "import-provider" | "add-provider") {
        return Err(CodexxError::Config(format!(
            "不支持的 codexx:// 操作类型：{action}"
        )));
    }
    let params: HashMap<String, String> = parsed
        .query_pairs()
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();

    let pick = |keys: &[&str]| -> Option<String> {
        keys.iter().find_map(|k| {
            params
                .get(*k)
                .map(|v| v.trim().to_owned())
                .filter(|v| !v.is_empty())
        })
    };

    let base_url = pick(&["baseUrl", "base_url", "endpoint", "url"])
        .ok_or_else(|| CodexxError::Config("深链缺少供应商地址 (baseUrl)".into()))?;
    let parsed_base = reqwest::Url::parse(&base_url)
        .map_err(|_| CodexxError::Config("深链中的 baseUrl 不是有效的 HTTP/HTTPS 地址".into()))?;
    if !matches!(parsed_base.scheme(), "http" | "https")
        || parsed_base.host_str().is_none()
        || !parsed_base.username().is_empty()
        || parsed_base.password().is_some()
        || parsed_base.fragment().is_some()
    {
        return Err(CodexxError::Config(
            "深链中的 baseUrl 必须是干净的 http:// 或 https:// 地址".into(),
        ));
    }

    let provider_name = pick(&["name", "providerName", "provider_name"])
        .unwrap_or_else(|| parsed_base.host_str().unwrap_or("Imported Provider").to_owned());
    if provider_name.chars().count() > 80 {
        return Err(CodexxError::Config("供应商名称不能超过 80 个字符".into()));
    }

    let model = pick(&["model"]).unwrap_or_else(|| "gpt-5.4".into());
    if model.len() > 160 || model.bytes().any(|b| b.is_ascii_control()) {
        return Err(CodexxError::Config("模型名称格式无效".into()));
    }

    let api_key = pick(&["apiKey", "api_key", "key"]);
    if let Some(ref k) = api_key {
        if k.len() > 512 || k.bytes().any(|b| b.is_ascii_control()) {
            return Err(CodexxError::Config("深链中的 API Key 格式无效".into()));
        }
    }

    // The import preview shows the upstream protocol but not wireApi, and
    // the saved wire_api is later written into config.toml. Accept only
    // known protocol names (the aliases the backend itself accepts),
    // canonicalize them into upstream_api, and always store the native
    // wire_api, so a shared link cannot smuggle an unreviewed protocol
    // value past the preview.
    fn canonical_protocol(value: &str) -> Option<&'static str> {
        match value.trim().to_ascii_lowercase().as_str() {
            "responses" | "openai_responses" => Some("responses"),
            "chat" | "chat_completions" | "openai_chat" | "chat-completions" => {
                Some("chat_completions")
            }
            "anthropic" | "anthropic_messages" | "anthropic-messages" | "messages"
            | "claude" => Some("anthropic_messages"),
            "gemini" | "gemini_native" | "generate_content" => Some("gemini"),
            _ => None,
        }
    }
    let upstream_api = match pick(&["upstreamApi", "upstream_api", "protocol"]) {
        Some(api) => Some(
            canonical_protocol(&api)
                .ok_or_else(|| {
                    CodexxError::Config(format!("不支持的上游协议类型：{api}"))
                })?
                .to_owned(),
        ),
        None => None,
    };
    let wire_api = "responses".to_owned();
    let upstream_api = match pick(&["wireApi", "wire_api"]) {
        Some(legacy) => {
            let canonical = canonical_protocol(&legacy).ok_or_else(|| {
                CodexxError::Config(format!("不支持的 wireApi 类型：{legacy}"))
            })?;
            match upstream_api {
                Some(existing) if existing != canonical => {
                    return Err(CodexxError::Config(
                        "深链中的 wireApi 与 upstreamApi 协议不一致".into(),
                    ));
                }
                Some(existing) => Some(existing),
                None if canonical == "responses" => None,
                None => Some(canonical.to_owned()),
            }
        }
        None => upstream_api,
    };
    let proxy_mode = match pick(&["proxyMode", "proxy_mode"]).as_deref() {
        None => None,
        Some("inherit") => Some(ProviderProxyMode::Inherit),
        Some("direct") => Some(ProviderProxyMode::Direct),
        Some("custom") => Some(ProviderProxyMode::Custom),
        Some(other) => {
            return Err(CodexxError::Config(format!("不支持的代理模式：{other}")));
        }
    };
    let proxy_url = match pick(&["proxyUrl", "proxy_url"]) {
        Some(raw_proxy) => Some(validate_proxy_url(&raw_proxy)?),
        None => None,
    };
    // Mode and URL must agree. "custom" without a URL used to parse, save
    // the provider, and only then fail applying the proxy override (a
    // retry then created a duplicate); a URL without "custom" was
    // silently dropped, so the preview never showed the real route.
    match (proxy_mode, &proxy_url) {
        (Some(ProviderProxyMode::Custom), None) => {
            return Err(CodexxError::Config(
                "深链 proxyMode=custom 时必须同时提供 proxyUrl".into(),
            ));
        }
        (Some(ProviderProxyMode::Custom), Some(_)) | (None, None) => {}
        (_, Some(_)) => {
            return Err(CodexxError::Config(
                "深链提供 proxyUrl 时必须同时设置 proxyMode=custom".into(),
            ));
        }
        (Some(_), None) => {}
    }

    Ok(DeepLinkProviderPayload {
        raw_url: trimmed.to_owned(),
        provider_name,
        base_url: parsed_base.into(),
        model,
        api_key,
        upstream_api,
        wire_api,
        proxy_mode,
        proxy_url,
    })
}

pub(crate) fn build_provider_deep_link_inner(
    provider_id: String,
    include_api_key: bool,
) -> Result<String> {
    let conn = open_store()?;
    let provider = provider_by_id_on_connection(&conn, &provider_id)?
        .ok_or_else(|| CodexxError::Config("未找到指定的供应商".into()))?;
    let mut url = reqwest::Url::parse("codexx://provider")
        .map_err(|e| CodexxError::Config(format!("生成深链失败: {e}")))?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("name", provider.provider_name.trim());
        pairs.append_pair("baseUrl", provider.base_url.trim());
        pairs.append_pair("model", provider.model.trim());
        if let Some(upstream) = provider.upstream_api.as_deref().filter(|s| !s.is_empty()) {
            pairs.append_pair("upstreamApi", upstream);
        }
        if include_api_key {
            if let Some(key) = provider.api_key.as_deref().filter(|s| !s.trim().is_empty()) {
                pairs.append_pair("apiKey", key.trim());
            }
        }
    }
    Ok(url.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deep_link_parses_valid_provider_and_rejects_bad_inputs() {
        let parsed = parse_deep_link_inner(
            "codexx://provider?name=MyRelay&baseUrl=https%3A%2F%2Fapi.example.com%2Fv1&model=gpt-5.4&upstreamApi=anthropic_messages&proxyMode=custom&proxyUrl=http%3A%2F%2F127.0.0.1%3A7890"
                .into(),
        )
        .expect("parse valid deep link");
        assert_eq!(parsed.provider_name, "MyRelay");
        assert_eq!(parsed.base_url, "https://api.example.com/v1");
        assert_eq!(parsed.model, "gpt-5.4");
        assert_eq!(parsed.upstream_api.as_deref(), Some("anthropic_messages"));
        assert_eq!(parsed.proxy_mode, Some(ProviderProxyMode::Custom));
        assert_eq!(parsed.proxy_url.as_deref(), Some("http://127.0.0.1:7890"));
        assert!(parsed.api_key.is_none());

        assert!(parse_deep_link_inner("https://example.com".into()).is_err());
        assert!(parse_deep_link_inner("codexx://provider?baseUrl=file:///etc/passwd".into()).is_err());
        assert!(parse_deep_link_inner("codexx://provider?baseUrl=https://user:pass@example.com/v1".into()).is_err());
        assert!(parse_deep_link_inner("codexx://unknown?baseUrl=https://api.example.com".into()).is_err());
    }

    #[test]
    fn deep_link_rejects_hidden_or_inconsistent_proxy_and_wire_api() {
        let base = "codexx://provider?baseUrl=https%3A%2F%2Fapi.example.com%2Fv1";
        // A custom proxy without a URL used to parse fine, save the
        // provider, and only then fail applying the proxy override.
        assert!(parse_deep_link_inner(format!("{base}&proxyMode=custom")).is_err());
        // A proxy URL without custom mode was silently dropped on save,
        // so the preview could not show where traffic would really go.
        assert!(parse_deep_link_inner(
            format!("{base}&proxyUrl=http%3A%2F%2Fproxy.example.com%3A8080")
        )
        .is_err());
        assert!(parse_deep_link_inner(format!(
            "{base}&proxyMode=direct&proxyUrl=http%3A%2F%2Fproxy.example.com%3A8080"
        ))
        .is_err());
        // wireApi was accepted verbatim (any length/content) and later
        // written into config.toml, although the preview never shows it.
        assert!(parse_deep_link_inner(format!("{base}&wireApi=not-a-protocol")).is_err());
        assert!(parse_deep_link_inner(format!("{base}&wireApi=chat%0Aevil")).is_err());
        // Conflicting protocol declarations must not pick one silently.
        assert!(parse_deep_link_inner(
            format!("{base}&wireApi=chat&upstreamApi=gemini")
        )
        .is_err());
    }

    #[test]
    fn deep_link_canonicalizes_legacy_wire_api_alias() {
        let parsed = parse_deep_link_inner(
            "codexx://provider?baseUrl=https%3A%2F%2Fapi.example.com%2Fv1&wireApi=chat"
                .into(),
        )
        .expect("legacy wireApi alias");
        assert_eq!(parsed.wire_api, "responses");
        assert_eq!(parsed.upstream_api.as_deref(), Some("chat_completions"));
    }
}
