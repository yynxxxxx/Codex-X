use crate::error::{CodexxError, Result};
use crate::file_io::{ensure_directory, parse_toml_document, read_to_string_if_exists};
use crate::live_config::{apply_file_change, read_file_snapshot, text_from_snapshot};
use crate::now_rfc3339;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use toml_edit::{DocumentMut, Item, value};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectWorkspaceSummary {
    pub(crate) path: String,
    pub(crate) label: String,
    pub(crate) exists: bool,
    pub(crate) has_codex_config: bool,
    pub(crate) has_agents_md: bool,
    pub(crate) model: Option<String>,
    pub(crate) sandbox_mode: Option<String>,
    pub(crate) approval_policy: Option<String>,
    pub(crate) updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProjectWorkspaceDetail {
    pub(crate) path: String,
    pub(crate) label: String,
    pub(crate) exists: bool,
    pub(crate) config_path: String,
    pub(crate) agents_path: String,
    pub(crate) model: String,
    pub(crate) model_reasoning_effort: String,
    pub(crate) sandbox_mode: String,
    pub(crate) approval_policy: String,
    pub(crate) agents_md: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveProjectWorkspaceInput {
    pub(crate) path: String,
    pub(crate) label: Option<String>,
    pub(crate) model: Option<String>,
    pub(crate) model_reasoning_effort: Option<String>,
    pub(crate) sandbox_mode: Option<String>,
    pub(crate) approval_policy: Option<String>,
    pub(crate) agents_md: Option<String>,
}

fn validate_project_dir(raw: &str) -> Result<PathBuf> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CodexxError::Config("项目路径不能为空".into()));
    }
    let path = PathBuf::from(trimmed);
    if !path.is_absolute() {
        return Err(CodexxError::Config("请选择完整的本地绝对路径".into()));
    }
    let meta = fs::symlink_metadata(&path)
        .map_err(|_| CodexxError::Config("项目目录不存在或无法访问".into()))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(CodexxError::Config("项目路径必须是一个普通本地文件夹".into()));
    }
    Ok(fs::canonicalize(&path).unwrap_or(path))
}

fn project_config_path(project_dir: &Path) -> PathBuf {
    project_dir.join(".codex").join("config.toml")
}

fn project_agents_path(project_dir: &Path) -> PathBuf {
    project_dir.join("AGENTS.md")
}

fn default_label_for_path(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Workspace")
        .to_owned()
}

fn read_project_doc(project_dir: &Path) -> DocumentMut {
    let cfg = project_config_path(project_dir);
    let text = read_to_string_if_exists(&cfg).unwrap_or_default();
    parse_toml_document(&cfg, &text).unwrap_or_default()
}

