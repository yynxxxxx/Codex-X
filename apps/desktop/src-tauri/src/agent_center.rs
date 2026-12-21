use crate::backups::create_backup;
use crate::error::{CodexxError, Result};
use crate::file_io::{ensure_directory, parse_toml_document, read_to_string_if_exists};
use crate::live_config::{
    acquire_live_config_lock, apply_file_change, read_file_snapshot, text_from_snapshot,
};
use crate::{config_path, resolve_codex_dir};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{DocumentMut, Item, Table, value};

const MAX_CUSTOM_AGENTS: usize = 64;
const MAX_AGENT_FILE_BYTES: u64 = 128 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CustomAgentEntry {
    pub(crate) id: String,
    pub(crate) filename: String,
    pub(crate) path: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) model: Option<String>,
    pub(crate) reasoning_effort: Option<String>,
    pub(crate) sandbox_mode: Option<String>,
    pub(crate) instructions: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexPluginEntry {
    pub(crate) id: String,
    pub(crate) enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CodexHookEntry {
    pub(crate) event: String,
    pub(crate) summary: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentCenterState {
    pub(crate) codex_dir: String,
    pub(crate) agents_dir: String,
    pub(crate) sandbox_mode: String,
    pub(crate) approval_policy: String,
    pub(crate) max_threads: Option<u32>,
    pub(crate) max_depth: Option<u32>,
    pub(crate) custom_agents: Vec<CustomAgentEntry>,
    pub(crate) plugins: Vec<CodexPluginEntry>,
    pub(crate) hooks: Vec<CodexHookEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentRuntimeSettingsInput {
    pub(crate) sandbox_mode: Option<String>,
    pub(crate) approval_policy: Option<String>,
    pub(crate) max_threads: Option<u32>,
    pub(crate) max_depth: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CustomAgentInput {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) model: Option<String>,
    pub(crate) reasoning_effort: Option<String>,
    pub(crate) sandbox_mode: Option<String>,
    pub(crate) instructions: String,
}

fn validate_agent_id(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err(CodexxError::Config(
            "Subagent 标识须为 1–64 个字母、数字、连字符或下划线".into(),
        ));
    }
    let bytes = trimmed.as_bytes();
    if !bytes[0].is_ascii_alphanumeric()
        || !bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || *b == b'-' || *b == b'_')
    {
        return Err(CodexxError::Config(
            "Subagent 标识只能以字母或数字开头，并仅包含字母、数字、-、_".into(),
        ));
    }
    Ok(trimmed.to_ascii_lowercase())
}

fn validate_sandbox_mode(raw: Option<&str>) -> Result<Option<String>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match trimmed {
        "read-only" | "workspace-write" | "danger-full-access" => Ok(Some(trimmed.to_owned())),
        _ => Err(CodexxError::Config(
            "沙盒模式仅支持 read-only、workspace-write 或 danger-full-access".into(),
        )),
    }
}

fn validate_approval_policy(raw: Option<&str>) -> Result<Option<String>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match trimmed {
        "untrusted" | "on-failure" | "on-request" | "never" => Ok(Some(trimmed.to_owned())),
        _ => Err(CodexxError::Config(
            "审批策略仅支持 untrusted、on-failure、on-request 或 never".into(),
        )),
    }
}

fn validate_reasoning_effort(raw: Option<&str>) -> Result<Option<String>> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match trimmed {
        "minimal" | "low" | "medium" | "high" | "xhigh" => Ok(Some(trimmed.to_owned())),
        _ => Err(CodexxError::Config(
            "推理强度仅支持 minimal、low、medium、high 或 xhigh".into(),
        )),
    }
}

fn agents_dir_path(codex_dir: &Path) -> PathBuf {
    codex_dir.join("agents")
}

