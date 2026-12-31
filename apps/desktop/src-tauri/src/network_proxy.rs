use crate::error::{CodexxError, Result};
use crate::{now_rfc3339, open_db};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::IpAddr;
use std::time::{Duration, Instant};

const GLOBAL_PROXY_KEY: &str = "network_proxy";
const PROXY_TEST_TIMEOUT: Duration = Duration::from_secs(8);
const DEFAULT_PROXY_TEST_URL: &str = "https://api.openai.com/v1/models";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum GlobalProxyMode {
    #[default]
    System,
    Direct,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GlobalProxyConfig {
    #[serde(default)]
    pub(crate) mode: GlobalProxyMode,
    #[serde(default)]
    pub(crate) url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ProviderProxyMode {
    #[default]
    Inherit,
    Direct,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderProxyOverride {
    pub(crate) provider_id: String,
    #[serde(default)]
    pub(crate) mode: ProviderProxyMode,
    #[serde(default)]
    pub(crate) url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NetworkProxySettings {
    pub(crate) global: GlobalProxyConfig,
    pub(crate) overrides: HashMap<String, ProviderProxyOverride>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) enum EffectiveProxy {
    System,
    Direct,
    Custom(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProxyTestResult {
    pub(crate) ok: bool,
    pub(crate) status: Option<u16>,
    pub(crate) duration_ms: u128,
    pub(crate) message: String,
    pub(crate) effective_mode: String,
}

pub(crate) fn validate_proxy_url(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CodexxError::Config("代理地址不能为空".to_string()));
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(CodexxError::Config(
            "代理地址不能包含空格或控制字符".to_string(),
        ));
    }
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| {
        CodexxError::Config(
            "代理地址格式无效，请使用 http://、https://、socks5:// 或 socks5h://".to_string(),
        )
    })?;
    if !matches!(parsed.scheme(), "http" | "https" | "socks5" | "socks5h") {
        return Err(CodexxError::Config(
            "仅支持 http://、https://、socks5:// 或 socks5h:// 代理协议".to_string(),
        ));
    }
    if parsed.host_str().is_none() {
        return Err(CodexxError::Config("代理地址缺少主机名".to_string()));
    }
    if parsed.port() == Some(0) {
        return Err(CodexxError::Config(
            "代理端口不能为 0，请填写代理服务实际监听的端口".to_string(),
        ));
    }
    // A proxy endpoint is an authority only. A non-root path, query or
    // fragment would be silently ignored by the proxy client, so reject it
    // here instead of letting every request fail later. The bare root path
    // stays valid so previously saved configs with a trailing slash load.
    if !matches!(parsed.path(), "" | "/") || parsed.query().is_some() || parsed.fragment().is_some()
    {
        return Err(CodexxError::Config(
            "代理地址只能包含协议、主机和端口，不能包含路径、查询或片段".to_string(),
        ));
    }
    // Verify reqwest accepts the proxy URI as well.
    reqwest::Proxy::all(trimmed).map_err(|_| {
        CodexxError::Config("代理地址无法解析，请检查协议、主机和端口".to_string())
    })?;
    Ok(trimmed.to_string())
}

/// Migrate a previously saved proxy URL to what the proxy client actually
/// used. Older validation accepted a path/query/fragment and the client
/// ignored it, so such a saved URL can be a working configuration;
/// rejecting it on load would silently switch the selected Custom routing
/// to System (global) or inherited (provider override). Strip the ignored
/// suffix, keep the authority (including userinfo) unchanged, and let the
/// strict validator judge the result. New input still goes through
/// `validate_proxy_url` and is rejected with an explanation. A saved URL
/// with no usable authority (e.g. port 0, which was never dialable)
/// returns None and keeps the existing fallback.
pub(crate) fn normalize_saved_proxy_url(raw: &str) -> Option<String> {
    if let Ok(valid) = validate_proxy_url(raw) {
        return Some(valid);
    }
    let mut parsed = reqwest::Url::parse(raw.trim()).ok()?;
    parsed.set_path("");
    parsed.set_query(None);
    parsed.set_fragment(None);
    validate_proxy_url(parsed.as_str().trim_end_matches('/')).ok()
}

/// Whether a URL host denotes this machine. Covers the `localhost` name
/// (including a trailing root dot and `*.localhost`, which resolvers treat
/// as loopback) plus loopback and unspecified IP literals: connecting to
/// `0.0.0.0`/`::` reaches the local host, so those must count as local for
/// both proxy bypass and self-route rejection.
pub(crate) fn is_loopback_host(host: &str) -> bool {
    let host = host.trim_matches(['[', ']']);
    let name = host.strip_suffix('.').unwrap_or(host);
    if name.eq_ignore_ascii_case("localhost")
        || name
            .len()
            .checked_sub(".localhost".len())
            .and_then(|at| name.get(at..))
            .is_some_and(|suffix| suffix.eq_ignore_ascii_case(".localhost"))
    {
        return true;
    }
    host.parse::<IpAddr>()
        .is_ok_and(|ip| ip.is_loopback() || ip.is_unspecified())
}

pub(crate) fn is_loopback_target(url: &str) -> bool {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_owned))
        .is_some_and(|host| is_loopback_host(&host))
}

pub(crate) fn load_app_setting_json(conn: &Connection, key: &str) -> Result<Option<String>> {
    conn.query_row(
        "SELECT value_json FROM app_settings WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| CodexxError::Database(e.to_string()))
}

pub(crate) fn save_app_setting_json(conn: &Connection, key: &str, value_json: &str) -> Result<()> {
    conn.execute(
        "INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at",
        params![key, value_json, now_rfc3339()],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    Ok(())
}

pub(crate) fn load_global_proxy_on_connection(conn: &Connection) -> Result<GlobalProxyConfig> {
    let Some(raw) = load_app_setting_json(conn, GLOBAL_PROXY_KEY)? else {
        return Ok(GlobalProxyConfig::default());
    };
    let parsed: GlobalProxyConfig = serde_json::from_str(&raw).unwrap_or_default();
    if parsed.mode == GlobalProxyMode::Custom {
        let valid = parsed
            .url
            .as_deref()
            .and_then(normalize_saved_proxy_url);
        if let Some(url) = valid {
            return Ok(GlobalProxyConfig {
                mode: GlobalProxyMode::Custom,
                url: Some(url),
            });
        }
        return Ok(GlobalProxyConfig::default());
    }
    Ok(GlobalProxyConfig {
        mode: parsed.mode,
        // Keep a preserved URL loadable after the stricter validation too,
        // so toggling back to Custom does not fail on the ignored suffix.
        url: parsed
            .url
            .filter(|u| !u.trim().is_empty())
            .map(|u| normalize_saved_proxy_url(&u).unwrap_or(u)),
    })
}

pub(crate) fn load_global_proxy() -> GlobalProxyConfig {
    open_db()
        .ok()
        .and_then(|conn| load_global_proxy_on_connection(&conn).ok())
        .unwrap_or_default()
}

pub(crate) fn load_provider_proxy_override_on_connection(
    conn: &Connection,
    provider_id: &str,
) -> Result<Option<ProviderProxyOverride>> {
    let row = conn
        .query_row(
            "SELECT provider_id, mode, proxy_url FROM provider_proxy_overrides WHERE provider_id = ?1",
            params![provider_id],
            |row| {
                let id: String = row.get(0)?;
                let mode_str: String = row.get(1)?;
                let url: Option<String> = row.get(2)?;
                Ok((id, mode_str, url))
            },
        )
        .optional()
        .map_err(|e| CodexxError::Database(e.to_string()))?;

    let Some((id, mode_str, url)) = row else {
        return Ok(None);
    };
    let mode = match mode_str.as_str() {
        "direct" => ProviderProxyMode::Direct,
        "custom" => ProviderProxyMode::Custom,
        _ => ProviderProxyMode::Inherit,
    };
    let url = match mode {
        ProviderProxyMode::Custom => url.and_then(|u| normalize_saved_proxy_url(&u)),
        _ => url,
    };
    Ok(Some(ProviderProxyOverride {
        provider_id: id,
        mode,
        url,
    }))
}

pub(crate) fn list_provider_proxy_overrides_on_connection(
    conn: &Connection,
) -> Result<HashMap<String, ProviderProxyOverride>> {
    let mut stmt = conn
        .prepare("SELECT provider_id, mode, proxy_url FROM provider_proxy_overrides")
        .map_err(|e| CodexxError::Database(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let mode_str: String = row.get(1)?;
            let url: Option<String> = row.get(2)?;
            Ok((id, mode_str, url))
        })
        .map_err(|e| CodexxError::Database(e.to_string()))?;

    let mut out = HashMap::new();
    for item in rows {
        let (id, mode_str, url) = item.map_err(|e| CodexxError::Database(e.to_string()))?;
        let mode = match mode_str.as_str() {
            "direct" => ProviderProxyMode::Direct,
            "custom" => ProviderProxyMode::Custom,
            _ => ProviderProxyMode::Inherit,
        };
        let url = match mode {
            ProviderProxyMode::Custom => url.and_then(|u| normalize_saved_proxy_url(&u)),
            _ => url,
        };
        if mode != ProviderProxyMode::Inherit {
            out.insert(
                id.clone(),
                ProviderProxyOverride {
                    provider_id: id,
                    mode,
                    url,
                },
            );
        }
    }
    Ok(out)
}

pub(crate) fn get_network_proxy_settings_inner() -> Result<NetworkProxySettings> {
    let conn = open_db()?;
    let global = load_global_proxy_on_connection(&conn)?;
    let overrides = list_provider_proxy_overrides_on_connection(&conn)?;
    Ok(NetworkProxySettings { global, overrides })
}

pub(crate) fn save_global_proxy_settings_inner(
    mode: GlobalProxyMode,
    url: Option<String>,
) -> Result<NetworkProxySettings> {
    let normalized_url = match mode {
        GlobalProxyMode::Custom => {
            let raw = url.as_deref().unwrap_or("");
            Some(validate_proxy_url(raw)?)
        }
        GlobalProxyMode::System | GlobalProxyMode::Direct => {
            // Preserve previously typed URL if valid so toggling back is effortless.
            url.as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(validate_proxy_url)
                .transpose()?
        }
    };
    let config = GlobalProxyConfig {
        mode,
        url: normalized_url,
    };
    let conn = open_db()?;
    let encoded =
        serde_json::to_string(&config).map_err(|e| CodexxError::Database(e.to_string()))?;
    save_app_setting_json(&conn, GLOBAL_PROXY_KEY, &encoded)?;
    drop(conn);
    let _ = crate::failover::refresh_saved_routes();
    get_network_proxy_settings_inner()
}

pub(crate) fn save_provider_proxy_override_inner(
    provider_id: String,
    mode: ProviderProxyMode,
    url: Option<String>,
) -> Result<NetworkProxySettings> {
    let id = provider_id.trim().to_string();
    if id.is_empty() {
        return Err(CodexxError::Config("供应商 ID 不能为空".to_string()));
    }
    let conn = open_db()?;
    match mode {
        ProviderProxyMode::Inherit => {
            conn.execute(
                "DELETE FROM provider_proxy_overrides WHERE provider_id = ?1",
                params![id],
            )
            .map_err(|e| CodexxError::Database(e.to_string()))?;
        }
        ProviderProxyMode::Direct => {
            conn.execute(
                "INSERT INTO provider_proxy_overrides (provider_id, mode, proxy_url, updated_at)
                 VALUES (?1, 'direct', NULL, ?2)
                 ON CONFLICT(provider_id) DO UPDATE SET
                   mode = 'direct',
                   proxy_url = NULL,
                   updated_at = excluded.updated_at",
                params![id, now_rfc3339()],
            )
            .map_err(|e| CodexxError::Database(e.to_string()))?;
        }
        ProviderProxyMode::Custom => {
            let validated = validate_proxy_url(url.as_deref().unwrap_or(""))?;
            conn.execute(
                "INSERT INTO provider_proxy_overrides (provider_id, mode, proxy_url, updated_at)
                 VALUES (?1, 'custom', ?2, ?3)
                 ON CONFLICT(provider_id) DO UPDATE SET
                   mode = 'custom',
                   proxy_url = excluded.proxy_url,
                   updated_at = excluded.updated_at",
                params![id, validated, now_rfc3339()],
            )
            .map_err(|e| CodexxError::Database(e.to_string()))?;
        }
    }
    drop(conn);
    let _ = crate::failover::refresh_saved_routes();
    get_network_proxy_settings_inner()
}

pub(crate) fn delete_provider_proxy_override_on_connection(
    conn: &Connection,
    provider_id: &str,
) -> Result<()> {
    conn.execute(
        "DELETE FROM provider_proxy_overrides WHERE provider_id = ?1",
        params![provider_id],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    Ok(())
}

pub(crate) fn effective_proxy_from_global(global: &GlobalProxyConfig) -> EffectiveProxy {
    match global.mode {
        GlobalProxyMode::System => EffectiveProxy::System,
        GlobalProxyMode::Direct => EffectiveProxy::Direct,
        GlobalProxyMode::Custom => match global.url.as_deref() {
            Some(url) if !url.trim().is_empty() => EffectiveProxy::Custom(url.trim().to_string()),
            _ => EffectiveProxy::System,
        },
    }
}

pub(crate) fn effective_global_proxy() -> EffectiveProxy {
    effective_proxy_from_global(&load_global_proxy())
}

pub(crate) fn effective_proxy_for_provider(provider_id: Option<&str>) -> EffectiveProxy {
    let Ok(conn) = open_db() else {
        return EffectiveProxy::System;
    };
    if let Some(id) = provider_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(Some(ov)) = load_provider_proxy_override_on_connection(&conn, id) {
            match ov.mode {
                ProviderProxyMode::Direct => return EffectiveProxy::Direct,
                ProviderProxyMode::Custom => {
                    if let Some(url) = ov.url.as_deref().and_then(normalize_saved_proxy_url) {
                        return EffectiveProxy::Custom(url);
                    }
                }
                ProviderProxyMode::Inherit => {}
            }
        }
    }
    let global = load_global_proxy_on_connection(&conn).unwrap_or_default();
    effective_proxy_from_global(&global)
}

pub(crate) fn resolve_probe_proxy(
    proxy_mode: Option<&str>,
    proxy_url: Option<&str>,
    provider_id: Option<&str>,
) -> Result<EffectiveProxy> {
    match proxy_mode.map(str::trim) {
        Some("direct") => Ok(EffectiveProxy::Direct),
        Some("custom") => Ok(EffectiveProxy::Custom(validate_proxy_url(
            proxy_url.unwrap_or(""),
        )?)),
        Some("system") => Ok(EffectiveProxy::System),
        Some("inherit") | Some("") | None => Ok(effective_proxy_for_provider(provider_id)),
        Some(_) => Err(CodexxError::Config("不支持的代理模式".to_string())),
    }
}

pub(crate) fn apply_blocking_proxy(
    builder: reqwest::blocking::ClientBuilder,
    policy: &EffectiveProxy,
    target_url: Option<&str>,
) -> Result<reqwest::blocking::ClientBuilder> {
    if target_url.is_some_and(is_loopback_target) {
        return Ok(builder.no_proxy());
    }
    match policy {
        EffectiveProxy::System => Ok(builder),
        EffectiveProxy::Direct => Ok(builder.no_proxy()),
        EffectiveProxy::Custom(url) => {
            let proxy = reqwest::Proxy::all(url)
                .map_err(|_| CodexxError::Config("代理地址无效，无法初始化网络客户端".to_string()))?;
            Ok(builder.no_proxy().proxy(proxy))
        }
    }
}

pub(crate) fn apply_async_proxy(
    builder: reqwest::ClientBuilder,
    policy: &EffectiveProxy,
) -> Result<reqwest::ClientBuilder> {
    match policy {
        EffectiveProxy::System => Ok(builder),
        EffectiveProxy::Direct => Ok(builder.no_proxy()),
        EffectiveProxy::Custom(url) => {
            let proxy = reqwest::Proxy::all(url)
                .map_err(|_| CodexxError::Config("代理地址无效，无法初始化网络客户端".to_string()))?;
            Ok(builder.no_proxy().proxy(proxy))
        }
    }
}

pub(crate) fn test_outbound_proxy_inner(
    mode: GlobalProxyMode,
    url: Option<String>,
    target_url: Option<String>,
) -> Result<ProxyTestResult> {
    let policy = match mode {
        GlobalProxyMode::System => EffectiveProxy::System,
        GlobalProxyMode::Direct => EffectiveProxy::Direct,
        GlobalProxyMode::Custom => EffectiveProxy::Custom(validate_proxy_url(url.as_deref().unwrap_or(""))?),
    };
    let effective_mode = match &policy {
        EffectiveProxy::System => "system",
        EffectiveProxy::Direct => "direct",
        EffectiveProxy::Custom(_) => "custom",
    }
    .to_string();

    let target = target_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_PROXY_TEST_URL);
    let parsed_target = reqwest::Url::parse(target)
        .map_err(|_| CodexxError::Config("测试目标 URL 无效".to_string()))?;
    if !matches!(parsed_target.scheme(), "http" | "https") || parsed_target.host_str().is_none() {
        return Err(CodexxError::Config(
            "测试目标仅支持 http:// 或 https:// 地址".to_string(),
        ));
    }

    crate::remote::ensure_crypto_provider();
    let builder = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(PROXY_TEST_TIMEOUT)
        .user_agent("Codex-X-Proxy-Test");
    let client = apply_blocking_proxy(builder, &policy, Some(target))?
        .build()
        .map_err(|_| CodexxError::Config("网络客户端初始化失败".to_string()))?;

    let started = Instant::now();
    match client.head(target).send() {
        Ok(response) => {
            let duration_ms = started.elapsed().as_millis();
            let status = response.status().as_u16();
            // Any 2xx-4xx status (including 401/403/405 from OpenAI /v1/models without a key) proves the proxy path reached the upstream server.
            let message = if status < 500 {
                format!("出口网络连通正常（延迟 {duration_ms} ms）")
            } else {
                format!("已连通目标主机，但远端返回 HTTP {status}（延迟 {duration_ms} ms）")
            };
            Ok(ProxyTestResult {
                ok: status < 500,
                status: Some(status),
                duration_ms,
                message,
                effective_mode,
            })
        }
        Err(error) => {
            let duration_ms = started.elapsed().as_millis();
            let reason = if error.is_timeout() {
                "连接超时，请检查代理服务是否运行及端口是否正确"
            } else if error.is_connect() {
                "无法连接到代理或目标主机，请检查地址与协议"
            } else {
                "网络请求失败，请检查代理配置"
            };
            Ok(ProxyTestResult {
                ok: false,
                status: None,
                duration_ms,
                message: format!("{reason}（{duration_ms} ms）"),
                effective_mode,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_proxy_url_accepts_http_https_socks5_and_rejects_bad_inputs() {
        assert_eq!(
            validate_proxy_url("http://127.0.0.1:7890").unwrap(),
            "http://127.0.0.1:7890"
        );
        assert_eq!(
            validate_proxy_url("socks5h://127.0.0.1:1080").unwrap(),
            "socks5h://127.0.0.1:1080"
        );
        assert_eq!(
            validate_proxy_url("https://proxy.example.com:8443").unwrap(),
            "https://proxy.example.com:8443"
        );
        assert!(validate_proxy_url("").is_err());
        assert!(validate_proxy_url("ftp://127.0.0.1:21").is_err());
        assert!(validate_proxy_url("http://127.0.0.1:7890\nX-Inject: 1").is_err());
        assert!(validate_proxy_url("http://127.0.0.1:7890 extra").is_err());
    }

    #[test]
    fn validate_proxy_url_rejects_unusable_port_path_query_and_fragment() {
        // A proxy endpoint is an authority only: port 0 can never be dialed,
        // and a path/query/fragment is silently ignored by the proxy client,
        // so accepting them only defers the failure to every request.
        assert!(validate_proxy_url("http://127.0.0.1:0").is_err());
        assert!(validate_proxy_url("socks5://127.0.0.1:0").is_err());
        assert!(validate_proxy_url("http://127.0.0.1:7890/proxy").is_err());
        assert!(validate_proxy_url("http://127.0.0.1:7890/?token=1").is_err());
        assert!(validate_proxy_url("http://127.0.0.1:7890/#frag").is_err());
        // The bare root path stays valid so previously saved configs that
        // carry a trailing slash keep loading.
        assert_eq!(
            validate_proxy_url("http://127.0.0.1:7890/").unwrap(),
            "http://127.0.0.1:7890/"
        );
    }

    #[test]
    fn loopback_target_recognizes_localhost_forms_and_unspecified_addresses() {
        for url in [
            "http://localhost:15721/v1",
            "http://localhost.:15721/v1",
            "http://api.localhost:15721/v1",
            "http://127.0.0.1:15721/v1",
            "http://[::1]:15721/v1",
            // Connecting to the unspecified address reaches the local host,
            // so it must bypass the proxy and count as a self-route too.
            "http://0.0.0.0:15721/v1",
            "http://[::]:15721/v1",
        ] {
            assert!(is_loopback_target(url), "{url}");
        }
        for url in [
            "https://api.openai.com/v1",
            "http://localhost.example.com:15721/v1",
            "http://notlocalhost:15721/v1",
            "http://192.168.1.10:15721/v1",
        ] {
            assert!(!is_loopback_target(url), "{url}");
        }
    }

    #[test]
    fn proxy_settings_and_provider_overrides_roundtrip_and_resolve() {
        let _guard = crate::app_db::test_db_guard();
        let saved = save_global_proxy_settings_inner(
            GlobalProxyMode::Custom,
            Some("socks5h://127.0.0.1:1080".to_string()),
        )
        .expect("save global proxy");
        assert_eq!(saved.global.mode, GlobalProxyMode::Custom);
        assert_eq!(
            effective_global_proxy(),
            EffectiveProxy::Custom("socks5h://127.0.0.1:1080".to_string())
        );

        let provider_id = "proxy-test-provider";
        save_provider_proxy_override_inner(provider_id.to_string(), ProviderProxyMode::Direct, None)
            .expect("save direct override");
        assert_eq!(
            effective_proxy_for_provider(Some(provider_id)),
            EffectiveProxy::Direct
        );

        save_provider_proxy_override_inner(
            provider_id.to_string(),
            ProviderProxyMode::Custom,
            Some("http://127.0.0.1:7890".to_string()),
        )
        .expect("save custom override");
        assert_eq!(
            effective_proxy_for_provider(Some(provider_id)),
            EffectiveProxy::Custom("http://127.0.0.1:7890".to_string())
        );

        save_provider_proxy_override_inner(
            provider_id.to_string(),
            ProviderProxyMode::Inherit,
            None,
        )
        .expect("reset to inherit");
        assert_eq!(
            effective_proxy_for_provider(Some(provider_id)),
            EffectiveProxy::Custom("socks5h://127.0.0.1:1080".to_string())
        );

        // Reset global proxy back to system default so other tests are unaffected.
        save_global_proxy_settings_inner(GlobalProxyMode::System, None).expect("restore system");
    }

    #[test]
    fn saved_proxy_urls_with_ignored_suffixes_keep_custom_routing() {
        // Before the stricter validation, these URLs were accepted and the
        // proxy client ignored the suffix, so they can be working saved
        // configs. Loading must migrate them to the same authority instead
        // of silently falling back to System / inherited routing, while
        // validate_proxy_url keeps rejecting them as new input (above).
        assert_eq!(
            normalize_saved_proxy_url("http://127.0.0.1:7890/proxy").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            normalize_saved_proxy_url("http://user:pass@127.0.0.1:7890/#label").as_deref(),
            Some("http://user:pass@127.0.0.1:7890")
        );
        assert_eq!(
            normalize_saved_proxy_url("socks5h://127.0.0.1:1080/?x=1").as_deref(),
            Some("socks5h://127.0.0.1:1080")
        );
        // Nothing to migrate to: port 0 was never dialable.
        assert_eq!(normalize_saved_proxy_url("http://127.0.0.1:0/proxy"), None);
        assert_eq!(normalize_saved_proxy_url("ftp://127.0.0.1:21/proxy"), None);

        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT, updated_at TEXT);",
        )
        .unwrap();
        save_app_setting_json(
            &conn,
            GLOBAL_PROXY_KEY,
            r#"{"mode":"custom","url":"http://127.0.0.1:7890/proxy"}"#,
        )
        .unwrap();
        let loaded = load_global_proxy_on_connection(&conn).unwrap();
        assert_eq!(loaded.mode, GlobalProxyMode::Custom);
        assert_eq!(loaded.url.as_deref(), Some("http://127.0.0.1:7890"));
    }
}