fn doc_string(doc: &DocumentMut, key: &str) -> Option<String> {
    doc.get(key)
        .and_then(Item::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

pub(crate) fn list_project_workspaces_inner() -> Result<Vec<ProjectWorkspaceSummary>> {
    let conn = crate::app_db::open()?;
    let mut stmt = conn
        .prepare("SELECT path, label, updated_at FROM project_workspaces ORDER BY updated_at DESC, label ASC")
        .map_err(|e| CodexxError::Database(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| CodexxError::Database(e.to_string()))?;

    let mut result = Vec::new();
    for row in rows {
        let (path_str, label, updated_at) = row.map_err(|e| CodexxError::Database(e.to_string()))?;
        let dir = PathBuf::from(&path_str);
        let exists = dir.is_dir();
        let cfg_path = project_config_path(&dir);
        let agents_path = project_agents_path(&dir);
        let has_codex_config = exists && cfg_path.is_file();
        let has_agents_md = exists && agents_path.is_file();
        let doc = if has_codex_config {
            read_project_doc(&dir)
        } else {
            DocumentMut::new()
        };
        result.push(ProjectWorkspaceSummary {
            path: path_str,
            label,
            exists,
            has_codex_config,
            has_agents_md,
            model: doc_string(&doc, "model"),
            sandbox_mode: doc_string(&doc, "sandbox_mode"),
            approval_policy: doc_string(&doc, "approval_policy"),
            updated_at,
        });
    }
    Ok(result)
}

pub(crate) fn get_project_workspace_detail_inner(path: String) -> Result<ProjectWorkspaceDetail> {
    let dir = validate_project_dir(&path)?;
    let path_str = dir.display().to_string();
    let conn = crate::app_db::open()?;
    let label: String = conn
        .query_row(
            "SELECT label FROM project_workspaces WHERE path = ?1",
            [&path_str],
            |row| row.get(0),
        )
        .unwrap_or_else(|_| default_label_for_path(&dir));
    let cfg_path = project_config_path(&dir);
    let agents_path = project_agents_path(&dir);
    let doc = read_project_doc(&dir);
    let agents_md = read_to_string_if_exists(&agents_path).unwrap_or_default();

    Ok(ProjectWorkspaceDetail {
        path: path_str,
        label,
        exists: true,
        config_path: cfg_path.display().to_string(),
        agents_path: agents_path.display().to_string(),
        model: doc_string(&doc, "model").unwrap_or_default(),
        model_reasoning_effort: doc_string(&doc, "model_reasoning_effort").unwrap_or_default(),
        sandbox_mode: doc_string(&doc, "sandbox_mode").unwrap_or_default(),
        approval_policy: doc_string(&doc, "approval_policy").unwrap_or_default(),
        agents_md,
    })
}

pub(crate) fn add_project_workspace_inner(
    path: String,
    label: Option<String>,
) -> Result<ProjectWorkspaceDetail> {
    let dir = validate_project_dir(&path)?;
    let path_str = dir.display().to_string();
    let final_label = label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| default_label_for_path(&dir));
    let now = now_rfc3339();
    let conn = crate::app_db::open()?;
    conn.execute(
        "INSERT INTO project_workspaces (path, label, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(path) DO UPDATE SET label = excluded.label, updated_at = excluded.updated_at",
        params![path_str, final_label, now],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;
    get_project_workspace_detail_inner(path_str)
}

pub(crate) fn remove_project_workspace_inner(path: String) -> Result<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let conn = crate::app_db::open()?;
    conn.execute("DELETE FROM project_workspaces WHERE path = ?1", [trimmed])
        .map_err(|e| CodexxError::Database(e.to_string()))?;
    Ok(())
}

pub(crate) fn save_project_workspace_config_inner(
    input: SaveProjectWorkspaceInput,
) -> Result<ProjectWorkspaceDetail> {
    let dir = validate_project_dir(&input.path)?;
    let path_str = dir.display().to_string();

    if let Some(mode) = input
        .sandbox_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !matches!(mode, "read-only" | "workspace-write" | "danger-full-access") {
            return Err(CodexxError::Config("沙盒模式值无效".into()));
        }
    }
    if let Some(policy) = input
        .approval_policy
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !matches!(policy, "untrusted" | "on-failure" | "on-request" | "never") {
            return Err(CodexxError::Config("审批策略值无效".into()));
        }
    }
    if let Some(effort) = input
        .model_reasoning_effort
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !matches!(effort, "minimal" | "low" | "medium" | "high" | "xhigh") {
            return Err(CodexxError::Config("推理强度值无效".into()));
        }
    }

    let cfg_path = project_config_path(&dir);
    let agents_path = project_agents_path(&dir);

    let set_or_remove = |doc: &mut DocumentMut, key: &str, raw: Option<&str>| {
        if let Some(v) = raw.map(str::trim).filter(|s| !s.is_empty()) {
            doc[key] = value(v);
        } else {
            doc.as_table_mut().remove(key);
        }
    };

    let has_any_override = [
        input.model.as_deref(),
        input.model_reasoning_effort.as_deref(),
        input.sandbox_mode.as_deref(),
        input.approval_policy.as_deref(),
    ]
    .iter()
    .any(|v| v.map(str::trim).is_some_and(|s| !s.is_empty()));

    if has_any_override || cfg_path.exists() {
        let dot_codex = dir.join(".codex");
        if let Ok(meta) = fs::symlink_metadata(&dot_codex) {
            if meta.file_type().is_symlink() {
                return Err(CodexxError::Config("项目 .codex 是符号链接，拒绝写入".into()));
            }
        }
        ensure_directory(&dot_codex)?;
        let before = read_file_snapshot(&cfg_path)?;
        let existing = text_from_snapshot(&cfg_path, before.as_deref())?;
        let mut doc = parse_toml_document(&cfg_path, &existing)?;
        set_or_remove(&mut doc, "model", input.model.as_deref());
        set_or_remove(
            &mut doc,
            "model_reasoning_effort",
            input.model_reasoning_effort.as_deref(),
        );
        set_or_remove(&mut doc, "sandbox_mode", input.sandbox_mode.as_deref());
        set_or_remove(&mut doc, "approval_policy", input.approval_policy.as_deref());
        let rendered = doc.to_string();
        let next = (!rendered.trim().is_empty()).then(|| rendered.into_bytes());
        apply_file_change(&cfg_path, before, next)?;
    }

    if let Some(agents_md) = input.agents_md.as_deref() {
        if let Ok(meta) = fs::symlink_metadata(&agents_path) {
            if meta.file_type().is_symlink() {
                return Err(CodexxError::Config("项目 AGENTS.md 是符号链接，拒绝写入".into()));
            }
        }
        let before = read_file_snapshot(&agents_path)?;
        let trimmed = agents_md.trim();
        let next = if trimmed.is_empty() {
            None
        } else {
            Some(format!("{trimmed}\n").into_bytes())
        };
        if before.is_some() || next.is_some() {
            apply_file_change(&agents_path, before, next)?;
        }
    }

    let now = now_rfc3339();
    let label = input
        .label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| default_label_for_path(&dir));
    let conn = crate::app_db::open()?;
    conn.execute(
        "INSERT INTO project_workspaces (path, label, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
         ON CONFLICT(path) DO UPDATE SET label = excluded.label, updated_at = excluded.updated_at",
        params![path_str, label, now],
    )
    .map_err(|e| CodexxError::Database(e.to_string()))?;

    get_project_workspace_detail_inner(path_str)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::file_io::write_text;

    #[test]
    fn project_workspace_crud_and_scoped_config_preserve_existing_keys() {
        let _guard = crate::app_db::test_db_guard();
        let project = std::env::temp_dir().join(format!(
            "codex-x-project-ws-test-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&project);
        ensure_directory(&project.join(".codex")).unwrap();
        write_text(
            &project.join(".codex").join("config.toml"),
            "# project comment\n[features]\nweb_search = true\n",
        )
        .unwrap();

        let added = add_project_workspace_inner(
            project.display().to_string(),
            Some("My App".into()),
        )
        .expect("add workspace");
        assert_eq!(added.label, "My App");

        let saved = save_project_workspace_config_inner(SaveProjectWorkspaceInput {
            path: added.path.clone(),
            label: Some("My App".into()),
            model: Some("gpt-5.4".into()),
            model_reasoning_effort: Some("high".into()),
            sandbox_mode: Some("workspace-write".into()),
            approval_policy: Some("on-request".into()),
            agents_md: Some("# Project Rules\nAlways run tests.".into()),
        })
        .expect("save workspace config");
        assert_eq!(saved.model, "gpt-5.4");
        assert_eq!(saved.sandbox_mode, "workspace-write");
        assert!(saved.agents_md.contains("Always run tests."));

        let raw_toml = fs::read_to_string(project.join(".codex").join("config.toml")).unwrap();
        assert!(raw_toml.contains("# project comment"));
        assert!(raw_toml.contains("web_search = true"));

        // Removing from Codex-X list MUST NOT delete files inside the project!
        remove_project_workspace_inner(added.path.clone()).expect("remove workspace");
        assert!(project.join(".codex").join("config.toml").is_file());
        assert!(project.join("AGENTS.md").is_file());

        let _ = fs::remove_dir_all(&project);
    }
}