fn read_custom_agents(codex_dir: &Path) -> Vec<CustomAgentEntry> {
    let dir = agents_dir_path(codex_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut result = Vec::new();
    for entry in entries.flatten() {
        if result.len() >= MAX_CUSTOM_AGENTS {
            break;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > MAX_AGENT_FILE_BYTES {
            continue;
        }
        if !path
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("toml"))
        {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(id) = validate_agent_id(stem) else {
            continue;
        };
        let Ok(text) = fs::read_to_string(&path) else {
            continue;
        };
        let doc = parse_toml_document(&path, &text).unwrap_or_default();
        let str_key = |key: &str| {
            doc.get(key)
                .and_then(Item::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
        };
        let name = str_key("name").unwrap_or_else(|| id.clone());
        let description = str_key("description").unwrap_or_default();
        let model = str_key("model");
        let reasoning_effort = str_key("model_reasoning_effort");
        let sandbox_mode = str_key("sandbox_mode");
        let instructions = str_key("developer_instructions")
            .or_else(|| str_key("instructions"))
            .unwrap_or_default();
        result.push(CustomAgentEntry {
            id,
            filename: path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or_default()
                .to_owned(),
            path: path.display().to_string(),
            name,
            description,
            model,
            reasoning_effort,
            sandbox_mode,
            instructions,
        });
    }
    result.sort_by(|a, b| a.id.cmp(&b.id));
    result
}

fn read_plugins_and_hooks(doc: &DocumentMut) -> (Vec<CodexPluginEntry>, Vec<CodexHookEntry>) {
    let mut plugins = Vec::new();
    if let Some(table) = doc.get("plugins").and_then(Item::as_table_like) {
        for (id, item) in table.iter() {
            let enabled = item
                .as_table_like()
                .and_then(|t| t.get("enabled"))
                .and_then(Item::as_bool)
                .unwrap_or(true);
            plugins.push(CodexPluginEntry {
                id: id.to_owned(),
                enabled,
            });
        }
        plugins.sort_by(|a, b| a.id.cmp(&b.id));
    }

    let mut hooks = Vec::new();
    if let Some(notify) = doc.get("notify") {
        let summary = notify.to_string().trim().to_owned();
        if !summary.is_empty() {
            hooks.push(CodexHookEntry {
                event: "notify".into(),
                summary,
            });
        }
    }
    if let Some(table) = doc.get("hooks").and_then(Item::as_table_like) {
        for (event, item) in table.iter() {
            let summary = item
                .to_string()
                .lines()
                .map(str::trim)
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join(" ");
            hooks.push(CodexHookEntry {
                event: event.to_owned(),
                summary: summary.chars().take(180).collect(),
            });
        }
        hooks.sort_by(|a, b| a.event.cmp(&b.event));
    }
    (plugins, hooks)
}

pub(crate) fn get_agent_center_state_inner(config_dir: Option<String>) -> Result<AgentCenterState> {
    let codex_dir = resolve_codex_dir(config_dir)?;
    let cfg = config_path(&codex_dir);
    let text = read_to_string_if_exists(&cfg)?;
    let doc = parse_toml_document(&cfg, &text)?;

    let sandbox_mode = doc
        .get("sandbox_mode")
        .and_then(Item::as_str)
        .unwrap_or_default()
        .to_owned();
    let approval_policy = doc
        .get("approval_policy")
        .and_then(Item::as_str)
        .unwrap_or_default()
        .to_owned();
    let agents_table = doc.get("agents").and_then(Item::as_table_like);
    let max_threads = agents_table
        .and_then(|t| t.get("max_threads"))
        .and_then(Item::as_integer)
        .and_then(|v| u32::try_from(v).ok());
    let max_depth = agents_table
        .and_then(|t| t.get("max_depth"))
        .and_then(Item::as_integer)
        .and_then(|v| u32::try_from(v).ok());
    let (plugins, hooks) = read_plugins_and_hooks(&doc);
    let custom_agents = read_custom_agents(&codex_dir);

    Ok(AgentCenterState {
        codex_dir: codex_dir.display().to_string(),
        agents_dir: agents_dir_path(&codex_dir).display().to_string(),
        sandbox_mode,
        approval_policy,
        max_threads,
        max_depth,
        custom_agents,
        plugins,
        hooks,
    })
}

pub(crate) fn save_agent_runtime_settings_inner(
    config_dir: Option<String>,
    input: AgentRuntimeSettingsInput,
) -> Result<AgentCenterState> {
    let sandbox_mode = validate_sandbox_mode(input.sandbox_mode.as_deref())?;
    let approval_policy = validate_approval_policy(input.approval_policy.as_deref())?;
    if let Some(threads) = input.max_threads {
        if !(1..=32).contains(&threads) {
            return Err(CodexxError::Config("并发子代理数 (max_threads) 须在 1–32 之间".into()));
        }
    }
    if let Some(depth) = input.max_depth {
        if !(1..=8).contains(&depth) {
            return Err(CodexxError::Config("最大嵌套层级 (max_depth) 须在 1–8 之间".into()));
        }
    }

    let codex_dir = resolve_codex_dir(config_dir.clone())?;
    ensure_directory(&codex_dir)?;
    let _lock = acquire_live_config_lock(&codex_dir)?;
    let cfg = config_path(&codex_dir);
    let before = read_file_snapshot(&cfg)?;
    let text = text_from_snapshot(&cfg, before.as_deref())?;
    let mut doc = parse_toml_document(&cfg, &text)?;

    let _ = create_backup(&codex_dir, "agent-runtime-settings")?;

    match sandbox_mode {
        Some(mode) => {
            doc["sandbox_mode"] = value(mode);
        }
        None => {
            doc.as_table_mut().remove("sandbox_mode");
        }
    }
    match approval_policy {
        Some(policy) => {
            doc["approval_policy"] = value(policy);
        }
        None => {
            doc.as_table_mut().remove("approval_policy");
        }
    }

    if input.max_threads.is_some() || input.max_depth.is_some() {
        if doc.get("agents").is_none() {
            doc["agents"] = Item::Table(Table::new());
        }
        if let Some(table) = doc.get_mut("agents").and_then(Item::as_table_like_mut) {
            if let Some(threads) = input.max_threads {
                table.insert("max_threads", value(i64::from(threads)));
            } else {
                table.remove("max_threads");
            }
            if let Some(depth) = input.max_depth {
                table.insert("max_depth", value(i64::from(depth)));
            } else {
                table.remove("max_depth");
            }
        }
    } else if let Some(table) = doc.get_mut("agents").and_then(Item::as_table_like_mut) {
        table.remove("max_threads");
        table.remove("max_depth");
        if table.is_empty() {
            doc.as_table_mut().remove("agents");
        }
    }

    apply_file_change(&cfg, before, Some(doc.to_string().into_bytes()))?;
    get_agent_center_state_inner(config_dir)
}

pub(crate) fn save_custom_agent_inner(
    config_dir: Option<String>,
    input: CustomAgentInput,
) -> Result<AgentCenterState> {
    let id = validate_agent_id(&input.id)?;
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 80 {
        return Err(CodexxError::Config("角色名称须为 1–80 个字符".into()));
    }
    let description = input.description.trim();
    if description.chars().count() > 400 {
        return Err(CodexxError::Config("角色描述最多 400 个字符".into()));
    }
    let instructions = input.instructions.trim();
    if instructions.is_empty() {
        return Err(CodexxError::Config("请填写子代理的角色指令内容".into()));
    }
    if instructions.len() > 96 * 1024 {
        return Err(CodexxError::Config("子代理指令内容不能超过 96 KiB".into()));
    }
    let model = input
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let reasoning_effort = validate_reasoning_effort(input.reasoning_effort.as_deref())?;
    let sandbox_mode = validate_sandbox_mode(input.sandbox_mode.as_deref())?;

    let codex_dir = resolve_codex_dir(config_dir.clone())?;
    let agents_dir = agents_dir_path(&codex_dir);
    ensure_directory(&agents_dir)?;
    let target = agents_dir.join(format!("{id}.toml"));
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(CodexxError::Config("拒绝覆盖符号链接文件".into()));
        }
    }

    let before = read_file_snapshot(&target)?;
    let existing = text_from_snapshot(&target, before.as_deref())?;
    let mut doc = if existing.trim().is_empty() {
        DocumentMut::new()
    } else {
        parse_toml_document(&target, &existing).unwrap_or_default()
    };

    doc["name"] = value(name);
    if description.is_empty() {
        doc.as_table_mut().remove("description");
    } else {
        doc["description"] = value(description);
    }
    match model {
        Some(m) => {
            doc["model"] = value(m);
        }
        None => {
            doc.as_table_mut().remove("model");
        }
    }
    match reasoning_effort {
        Some(effort) => {
            doc["model_reasoning_effort"] = value(effort);
        }
        None => {
            doc.as_table_mut().remove("model_reasoning_effort");
        }
    }
    match sandbox_mode {
        Some(mode) => {
            doc["sandbox_mode"] = value(mode);
        }
        None => {
            doc.as_table_mut().remove("sandbox_mode");
        }
    }
    doc["developer_instructions"] = value(instructions);
    doc.as_table_mut().remove("instructions");

    apply_file_change(&target, before, Some(doc.to_string().into_bytes()))?;
    get_agent_center_state_inner(config_dir)
}

pub(crate) fn delete_custom_agent_inner(
    config_dir: Option<String>,
    id: String,
) -> Result<AgentCenterState> {
    let id = validate_agent_id(&id)?;
    let codex_dir = resolve_codex_dir(config_dir.clone())?;
    let target = agents_dir_path(&codex_dir).join(format!("{id}.toml"));
    if let Ok(meta) = fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(CodexxError::Config("拒绝删除符号链接文件".into()));
        }
    }
    let before = read_file_snapshot(&target)?;
    if before.is_some() {
        apply_file_change(&target, before, None)?;
    }
    get_agent_center_state_inner(config_dir)
}

