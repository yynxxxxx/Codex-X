use crate::backups::BackupEntry;
#[cfg(test)]
use crate::config_migration::migrate_legacy_prompt_config;
use crate::error::Result;
use crate::file_io::{io_err, json_err, parse_toml_document, read_to_string_if_exists};
use crate::prompts::{
    agents_path, managed_agents_template_key, managed_agents_template_keys,
    parse_composed_template_keys_header, prompt_template_key_for_instruction,
};
use crate::providers::{
    clear_active_provider_on_connection, detected_live_custom_provider, document_is_official,
    list_saved_providers_on_connection, matching_saved_provider_ids_for_live_on_connection,
    official_auth_available, open_store, reconcile_active_provider_on_connection, SavedProvider,
};
use crate::{auth_path, config_path, string_value};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{DocumentMut, Item};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProviderSummary {
    id: String,
    name: Option<String>,
    base_url: Option<String>,
    wire_api: Option<String>,
    requires_openai_auth: Option<bool>,
    is_current: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexState {
    pub(crate) codex_dir: String,
    config_path: String,
    auth_path: String,
    config_exists: bool,
    auth_exists: bool,
    official_auth_available: bool,
    pub(crate) model: Option<String>,
    pub(crate) model_provider: Option<String>,
    pub(crate) is_official_provider: bool,
    instruction_file: Option<String>,
    pub(crate) instruction_enabled: bool,
    pub(crate) instruction_injection_mode: Option<String>,
    pub(crate) instruction_template_key: Option<String>,
    pub(crate) instruction_template_keys: Vec<String>,
    agents_path: String,
    pub(crate) active_saved_provider_id: Option<String>,
    pub(crate) active_official_profile_id: Option<String>,
    providers: Vec<ProviderSummary>,
    pub(crate) config_text: String,
    auth_preview: Option<Value>,
    auth_text: String,
    last_backup: Option<BackupEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActionResult {
    pub(crate) ok: bool,
    pub(crate) message: String,
    pub(crate) backup_id: Option<String>,
    pub(crate) state: CodexState,
}

fn redact_sensitive_json(value: &mut Value) {
    match value {
        Value::Object(obj) => {
            for (key, val) in obj.iter_mut() {
                let lower = key.to_ascii_lowercase();
                let is_secret_key = lower.contains("key")
                    || lower.contains("token")
                    || lower.contains("secret")
                    || lower.contains("password")
                    || lower.contains("cookie")
                    || lower.contains("authorization");
                if is_secret_key && val.as_str().is_some_and(|s| !s.trim().is_empty()) {
                    *val = Value::String("••••••••".to_string());
                } else {
                    redact_sensitive_json(val);
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                redact_sensitive_json(item);
            }
        }
        _ => {}
    }
}

fn redacted_auth_preview(path: &Path) -> Result<Option<Value>> {
    if !path.exists() {
        return Ok(None);
    }
    let text = fs::read_to_string(path).map_err(|e| io_err(path, e))?;
    // Keep the UI responsive when another tool or an interrupted write leaves
    // auth.json malformed. Mutating flows validate or replace auth explicitly;
    // the read-only state path should still report the rest of the config.
    let mut value: Value = match serde_json::from_str(&text) {
        Ok(value) => value,
        Err(_) => return Ok(None),
    };
    redact_sensitive_json(&mut value);
    Ok(Some(value))
}

pub(crate) fn auth_has_material(path: &Path) -> Result<bool> {
    if !path.exists() {
        return Ok(false);
    }
    let text = fs::read_to_string(path).map_err(|e| io_err(path, e))?;
    let value: Value = serde_json::from_str(&text).map_err(|e| json_err(path, e))?;
    let Some(obj) = value.as_object() else {
        return Ok(false);
    };
    Ok(obj.iter().any(|(key, value)| {
        if key == "auth_mode" {
            return false;
        }
        match value {
            Value::Null => false,
            Value::String(s) => !s.trim().is_empty(),
            Value::Array(a) => !a.is_empty(),
            Value::Object(o) => !o.is_empty(),
            _ => true,
        }
    }))
}

fn bool_from_item(item: Option<&Item>) -> Option<bool> {
    item.and_then(|i| i.as_bool())
}

fn extract_providers(doc: &DocumentMut, current: Option<&str>) -> Vec<ProviderSummary> {
    let Some(providers) = doc.get("model_providers").and_then(|i| i.as_table()) else {
        return Vec::new();
    };

    providers
        .iter()
        .filter_map(|(id, item)| {
            let table = item.as_table()?;
            Some(ProviderSummary {
                id: id.to_string(),
                name: table
                    .get("name")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string),
                base_url: table
                    .get("base_url")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string),
                wire_api: table
                    .get("wire_api")
                    .and_then(|v| v.as_str())
                    .map(ToString::to_string),
                requires_openai_auth: bool_from_item(table.get("requires_openai_auth")),
                is_current: current.is_some_and(|c| c == id),
            })
        })
        .collect()
}

fn normalized_provider_toml_for_match(text: &str) -> String {
    text.replace("\r\n", "\n")
        .replace('\r', "\n")
        .lines()
        .filter(|line| !line.trim_start().starts_with("experimental_bearer_token"))
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

fn matching_saved_provider_ids_from_config(
    config_text: &str,
    providers: &[SavedProvider],
) -> Vec<String> {
    let live = normalized_provider_toml_for_match(config_text);
    if live.is_empty() {
        return Vec::new();
    }
    providers
        .iter()
        .filter(|provider| {
            provider
                .toml_config
                .as_deref()
                .is_some_and(|toml| normalized_provider_toml_for_match(toml) == live)
        })
        .map(|provider| provider.id.clone())
        .collect()
}

#[cfg(test)]
pub(crate) fn active_saved_provider_id_from_config(
    config_text: &str,
    providers: &[SavedProvider],
) -> Option<String> {
    let matches = matching_saved_provider_ids_from_config(config_text, providers);
    (matches.len() == 1).then(|| matches[0].clone())
}

#[cfg(test)]
pub(crate) fn build_state(codex_dir: PathBuf) -> Result<CodexState> {
    migrate_legacy_prompt_config(&codex_dir)?;
    build_state_after_migration(codex_dir)
}

pub(crate) fn build_state_after_migration(codex_dir: PathBuf) -> Result<CodexState> {
    let cfg = config_path(&codex_dir);
    let auth = auth_path(&codex_dir);
    let text = read_to_string_if_exists(&cfg)?;
    let doc = parse_toml_document(&cfg, &text)?;
    let doc = crate::failover::direct_document(&codex_dir, &doc)?;
    let model = string_value(&doc, "model");
    let model_provider = string_value(&doc, "model_provider");
    let is_official_provider = document_is_official(&doc);
    let instruction_file = string_value(&doc, "model_instructions_file");
    let model_template_key = instruction_file
        .as_deref()
        .map(prompt_template_key_for_instruction)
        .transpose()?
        .flatten();
    let agents_template_key = managed_agents_template_key(&codex_dir)?;
    let (instruction_injection_mode, instruction_template_key, instruction_template_keys) =
        if let Some(key) = agents_template_key {
            let keys = managed_agents_template_keys(&codex_dir)?;
            (Some("append".to_string()), Some(key), keys)
        } else if let Some(key) = model_template_key {
            let keys = if key == "composed" {
                let composed_path = codex_dir.join(crate::constants::INSTRUCTION_COMPOSED_FILENAME);
                let composed_text = read_to_string_if_exists(&composed_path).unwrap_or_default();
                parse_composed_template_keys_header(&composed_text)
                    .unwrap_or_else(|| vec![key.clone()])
            } else {
                vec![key.clone()]
            };
            (Some("replace".to_string()), Some(key), keys)
        } else {
            (None, None, Vec::new())
        };
    let instruction_enabled = instruction_template_key.is_some();
    let providers = extract_providers(&doc, model_provider.as_deref());
    let conn = open_store()?;
    let saved_providers = list_saved_providers_on_connection(&conn)?;
    let active_saved_provider_id = if is_official_provider {
        clear_active_provider_on_connection(&conn, &codex_dir)?;
        None
    } else if let Some(live) = detected_live_custom_provider(&codex_dir)? {
        let candidates = matching_saved_provider_ids_for_live_on_connection(
            &conn,
            &codex_dir,
            &live,
            &saved_providers,
        )?;
        reconcile_active_provider_on_connection(&conn, &codex_dir, &candidates)?
    } else {
        let candidates =
            matching_saved_provider_ids_from_config(&doc.to_string(), &saved_providers);
        reconcile_active_provider_on_connection(&conn, &codex_dir, &candidates)?
    };

    Ok(CodexState {
        codex_dir: codex_dir.display().to_string(),
        config_path: cfg.display().to_string(),
        auth_path: auth.display().to_string(),
        config_exists: cfg.exists(),
        auth_exists: auth.exists(),
        official_auth_available: official_auth_available(&codex_dir)?,
        model,
        model_provider,
        is_official_provider,
        instruction_file,
        instruction_enabled,
        instruction_injection_mode,
        instruction_template_key,
        instruction_template_keys,
        agents_path: agents_path(&codex_dir).display().to_string(),
        active_saved_provider_id,
        active_official_profile_id: crate::providers::official_profiles::active_profile_id(
            &codex_dir,
            is_official_provider,
        )?,
        providers,
        config_text: text,
        auth_preview: redacted_auth_preview(&auth)?,
        auth_text: read_to_string_if_exists(&auth)?,
        // Backup discovery can traverse years of history. Keep core state fast;
        // restore actions resolve history only when the user requests it.
        last_backup: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn redact_sensitive_json_masks_nested_oauth_tokens_and_preserves_metadata() {
        let mut value = json!({
            "auth_mode": "chatgpt",
            "OPENAI_API_KEY": "sk-top-secret",
            "tokens": {
                "access_token": "eyJhbGciOiJSUzI1NiJ9.secret",
                "refresh_token": "rt_secret_value",
                "id_token": "id_secret_jwt",
                "account_id": "acct_public_123"
            },
            "nested_list": [
                {"client_secret": "nested-secret", "label": "keep"}
            ]
        });
        redact_sensitive_json(&mut value);
        assert_eq!(value["auth_mode"], "chatgpt");
        assert_eq!(value["OPENAI_API_KEY"], "••••••••");
        assert_eq!(value["tokens"]["access_token"], "••••••••");
        assert_eq!(value["tokens"]["refresh_token"], "••••••••");
        assert_eq!(value["tokens"]["id_token"], "••••••••");
        assert_eq!(value["tokens"]["account_id"], "acct_public_123");
        assert_eq!(value["nested_list"][0]["client_secret"], "••••••••");
        assert_eq!(value["nested_list"][0]["label"], "keep");
    }
}
