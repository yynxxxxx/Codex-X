use super::build_skills_mcp_state_inner;
use super::types::{CcSwitchSkillMeta, ManagedSkill, SkillsMcpActionResult, SkillsMcpState};
use crate::ccswitch::default_ccswitch_db_path;
use crate::error::{CodexxError, Result};
use crate::file_io::{ensure_directory, io_err, read_to_string_if_exists};
use crate::paths::app_home;
use crate::{now_rfc3339, open_db, resolve_codex_dir};
use rusqlite::{params, Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Cursor, Read};
use std::path::{Path, PathBuf};

pub(super) fn codex_skills_dir(codex_dir: &Path) -> PathBuf {
    codex_dir.join("skills")
}

pub(super) fn disabled_skills_dir() -> Result<PathBuf> {
    Ok(app_home()?.join("disabled-skills"))
}

pub(super) fn sanitize_dir_name(input: &str, fallback: &str) -> String {
    let raw = input.trim().trim_matches('/').trim_matches('\\');
    let base = if raw.is_empty() { fallback } else { raw };
    let mut out = String::new();
    let mut last_dash = false;
    for ch in base.to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    let out = out.trim_matches('-');
    if out.is_empty() {
        fallback.to_string()
    } else {
        out.to_string()
    }
}

pub(super) fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<()> {
    ensure_directory(dst)?;
    for entry in fs::read_dir(src).map_err(|e| io_err(src, e))? {
        let entry = entry.map_err(|e| io_err(src, e))?;
        let path = entry.path();
        let file_name = entry.file_name();
        let target = dst.join(file_name);
        let meta = fs::symlink_metadata(&path).map_err(|e| io_err(&path, e))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            copy_dir_recursive(&path, &target)?;
        } else if meta.is_file() {
            if let Some(parent) = target.parent() {
                ensure_directory(parent)?;
            }
            fs::copy(&path, &target).map_err(|e| io_err(&target, e))?;
        }
    }
    Ok(())
}