pub(crate) fn toggle_codex_plugin_inner(
    config_dir: Option<String>,
    plugin_id: String,
    enabled: bool,
) -> Result<AgentCenterState> {
    let id = plugin_id.trim();
    if id.is_empty() || id.len() > 120 || id.chars().any(char::is_control) {
        return Err(CodexxError::Config("插件名称无效".into()));
    }
    let codex_dir = resolve_codex_dir(config_dir.clone())?;
    ensure_directory(&codex_dir)?;
    let _lock = acquire_live_config_lock(&codex_dir)?;
    let cfg = config_path(&codex_dir);
    let before = read_file_snapshot(&cfg)?;
    let text = text_from_snapshot(&cfg, before.as_deref())?;
    let mut doc = parse_toml_document(&cfg, &text)?;

    let _ = create_backup(&codex_dir, "toggle-codex-plugin")?;
    if doc.get("plugins").is_none() {
        doc["plugins"] = Item::Table(Table::new());
    }
    let plugins_table = doc
        .get_mut("plugins")
        .and_then(Item::as_table_mut)
        .ok_or_else(|| CodexxError::Config("config.toml 中的 plugins 字段格式不是表".into()))?;
    if plugins_table.get(id).is_none() {
        plugins_table[id] = Item::Table(Table::new());
    }
    if let Some(entry) = plugins_table.get_mut(id).and_then(Item::as_table_like_mut) {
        entry.insert("enabled", value(enabled));
    }

    apply_file_change(&cfg, before, Some(doc.to_string().into_bytes()))?;
    get_agent_center_state_inner(config_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::file_io::write_text;

    #[test]
    fn agent_runtime_settings_and_custom_agents_roundtrip_preserving_comments() {
        let dir = std::env::temp_dir().join(format!(
            "codex-x-agent-center-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        ensure_directory(&dir).unwrap();
        let scope = Some(dir.display().to_string());
        write_text(
            &config_path(&dir),
            "# user comment\nmodel = \"gpt-5.4\"\n\n[plugins.my-plugin]\nenabled = true\n",
        )
        .unwrap();

        let state = save_agent_runtime_settings_inner(
            scope.clone(),
            AgentRuntimeSettingsInput {
                sandbox_mode: Some("workspace-write".into()),
                approval_policy: Some("on-request".into()),
                max_threads: Some(6),
                max_depth: Some(2),
            },
        )
        .expect("save agent settings");
        assert_eq!(state.sandbox_mode, "workspace-write");
        assert_eq!(state.approval_policy, "on-request");
        assert_eq!(state.max_threads, Some(6));
        assert_eq!(state.max_depth, Some(2));
        assert_eq!(state.plugins.len(), 1);
        assert!(state.plugins[0].enabled);

        let raw = fs::read_to_string(config_path(&dir)).unwrap();
        assert!(raw.contains("# user comment"));
        assert!(raw.contains("model = \"gpt-5.4\""));

        // Save custom subagent
        let after_agent = save_custom_agent_inner(
            scope.clone(),
            CustomAgentInput {
                id: "reviewer".into(),
                name: "Code Reviewer".into(),
                description: "Read-only PR & security reviewer".into(),
                model: Some("gpt-5.4".into()),
                reasoning_effort: Some("high".into()),
                sandbox_mode: Some("read-only".into()),
                instructions: "Review diffs carefully and report concrete risks.".into(),
            },
        )
        .expect("save custom agent");
        assert_eq!(after_agent.custom_agents.len(), 1);
        assert_eq!(after_agent.custom_agents[0].id, "reviewer");

        // Reject path traversal
        assert!(save_custom_agent_inner(
            scope.clone(),
            CustomAgentInput {
                id: "../evil".into(),
                name: "Bad".into(),
                description: "".into(),
                model: None,
                reasoning_effort: None,
                sandbox_mode: None,
                instructions: "x".into(),
            },
        )
        .is_err());

        // Toggle plugin off
        let after_plugin = toggle_codex_plugin_inner(scope.clone(), "my-plugin".into(), false)
            .expect("toggle plugin");
        assert!(!after_plugin.plugins[0].enabled);

        // Delete custom agent
        let after_del = delete_custom_agent_inner(scope, "reviewer".into()).expect("delete agent");
        assert!(after_del.custom_agents.is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
