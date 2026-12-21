use crate::error::{CodexxError, Result};
use crate::network_proxy::{
    get_network_proxy_settings_inner, save_global_proxy_settings_inner,
    save_provider_proxy_override_inner, NetworkProxySettings,
};
use crate::project_workspaces::{add_project_workspace_inner, list_project_workspaces_inner};
use crate::prompts::{list_saved_prompts_inner, save_prompt_inner, SavedPrompt};
use crate::providers::{list_saved_providers_inner, save_provider_inner, SavedProvider};
use crate::usage::{
    get_usage_pricing_settings_inner, save_usage_pricing_settings_inner, UsagePricingSettings,
};
use crate::now_rfc3339;
use base64::Engine;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM};
use ring::pbkdf2;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::num::NonZeroU32;
use std::path::Path;

const SYNC_FORMAT: &str = "codexx-encrypted-sync";
const SYNC_VERSION: u32 = 1;
const PBKDF2_ITERS: u32 = 200_000;
const SYNC_AAD: &[u8] = b"CODEXX-SYNC-V1";
const MAX_SYNC_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_PLAIN_BYTES: usize = 32 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EncryptedSyncEnvelope {
    format: String,
    version: u32,
    kdf: String,
    iterations: u32,
    cipher: String,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncWorkspaceEntry {
    path: String,
    label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SyncPayload {
    exported_at: String,
    app_version: String,
    include_secrets: bool,
    providers: Vec<SavedProvider>,
    prompts: Vec<SavedPrompt>,
    #[serde(default)]
    network_proxy: Option<NetworkProxySettings>,
    #[serde(default)]
    usage_pricing: Option<UsagePricingSettings>,
    #[serde(default)]
    project_workspaces: Vec<SyncWorkspaceEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EncryptedSyncExportResult {
    pub(crate) path: String,
    pub(crate) provider_count: usize,
    pub(crate) prompt_count: usize,
    pub(crate) workspace_count: usize,
    pub(crate) include_secrets: bool,
    pub(crate) message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EncryptedSyncPreview {
    pub(crate) path: String,
    pub(crate) exported_at: String,
    pub(crate) app_version: String,
    pub(crate) include_secrets: bool,
    pub(crate) provider_count: usize,
    pub(crate) new_provider_count: usize,
    pub(crate) prompt_count: usize,
    pub(crate) new_prompt_count: usize,
    pub(crate) workspace_count: usize,
    pub(crate) has_proxy_settings: bool,
    pub(crate) has_usage_pricing: bool,
    pub(crate) provider_names: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EncryptedSyncImportResult {
    pub(crate) providers_applied: usize,
    pub(crate) prompts_applied: usize,
    pub(crate) workspaces_applied: usize,
    pub(crate) proxy_applied: bool,
    pub(crate) pricing_applied: bool,
    pub(crate) message: String,
}

fn validate_password(password: &str) -> Result<&str> {
    if password.chars().count() < 6 {
        return Err(CodexxError::Config("加密口令至少需要 6 位字符".into()));
    }
    if password.len() > 256 {
        return Err(CodexxError::Config("加密口令长度不能超过 256 字节".into()));
    }
    Ok(password)
}

fn derive_key(password: &str, salt: &[u8], iterations: u32) -> Result<LessSafeKey> {
    let iters = NonZeroU32::new(iterations)
        .ok_or_else(|| CodexxError::Config("加密迭代参数无效".into()))?;
    let mut key_bytes = [0u8; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iters,
        salt,
        password.as_bytes(),
        &mut key_bytes,
    );
    let unbound = UnboundKey::new(&AES_256_GCM, &key_bytes)
        .map_err(|_| CodexxError::Config("初始化 AES-256-GCM 密钥失败".into()))?;
    Ok(LessSafeKey::new(unbound))
}

fn encrypt_payload(payload: &SyncPayload, password: &str) -> Result<EncryptedSyncEnvelope> {
    validate_password(password)?;
    let plain_json = serde_json::to_vec(payload)
        .map_err(|e| CodexxError::Config(format!("序列化同步数据失败: {e}")))?;
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&plain_json)
        .map_err(|e| CodexxError::Config(format!("压缩同步数据失败: {e}")))?;
    let mut in_out = encoder
        .finish()
        .map_err(|e| CodexxError::Config(format!("完成同步数据压缩失败: {e}")))?;

    let rng = SystemRandom::new();
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rng.fill(&mut salt)
        .map_err(|_| CodexxError::Config("生成随机盐值失败".into()))?;
    rng.fill(&mut nonce_bytes)
        .map_err(|_| CodexxError::Config("生成随机 Nonce 失败".into()))?;

    let key = derive_key(password, &salt, PBKDF2_ITERS)?;
    let nonce = Nonce::assume_unique_for_key(nonce_bytes);
    key.seal_in_place_append_tag(nonce, Aad::from(SYNC_AAD), &mut in_out)
        .map_err(|_| CodexxError::Config("加密同步快照失败".into()))?;

    let b64 = base64::engine::general_purpose::STANDARD;
    Ok(EncryptedSyncEnvelope {
        format: SYNC_FORMAT.to_owned(),
        version: SYNC_VERSION,
        kdf: "pbkdf2-hmac-sha256".to_owned(),
        iterations: PBKDF2_ITERS,
        cipher: "aes-256-gcm".to_owned(),
        salt_b64: b64.encode(salt),
        nonce_b64: b64.encode(nonce_bytes),
        ciphertext_b64: b64.encode(in_out),
    })
}

fn decrypt_envelope(envelope: &EncryptedSyncEnvelope, password: &str) -> Result<SyncPayload> {
    validate_password(password)?;
    if envelope.format != SYNC_FORMAT || envelope.version != SYNC_VERSION {
        return Err(CodexxError::Config("不支持的加密快照格式或版本".into()));
    }
    if !(10_000..=1_000_000).contains(&envelope.iterations) {
        return Err(CodexxError::Config("加密快照的 KDF 参数不在安全范围内".into()));
    }
    let b64 = base64::engine::general_purpose::STANDARD;
    let salt = b64
        .decode(&envelope.salt_b64)
        .map_err(|_| CodexxError::Config("加密快照盐值损坏".into()))?;
    let nonce_vec = b64
        .decode(&envelope.nonce_b64)
        .map_err(|_| CodexxError::Config("加密快照 Nonce 损坏".into()))?;
    let nonce_arr: [u8; 12] = nonce_vec
        .try_into()
        .map_err(|_| CodexxError::Config("加密快照 Nonce 长度无效".into()))?;
    let mut ciphertext = b64
        .decode(&envelope.ciphertext_b64)
        .map_err(|_| CodexxError::Config("加密快照密文损坏".into()))?;

    let key = derive_key(password, &salt, envelope.iterations)?;
    let nonce = Nonce::assume_unique_for_key(nonce_arr);
    let compressed = key
        .open_in_place(nonce, Aad::from(SYNC_AAD), &mut ciphertext)
        .map_err(|_| CodexxError::Config("解密失败：口令不正确或快照文件已被篡改".into()))?;

    let mut decoder = ZlibDecoder::new(&compressed[..]);
    let mut plain = Vec::new();
    decoder
        .by_ref()
        .take((MAX_PLAIN_BYTES + 1) as u64)
        .read_to_end(&mut plain)
        .map_err(|_| CodexxError::Config("解压同步快照失败".into()))?;
    if plain.len() > MAX_PLAIN_BYTES {
        return Err(CodexxError::Config("同步快照体积超过上限".into()));
    }
    serde_json::from_slice::<SyncPayload>(&plain)
        .map_err(|e| CodexxError::Config(format!("解析同步快照内容失败: {e}")))
}

fn read_encrypted_sync_file(path: &Path, password: &str) -> Result<SyncPayload> {
    let meta = fs::symlink_metadata(path)
        .map_err(|_| CodexxError::Config("无法访问所选快照文件".into()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(CodexxError::Config("所选路径不是普通文件".into()));
    }
    if meta.len() > MAX_SYNC_FILE_BYTES {
        return Err(CodexxError::Config("加密快照文件超过 16 MiB 限制".into()));
    }
    let raw = fs::read(path).map_err(|e| CodexxError::Config(format!("读取快照文件失败: {e}")))?;
    let envelope: EncryptedSyncEnvelope = serde_json::from_slice(&raw)
        .map_err(|_| CodexxError::Config("文件不是有效的 Codex-X 加密快照 (.codexx-sync)".into()))?;
    decrypt_envelope(&envelope, password)
}

pub(crate) fn export_encrypted_sync_to_path(
    path: &Path,
    password: &str,
    include_secrets: bool,
) -> Result<EncryptedSyncExportResult> {
    validate_password(password)?;
    let mut providers = list_saved_providers_inner()?;
    if !include_secrets {
        for p in &mut providers {
            p.api_key = None;
        }
    }
    let prompts = list_saved_prompts_inner()?;
    let network_proxy = get_network_proxy_settings_inner().ok();
    let usage_pricing = get_usage_pricing_settings_inner().ok();
    let project_workspaces: Vec<SyncWorkspaceEntry> = list_project_workspaces_inner()
        .unwrap_or_default()
        .into_iter()
        .map(|w| SyncWorkspaceEntry {
            path: w.path,
            label: w.label,
        })
        .collect();

    let payload = SyncPayload {
        exported_at: now_rfc3339(),
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        include_secrets,
        providers,
        prompts,
        network_proxy,
        usage_pricing,
        project_workspaces,
    };
    let envelope = encrypt_payload(&payload, password)?;
    let bytes = serde_json::to_vec_pretty(&envelope)
        .map_err(|e| CodexxError::Config(format!("编码加密快照失败: {e}")))?;
    crate::file_io::atomic_write(path, &bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }

    Ok(EncryptedSyncExportResult {
        path: path.display().to_string(),
        provider_count: payload.providers.len(),
        prompt_count: payload.prompts.len(),
        workspace_count: payload.project_workspaces.len(),
        include_secrets,
        message: format!(
            "已导出 AES-256-GCM 加密快照（{} 家供应商、{} 条提示词、{} 个工作区）",
            payload.providers.len(),
            payload.prompts.len(),
            payload.project_workspaces.len()
        ),
    })
}

pub(crate) fn preview_encrypted_sync_from_path(
    path: &Path,
    password: &str,
) -> Result<EncryptedSyncPreview> {
    let payload = read_encrypted_sync_file(path, password)?;
    let local_provider_ids: HashSet<String> = list_saved_providers_inner()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.id)
        .collect();
    let local_prompt_ids: HashSet<String> = list_saved_prompts_inner()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.id)
        .collect();

    let new_provider_count = payload
        .providers
        .iter()
        .filter(|p| !local_provider_ids.contains(&p.id))
        .count();
    let new_prompt_count = payload
        .prompts
        .iter()
        .filter(|p| !local_prompt_ids.contains(&p.id))
        .count();
    let provider_names = payload
        .providers
        .iter()
        .take(12)
        .map(|p| p.provider_name.clone())
        .collect();

    Ok(EncryptedSyncPreview {
        path: path.display().to_string(),
        exported_at: payload.exported_at,
        app_version: payload.app_version,
        include_secrets: payload.include_secrets,
        provider_count: payload.providers.len(),
        new_provider_count,
        prompt_count: payload.prompts.len(),
        new_prompt_count,
        workspace_count: payload.project_workspaces.len(),
        has_proxy_settings: payload.network_proxy.is_some(),
        has_usage_pricing: payload.usage_pricing.is_some(),
        provider_names,
    })
}

pub(crate) fn import_encrypted_sync_from_path(
    path: &Path,
    password: &str,
) -> Result<EncryptedSyncImportResult> {
    let payload = read_encrypted_sync_file(path, password)?;

    let mut providers_applied = 0usize;
    let existing_providers: std::collections::HashMap<String, SavedProvider> =
        list_saved_providers_inner()
            .unwrap_or_default()
            .into_iter()
            .map(|p| (p.id.clone(), p))
            .collect();

    for mut provider in payload.providers {
        // When importing a secret-free snapshot over an existing local provider,
        // preserve the local API key instead of blanking it out.
        if !payload.include_secrets && provider.api_key.is_none() {
            if let Some(local) = existing_providers.get(&provider.id) {
                provider.api_key = local.api_key.clone();
            }
        }
        if save_provider_inner(provider).is_ok() {
            providers_applied += 1;
        }
    }

    let mut prompts_applied = 0usize;
    for prompt in payload.prompts {
        if save_prompt_inner(prompt).is_ok() {
            prompts_applied += 1;
        }
    }

    let mut proxy_applied = false;
    if let Some(proxy) = payload.network_proxy {
        if save_global_proxy_settings_inner(proxy.global.mode, proxy.global.url).is_ok() {
            proxy_applied = true;
        }
        for (provider_id, ov) in proxy.overrides {
            let _ = save_provider_proxy_override_inner(provider_id, ov.mode, ov.url);
        }
    }

    let mut pricing_applied = false;
    if let Some(pricing) = payload.usage_pricing {
        if save_usage_pricing_settings_inner(pricing).is_ok() {
            pricing_applied = true;
        }
    }

    let mut workspaces_applied = 0usize;
    for ws in payload.project_workspaces {
        // Only register project workspaces whose paths actually exist on this machine.
        if Path::new(&ws.path).is_dir() && add_project_workspace_inner(ws.path, Some(ws.label)).is_ok()
        {
            workspaces_applied += 1;
        }
    }

    let _ = crate::failover::refresh_saved_routes();
    crate::desktop_lifecycle::refresh_system_tray_async();

    Ok(EncryptedSyncImportResult {
        providers_applied,
        prompts_applied,
        workspaces_applied,
        proxy_applied,
        pricing_applied,
        message: format!(
            "加密快照导入完成：合并 {providers_applied} 家供应商、{prompts_applied} 条提示词{}",
            if workspaces_applied > 0 {
                format!("、{workspaces_applied} 个本地匹配的工作区")
            } else {
                String::new()
            }
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypted_sync_roundtrips_strips_secrets_and_detects_wrong_password_or_tamper() {
        let _guard = crate::app_db::test_db_guard();
        let file = std::env::temp_dir().join(format!(
            "codex-x-sync-test-{}.codexx-sync",
            std::process::id()
        ));
        let _ = fs::remove_file(&file);

        let provider = SavedProvider {
            id: "sync-test-prov".into(),
            provider_name: "Sync Provider".into(),
            base_url: "https://api.example.com/v1".into(),
            model: "gpt-5.4".into(),
            api_key: Some("sk-super-secret-value".into()),
            toml_config: None,
            wire_api: "responses".into(),
            upstream_api: None,
            requires_openai_auth: false,
            model_mappings: Vec::new(),
        };
        save_provider_inner(provider).expect("seed provider");

        // Export without secrets -> verify ciphertext never exposes raw secret and payload strips api_key
        let exported = export_encrypted_sync_to_path(&file, "correct-horse-99", false)
            .expect("export without secrets");
        assert!(exported.provider_count >= 1);
        let raw_text = fs::read_to_string(&file).unwrap();
        assert!(!raw_text.contains("sk-super-secret-value"));
        assert!(!raw_text.contains("Sync Provider"));

        // Wrong password fails clearly
        assert!(preview_encrypted_sync_from_path(&file, "wrong-password").is_err());

        // Right password previews cleanly and has stripped api_key
        let preview = preview_encrypted_sync_from_path(&file, "correct-horse-99").expect("preview");
        assert!(!preview.include_secrets);
        let decrypted = read_encrypted_sync_file(&file, "correct-horse-99").unwrap();
        let found = decrypted
            .providers
            .iter()
            .find(|p| p.id == "sync-test-prov")
            .unwrap();
        assert!(found.api_key.is_none());

        // Tampering 1 byte in ciphertext fails AEAD check
        let mut envelope: EncryptedSyncEnvelope = serde_json::from_str(&raw_text).unwrap();
        let b64 = base64::engine::general_purpose::STANDARD;
        let mut ct = b64.decode(&envelope.ciphertext_b64).unwrap();
        ct[0] ^= 0x01;
        envelope.ciphertext_b64 = b64.encode(ct);
        assert!(decrypt_envelope(&envelope, "correct-horse-99").is_err());

        let _ = fs::remove_file(&file);
    }
}