fn compute_dir_hash(dir: &Path) -> Result<String> {
    use sha2::{Digest, Sha256};
    fn collect(base: &Path, current: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
        for entry in fs::read_dir(current).map_err(|e| io_err(current, e))? {
            let entry = entry.map_err(|e| io_err(current, e))?;
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let meta = fs::symlink_metadata(&path).map_err(|e| io_err(&path, e))?;
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_dir() {
                collect(base, &path, out)?;
            } else if meta.is_file() {
                out.push(path);
            }
        }
        let _ = base;
        Ok(())
    }
    let mut files = Vec::new();
    collect(dir, dir, &mut files)?;
    files.sort();
    let mut hasher = Sha256::new();
    for path in files {
        let rel = path
            .strip_prefix(dir)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        hasher.update(rel.as_bytes());
        hasher.update(b"\0");
        let mut file = fs::File::open(&path).map_err(|e| io_err(&path, e))?;
        let mut buffer = [0u8; 64 * 1024];
        loop {
            let size = file.read(&mut buffer).map_err(|e| io_err(&path, e))?;
            if size == 0 {
                break;
            }
            hasher.update(&buffer[..size]);
        }
        hasher.update(b"\0");
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn clean_skill_metadata_value(value: &str) -> String {
    value
        .trim()
        .trim_matches('`')
        .trim_matches('"')
        .trim_matches('\'')
        .trim()
        .to_string()
}

pub(crate) fn read_skill_metadata(skill_dir: &Path, fallback: &str) -> (String, Option<String>) {
    let skill_md = skill_dir.join("SKILL.md");
    let text = read_to_string_if_exists(&skill_md).unwrap_or_default();
    let mut frontmatter_name: Option<String> = None;
    let mut frontmatter_desc: Option<String> = None;
    let mut heading_title: Option<String> = None;
    let mut body_desc: Option<String> = None;
    let mut in_frontmatter = false;
    let mut frontmatter_seen = false;
    let mut collecting_desc = false;
    let mut desc_lines: Vec<String> = Vec::new();

    for (index, raw_line) in text.lines().enumerate() {
        let trimmed = raw_line.trim();
        if index == 0 && trimmed == "---" {
            in_frontmatter = true;
            frontmatter_seen = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" {
                in_frontmatter = false;
                collecting_desc = false;
                continue;
            }
            if collecting_desc {
                let indented = raw_line.starts_with(' ') || raw_line.starts_with('\t');
                if indented || trimmed.is_empty() {
                    if !trimmed.is_empty() {
                        desc_lines.push(trimmed.to_string());
                    }
                    continue;
                }
                collecting_desc = false;
            }
            if let Some((key, value)) = trimmed.split_once(':') {
                let key = key.trim().to_ascii_lowercase();
                let raw_val = value.trim();
                let value = clean_skill_metadata_value(value);
                if key == "name" && frontmatter_name.is_none() && !value.is_empty() {
                    frontmatter_name = Some(value);
                } else if key == "description"
                    && frontmatter_desc.is_none()
                    && desc_lines.is_empty()
                {
                    if raw_val.is_empty()
                        || matches!(raw_val, ">" | ">-" | ">+" | "|" | "|-" | "|+")
                    {
                        collecting_desc = true;
                    } else if !value.is_empty() {
                        frontmatter_desc = Some(value);
                    }
                }
            }
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        if heading_title.is_none() && trimmed.starts_with('#') {
            heading_title = Some(trimmed.trim_start_matches('#').trim().to_string());
            continue;
        }
        if body_desc.is_none()
            && !trimmed.starts_with('#')
            && !trimmed.starts_with("---")
            && !frontmatter_seen
        {
            body_desc = Some(clean_skill_metadata_value(trimmed));
            break;
        }
    }

    if frontmatter_desc.is_none() && !desc_lines.is_empty() {
        frontmatter_desc = Some(desc_lines.join(" "));
    }

    let title = frontmatter_name
        .or(heading_title)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback.to_string());
    let desc = frontmatter_desc.or(body_desc).filter(|s| !s.is_empty());
    (title, desc)
}

pub(crate) fn normalize_legacy_zip_skill_dirs(base: &Path) -> Result<()> {
    if !base.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(base).map_err(|e| io_err(base, e))? {
        let entry = entry.map_err(|e| io_err(base, e))?;
        let path = entry.path();
        if !path.is_dir() || !path.join("SKILL.md").is_file() {
            continue;
        }
        let directory = entry.file_name().to_string_lossy().to_string();
        if !directory.starts_with("skill-zip-") {
            continue;
        }
        let (name, _) = read_skill_metadata(&path, &directory);
        let dst_name = sanitize_dir_name(&name, "skill");
        if dst_name == directory || dst_name.starts_with("skill-zip-") {
            continue;
        }
        let dst = base.join(dst_name);
        if dst.exists() {
            continue;
        }
        fs::rename(&path, &dst).map_err(|e| io_err(&dst, e))?;
    }
    Ok(())
}

fn save_managed_skill_on_connection(conn: &Connection, skill: &ManagedSkill) -> Result<()> {
    conn.execute(
        "INSERT INTO managed_skills (id, name, description, directory, source_path, content_hash, enabled, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           directory = excluded.directory,
           source_path = excluded.source_path,
           content_hash = excluded.content_hash,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at",
        params![
            skill.id,
            skill.name,
            skill.description,
            skill.directory,
            skill.path,
            skill.content_hash,
            skill.enabled,
            now_rfc3339()
        ],
    ).map_err(|e| CodexxError::Database(e.to_string()))?;
    Ok(())
}

pub(super) fn scan_skill_dir(
    base: &Path,
    enabled: bool,
    source: &str,
    out: &mut Vec<ManagedSkill>,
    seen: &mut HashSet<String>,
) -> Result<()> {
    if !base.exists() {
        return Ok(());
    }
    for entry in fs::read_dir(base).map_err(|e| io_err(base, e))? {
        let entry = entry.map_err(|e| io_err(base, e))?;
        let path = entry.path();
        if !path.is_dir() || !path.join("SKILL.md").is_file() {
            continue;
        }
        let directory = entry.file_name().to_string_lossy().to_string();
        let id = sanitize_dir_name(&directory, "skill");
        if seen.contains(&id) {
            continue;
        }
        let (name, description) = read_skill_metadata(&path, &directory);
        let hash = compute_dir_hash(&path).ok();
        out.push(ManagedSkill {
            id: id.clone(),
            name,
            description,
            note: None,
            directory,
            enabled,
            source: source.to_string(),
            path: path.display().to_string(),
            content_hash: hash,
            update_status: "未检查".to_string(),
        });
        seen.insert(id);
    }
    Ok(())
}

pub(crate) fn sort_managed_skills(skills: &mut [ManagedSkill]) {
    skills.sort_by(|a, b| {
        a.name
            .to_ascii_lowercase()
            .cmp(&b.name.to_ascii_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
}

fn move_dir_replace(src: &Path, dst: &Path) -> Result<()> {
    if !src.exists() {
        return Ok(());
    }
    if dst.exists() {
        fs::remove_dir_all(dst).map_err(|e| io_err(dst, e))?;
    }
    fs::rename(src, dst)
        .or_else(|_| {
            copy_dir_recursive(src, dst).map(|_| {
                let _ = fs::remove_dir_all(src);
            })
        })
        .map_err(|e| {
            CodexxError::Config(format!(
                "移动目录失败 {} -> {}: {e}",
                src.display(),
                dst.display()
            ))
        })
}

pub(crate) fn toggle_codex_skill_inner(
    config_dir: Option<String>,
    id: String,
    enabled: bool,
) -> Result<SkillsMcpState> {
    let codex_dir = resolve_codex_dir(config_dir.clone())?;
    let skills_dir = codex_skills_dir(&codex_dir);
    let disabled_dir = disabled_skills_dir()?;
    ensure_directory(&skills_dir)?;
    ensure_directory(&disabled_dir)?;
    let current_state = build_skills_mcp_state_inner(config_dir.clone())?;
    let name = current_state
        .skills
        .iter()
        .find(|skill| skill.id == id)
        .map(|skill| skill.directory.clone())
        .unwrap_or_else(|| sanitize_dir_name(&id, "skill"));
    let enabled_path = skills_dir.join(&name);
    let disabled_path = disabled_dir.join(&name);
    if enabled {
        if disabled_path.exists() {
            move_dir_replace(&disabled_path, &enabled_path)
                .map_err(|e| CodexxError::Config(format!("启用 Skill 失败: {e}")))?;
        }
    } else if enabled_path.exists() {
        move_dir_replace(&enabled_path, &disabled_path)
            .map_err(|e| CodexxError::Config(format!("禁用 Skill 失败: {e}")))?;
    }
    build_skills_mcp_state_inner(config_dir)
}

pub(crate) fn install_skill_zip_inner(
    config_dir: Option<String>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<SkillsMcpActionResult> {
    super::archive::install_archive_reader(config_dir, file_name, Cursor::new(bytes))
}

fn ccswitch_skill_meta_by_directory() -> Result<HashMap<String, CcSwitchSkillMeta>> {
    let db = default_ccswitch_db_path()?;
    if !db.exists() {
        return Ok(HashMap::new());
    }
    let conn = Connection::open_with_flags(
        &db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| {
        CodexxError::Database(format!(
            "打开 cc-switch Skills 数据库失败 {}: {e}",
            db.display()
        ))
    })?;
    let mut stmt = match conn.prepare(
        "SELECT directory, repo_owner, repo_name, repo_branch, content_hash FROM skills
         WHERE repo_owner IS NOT NULL AND repo_name IS NOT NULL",
    ) {
        Ok(stmt) => stmt,
        Err(rusqlite::Error::SqliteFailure(_, Some(message)))
            if message.to_lowercase().contains("no such table") =>
        {
            return Ok(HashMap::new());
        }
        Err(e) => return Err(CodexxError::Database(e.to_string())),
    };
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(|e| CodexxError::Database(e.to_string()))?;

    let mut out = HashMap::new();
    for row in rows {
        let (directory, owner, repo, branch, content_hash) =
            row.map_err(|e| CodexxError::Database(e.to_string()))?;
        let (Some(repo_owner), Some(repo_name)) = (owner, repo) else {
            continue;
        };
        out.insert(
            directory.to_ascii_lowercase(),
            CcSwitchSkillMeta {
                repo_owner,
                repo_name,
                repo_branch: branch.unwrap_or_else(|| "main".to_string()),
                content_hash,
            },
        );
    }
    Ok(out)
}

fn valid_github_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn valid_github_branch(branch: &str) -> bool {
    !branch.is_empty()
        && !branch.starts_with('/')
        && !branch.ends_with('/')
        && !branch.contains("..")
        && !branch.contains('\\')
        && branch.split('/').all(|segment| {
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && segment
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
}

fn download_repo_skill_hashes(
    owner: &str,
    repo: &str,
    branch: &str,
) -> std::result::Result<HashMap<String, String>, String> {
    use sha2::{Digest, Sha256};
    const MAX_ZIP_BYTES: u64 = 100 * 1024 * 1024;
    const MAX_ENTRIES: usize = 8192;
    const MAX_UNCOMPRESSED_BYTES: u64 = 256 * 1024 * 1024;
    if !valid_github_segment(owner)
        || !valid_github_segment(repo)
        || !valid_github_branch(branch)
    {
        return Err("无效的 GitHub 仓库或分支名称".to_string());
    }
    let encoded_branch = branch
        .split('/')
        .map(|part| {
            percent_encoding::utf8_percent_encode(part, percent_encoding::NON_ALPHANUMERIC)
                .to_string()
        })
        .collect::<Vec<_>>()
        .join("/");
    let url = format!("https://github.com/{owner}/{repo}/archive/refs/heads/{encoded_branch}.zip");
    crate::remote::ensure_crypto_provider();
    let policy = crate::network_proxy::effective_global_proxy();
    let builder = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(18))
        .user_agent("Codex-X");
    let client = crate::network_proxy::apply_blocking_proxy(builder, &policy, Some(&url))
        .map_err(|_| "网络客户端初始化失败".to_string())?
        .build()
        .map_err(|_| "网络客户端初始化失败".to_string())?;
    let mut response = client
        .get(&url)
        .send()
        .map_err(|_| format!("下载 {owner}/{repo}@{branch} 失败"))?;
    if !response.status().is_success() {
        return Err(format!(
            "下载 {owner}/{repo}@{branch} 失败（HTTP {}）",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_ZIP_BYTES)
    {
        return Err(format!("{owner}/{repo}@{branch} ZIP 超过 100MB"));
    }
    let mut bytes = Vec::new();
    response
        .by_ref()
        .take(MAX_ZIP_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取 {owner}/{repo}@{branch} ZIP 失败: {e}"))?;
    if bytes.len() as u64 > MAX_ZIP_BYTES {
        return Err(format!("{owner}/{repo}@{branch} ZIP 超过 100MB"));
    }

    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("解析 {owner}/{repo}@{branch} ZIP 失败: {e}"))?;
    if archive.len() > MAX_ENTRIES {
        return Err(format!("{owner}/{repo}@{branch} ZIP 条目数超过上限"));
    }
    let mut entries = Vec::<(String, usize)>::new();
    let mut prefixes = HashMap::<String, String>::new();
    for i in 0..archive.len() {
        let file = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败: {e}"))?;
        if file.is_dir() {
            continue;
        }
        let Some(path) = file.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let normalized = path.to_string_lossy().replace('\\', "/");
        if normalized
            .split('/')
            .any(|part| part.starts_with('.') && part != ".")
        {
            continue;
        }
        if normalized.ends_with("/SKILL.md") {
            if let Some(prefix) = normalized.strip_suffix("/SKILL.md") {
                if let Some(name) = prefix.rsplit('/').next() {
                    prefixes.insert(name.to_ascii_lowercase(), prefix.to_string());
                }
            }
        }
        entries.push((normalized, i));
    }

    let mut total_uncompressed: u64 = 0;
    let mut buffer = [0u8; 64 * 1024];
    let mut hashes = HashMap::new();
    for (skill_name, prefix) in prefixes {
        let prefix_with_slash = format!("{prefix}/");
        let mut scoped = entries
            .iter()
            .filter_map(|(path, idx)| {
                path.strip_prefix(&prefix_with_slash)
                    .map(|rel| (rel.to_string(), *idx))
            })
            .collect::<Vec<_>>();
        scoped.sort_by(|a, b| a.0.cmp(&b.0));
        let mut hasher = Sha256::new();
        for (rel, idx) in scoped {
            let mut file = archive
                .by_index(idx)
                .map_err(|e| format!("读取 ZIP 文件失败: {e}"))?;
            hasher.update(rel.as_bytes());
            hasher.update(b"\0");
            loop {
                let n = file
                    .read(&mut buffer)
                    .map_err(|e| format!("读取 ZIP 文件失败: {e}"))?;
                if n == 0 {
                    break;
                }
                total_uncompressed = total_uncompressed.saturating_add(n as u64);
                if total_uncompressed > MAX_UNCOMPRESSED_BYTES {
                    return Err(format!("{owner}/{repo}@{branch} ZIP 解压大小超过 256MB"));
                }
                hasher.update(&buffer[..n]);
            }
            hasher.update(b"\0");
        }
        hashes.insert(skill_name, format!("{:x}", hasher.finalize()));
    }
    Ok(hashes)
}

pub(crate) fn check_skill_updates_inner(config_dir: Option<String>) -> Result<SkillsMcpState> {
    let mut next = build_skills_mcp_state_inner(config_dir)?;
    let conn = open_db()?;
    let ccswitch_meta = ccswitch_skill_meta_by_directory().unwrap_or_default();
    let mut remote_hash_cache = HashMap::<
        (String, String, String),
        std::result::Result<HashMap<String, String>, String>,
    >::new();
    for skill in &mut next.skills {
        let old: Option<String> = conn
            .query_row(
                "SELECT content_hash FROM managed_skills WHERE id = ?1",
                [&skill.id],
                |row| row.get(0),
            )
            .ok();
        let local_status = match (&old, &skill.content_hash) {
            (Some(a), Some(b)) if a != b => "本地有变化".to_string(),
            (Some(_), Some(_)) => "已是最新".to_string(),
            _ => "已记录".to_string(),
        };
        let db_repo_meta: Option<(String, String, String)> = conn
            .query_row(
                "SELECT repo_owner, repo_name, repo_branch FROM managed_skills WHERE id = ?1",
                [&skill.id],
                |row| {
                    let owner: Option<String> = row.get(0)?;
                    let name: Option<String> = row.get(1)?;
                    let branch: Option<String> = row.get(2)?;
                    Ok((owner, name, branch))
                },
            )
            .ok()
            .and_then(|(owner, name, branch)| {
                let owner = owner?.trim().to_owned();
                let name = name?.trim().to_owned();
                let branch = branch
                    .map(|b| b.trim().to_owned())
                    .filter(|b| !b.is_empty())
                    .unwrap_or_else(|| "main".to_owned());
                (!owner.is_empty() && !name.is_empty()).then_some((owner, name, branch))
            });
        let cc_meta = ccswitch_meta.get(&skill.directory.to_ascii_lowercase());
        let repo_key = db_repo_meta.or_else(|| {
            cc_meta.map(|m| {
                (
                    m.repo_owner.clone(),
                    m.repo_name.clone(),
                    m.repo_branch.clone(),
                )
            })
        });
        skill.update_status = if let Some(key) = repo_key {
            let remote = remote_hash_cache
                .entry(key.clone())
                .or_insert_with(|| download_repo_skill_hashes(&key.0, &key.1, &key.2));
            match remote {
                Ok(remote_hashes) => {
                    let remote_hash = remote_hashes.get(&skill.directory.to_ascii_lowercase());
                    let local_hash = skill
                        .content_hash
                        .as_ref()
                        .or_else(|| cc_meta.and_then(|m| m.content_hash.as_ref()));
                    match (local_hash, remote_hash) {
                        (Some(local), Some(remote)) if local != remote => "有新版本".to_string(),
                        (Some(_), Some(_)) => "已是最新".to_string(),
                        (_, Some(_)) => "已记录远程".to_string(),
                        _ => "未找到远程目录".to_string(),
                    }
                }
                Err(e) => format!("远程检查失败：{e}"),
            }
        } else {
            local_status
        };
        save_managed_skill_on_connection(&conn, skill)?;
    }
    Ok(next)
}
