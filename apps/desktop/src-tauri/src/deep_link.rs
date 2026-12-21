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

    let upstream_api = pick(&["upstreamApi", "upstream_api", "protocol"]);
    if let Some(ref api) = upstream_api {
        if !matches!(
            api.as_str(),
            "responses" | "chat_completions" | "anthropic_messages" | "gemini"
        ) {
            return Err(CodexxError::Config(format!("不支持的上游协议类型：{api}")));
        }
    }

    let wire_api = pick(&["wireApi", "wire_api"]).unwrap_or_else(|| "responses".into());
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
}
