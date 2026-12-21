use super::skills::{codex_skills_dir, read_skill_metadata, sanitize_dir_name};
use super::{build_skills_mcp_state_inner, SkillsMcpActionResult};
use crate::error::{CodexxError, Result};
use crate::file_io::ensure_directory;
use crate::{now_rfc3339, open_db, resolve_codex_dir};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::{Cursor, Read};
use std::path::PathBuf;
use std::time::{Duration, Instant};

const MAX_SCAN_ZIP_BYTES: u64 = 25 * 1024 * 1024;
const MAX_DISCOVERY_ZIP_BYTES: u64 = 50 * 1024 * 1024;
const MAX_DISCOVERY_UNCOMPRESSED_BYTES: u64 = 128 * 1024 * 1024;
const MAX_DISCOVERY_FILES: usize = 2_000;
const MAX_TREE_JSON_BYTES: u64 = 4 * 1024 * 1024;
const MAX_TREE_SNIPPETS: usize = 30;
const MAX_SKILL_MD_SNIPPET_BYTES: u64 = 16 * 1024;
const MAX_RAW_SINGLE_FILE_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OnlineSkillEntry {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) repo_owner: String,
    pub(crate) repo_name: String,
    pub(crate) repo_branch: String,
    pub(crate) subpath: String,
    pub(crate) directory: String,
    pub(crate) source_url: String,
    pub(crate) category: String,
    pub(crate) repo_stars: Option<u64>,
    pub(crate) installed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OnlineSkillRepoPreset {
    pub(crate) owner: String,
    pub(crate) repo: String,
    pub(crate) branch: String,
    pub(crate) title: String,
    pub(crate) description: String,
    pub(crate) html_url: String,
    pub(crate) stars: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OnlineSkillsCatalog {
    pub(crate) featured_repos: Vec<OnlineSkillRepoPreset>,
    pub(crate) search_repos: Vec<OnlineSkillRepoPreset>,
    pub(crate) skills: Vec<OnlineSkillEntry>,
    pub(crate) notice: Option<String>,
}

fn featured_repos() -> Vec<OnlineSkillRepoPreset> {
    vec![
        OnlineSkillRepoPreset {
            owner: "openai".into(),
            repo: "skills".into(),
            branch: "main".into(),
            title: "OpenAI Official Skills".into(),
            description: "OpenAI 官方精选的 Codex Skills 技能合集".into(),
            html_url: "https://github.com/openai/skills".into(),
            stars: None,
        },
        OnlineSkillRepoPreset {
            owner: "anthropics".into(),
            repo: "skills".into(),
            branch: "main".into(),
            title: "Anthropic Agent Skills".into(),
            description: "文档处理、前端设计、代码工程与 MCP 开发的官方标杆 Skills".into(),
            html_url: "https://github.com/anthropics/skills".into(),
            stars: None,
        },
        OnlineSkillRepoPreset {
            owner: "vercel-labs".into(),
            repo: "agent-skills".into(),
            branch: "main".into(),
            title: "Vercel Agent Skills".into(),
            description: "React、Next.js 性能与 Web 设计最佳实践 Skills".into(),
            html_url: "https://github.com/vercel-labs/agent-skills".into(),
            stars: None,
        },
        OnlineSkillRepoPreset {
            owner: "cloudflare".into(),
            repo: "skills".into(),
            branch: "main".into(),
            title: "Cloudflare Skills".into(),
            description: "Workers、Durable Objects、Agents SDK 与边缘部署 Skills".into(),
            html_url: "https://github.com/cloudflare/skills".into(),
            stars: None,
        },
    ]
}

fn curated_skills() -> Vec<OnlineSkillEntry> {
    let entries = [
        ("openai", "skills", "main", "skills/.curated/gh-fix-ci", "gh-fix-ci", "GitHub CI 排障助手", "自动读取 GitHub Actions 失败日志、定位报错并给出最小修复方案。", "Engineering"),
        ("openai", "skills", "main", "skills/.curated/security-best-practices", "security-best-practices", "代码安全审计", "扫描常见 Web/后端安全隐患，输出可执行的加固建议。", "Security"),
        ("openai", "skills", "main", "skills/.curated/playwright", "playwright", "Playwright 浏览器自动化", "使用 Playwright 进行端到端页面验证、截图与交互调试。", "Testing"),
        ("anthropics", "skills", "main", "skills/frontend-design", "frontend-design", "高质感前端界面设计", "避免千篇一律的 AI 模板感，打造高完成度、细节丰富的 Web UI。", "Design"),
        ("anthropics", "skills", "main", "skills/mcp-builder", "mcp-builder", "MCP Server 构建指南", "按最佳实践设计与开发高质量 TypeScript / Python MCP 服务器。", "Engineering"),
        ("anthropics", "skills", "main", "skills/pdf", "pdf", "PDF 文档解析与生成", "提取 PDF 文本/表格、合并拆分以及生成结构化 PDF 文档。", "Docs"),
        ("anthropics", "skills", "main", "skills/docx", "docx", "Word 文档处理", "创建、编辑与审阅标准 .docx 文档，保持排版与批注完整。", "Docs"),
        ("vercel-labs", "agent-skills", "main", "skills/react-best-practices", "react-best-practices", "React / Next.js 性能优化", "Vercel 官方维护的 React 渲染与包体积性能优化规则库。", "Frontend"),
        ("vercel-labs", "agent-skills", "main", "skills/web-design-guidelines", "web-design-guidelines", "Web 设计与无障碍审查", "检查界面对比度、键盘可达性、表单体验与响应式布局。", "Design"),
        ("cloudflare", "skills", "main", "skills/workers-best-practices", "workers-best-practices", "Cloudflare Workers 最佳实践", "生产级 Workers 路由、存储绑定与边缘部署规范。", "Cloud"),
    ];
    entries
        .into_iter()
        .map(|(owner, repo, branch, subpath, dir, name, desc, cat)| OnlineSkillEntry {
            id: format!("{owner}/{repo}:{subpath}"),
            name: name.into(),
            description: desc.into(),
            repo_owner: owner.into(),
            repo_name: repo.into(),
            repo_branch: branch.into(),
            subpath: subpath.into(),
            directory: dir.into(),
            source_url: format!("https://github.com/{owner}/{repo}/tree/{branch}/{subpath}"),
            category: cat.into(),
            repo_stars: None,
            installed: false,
        })
        .collect()
}

fn validate_repo_token(raw: &str, label: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 100
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || trimmed == "."
        || trimmed == ".."
    {
        return Err(CodexxError::Config(format!("{label}格式无效")));
    }
    Ok(trimmed.to_owned())
}

fn parse_repo_spec(raw: &str) -> Result<(String, String, Option<String>)> {
    let trimmed = raw
        .trim()
        .trim_start_matches("https://github.com/")
        .trim_start_matches("http://github.com/")
        .trim_start_matches("github.com/")
        .trim_end_matches('/')
        .trim_end_matches(".git");
    let (repo_part, branch) = match trimmed.split_once('@') {
        Some((r, b)) => (r, Some(validate_repo_token(b, "分支名")?)),
        None => (trimmed, None),
    };
    let mut segments = repo_part.split('/').filter(|s| !s.is_empty());
    let owner = validate_repo_token(
        segments
            .next()
            .ok_or_else(|| CodexxError::Config("请输入 owner/repo 格式的 GitHub 仓库地址".into()))?,
        "仓库所有者",
    )?;
    let repo = validate_repo_token(
        segments
            .next()
            .ok_or_else(|| CodexxError::Config("请输入 owner/repo 格式的 GitHub 仓库地址".into()))?,
        "仓库名称",
    )?;
    Ok((owner, repo, branch))
}

fn discovery_http_client(timeout_secs: u64) -> Result<reqwest::blocking::Client> {
    crate::remote::ensure_crypto_provider();
    let policy = crate::network_proxy::effective_global_proxy();
    let builder = reqwest::blocking::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent("Codex-X");
    crate::network_proxy::apply_blocking_proxy(builder, &policy, None)?
        .build()
        .map_err(|_| CodexxError::Config("网络客户端初始化失败".into()))
}

fn read_bounded_bytes(
    mut response: reqwest::blocking::Response,
    max_bytes: u64,
    deadline: Instant,
    too_large_msg: &str,
    timeout_msg: &str,
    read_err_prefix: &str,
) -> Result<Vec<u8>> {
    if response.content_length().is_some_and(|len| len > max_bytes) {
        return Err(CodexxError::Config(too_large_msg.to_owned()));
    }
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        if Instant::now() > deadline {
            return Err(CodexxError::Config(timeout_msg.to_owned()));
        }
        let n = response.read(&mut chunk).map_err(|err| {
            if err.kind() == std::io::ErrorKind::TimedOut {
                CodexxError::Config(timeout_msg.to_owned())
            } else {
                CodexxError::Config(format!("{read_err_prefix}：{err}"))
            }
        })?;
        if n == 0 {
            break;
        }
        if (bytes.len() as u64).saturating_add(n as u64) > max_bytes {
            return Err(CodexxError::Config(too_large_msg.to_owned()));
        }
        bytes.extend_from_slice(&chunk[..n]);
    }
    Ok(bytes)
}

const GITHUB_PATH_SEGMENT: &percent_encoding::AsciiSet = &percent_encoding::CONTROLS
    .add(b' ')
    .add(b'"')
    .add(b'#')
    .add(b'%')
    .add(b'<')
    .add(b'>')
    .add(b'?')
    .add(b'`')
    .add(b'{')
    .add(b'}');

fn encode_github_path(path: &str) -> String {
    path.split('/')
        .map(|seg| percent_encoding::utf8_percent_encode(seg, GITHUB_PATH_SEGMENT).to_string())
        .collect::<Vec<_>>()
        .join("/")
}

fn candidate_branches(branch: Option<&str>) -> Vec<String> {
    match branch.map(str::trim).filter(|b| !b.is_empty()) {
        Some(b) => vec![b.to_owned()],
        None => vec!["main".to_owned(), "master".to_owned()],
    }
}

#[derive(Debug, Deserialize)]
struct GithubTreeResponse {
    #[serde(default)]
    tree: Vec<GithubTreeNode>,
    #[serde(default)]
    truncated: bool,
}

#[derive(Debug, Deserialize)]
struct GithubTreeNode {
    path: String,
    #[serde(rename = "type")]
    node_type: String,
    #[serde(default)]
    size: Option<u64>,
}

enum TreeApiError {
    RateLimited,
    NotFound,
    Other,
}

fn fetch_github_repo_tree(
    owner: &str,
    repo: &str,
    branch: Option<&str>,
) -> std::result::Result<(String, Vec<GithubTreeNode>, bool), TreeApiError> {
    let client = discovery_http_client(7).map_err(|_| TreeApiError::Other)?;
    let branches = candidate_branches(branch);
    let mut last_err = TreeApiError::NotFound;

    for candidate in branches {
        let url = format!(
            "https://api.github.com/repos/{owner}/{repo}/git/trees/{candidate}?recursive=1"
        );
        let resp = match client
            .get(&url)
            .header("Accept", "application/vnd.github+json")
            .send()
        {
            Ok(r) => r,
            Err(_) => {
                return Err(TreeApiError::Other);
            }
        };
        let status = resp.status().as_u16();
        if status == 404 {
            last_err = TreeApiError::NotFound;
            continue;
        }
        if status == 403 || status == 429 {
            return Err(TreeApiError::RateLimited);
        }
        if !resp.status().is_success() {
            return Err(TreeApiError::Other);
        }
        let bytes = read_bounded_bytes(
            resp,
            MAX_TREE_JSON_BYTES,
            Instant::now() + Duration::from_secs(8),
            "仓库目录索引过大",
            "读取仓库目录索引超时",
            "读取仓库目录索引失败",
        )
        .map_err(|_| TreeApiError::Other)?;
        let parsed: GithubTreeResponse =
            serde_json::from_slice(&bytes).map_err(|_| TreeApiError::Other)?;
        return Ok((candidate, parsed.tree, parsed.truncated));
    }
    Err(last_err)
}

fn fetch_raw_github_bytes(
    client: &reqwest::blocking::Client,
    owner: &str,
    repo: &str,
    branch: &str,
    path: &str,
    max_bytes: u64,
    deadline: Instant,
) -> std::result::Result<Vec<u8>, Option<u16>> {
    let encoded_path = encode_github_path(path);
    let url = format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{encoded_path}");
    let resp = client.get(&url).send().map_err(|_| None)?;
    if !resp.status().is_success() {
        return Err(Some(resp.status().as_u16()));
    }
    read_bounded_bytes(
        resp,
        max_bytes,
        deadline,
        "文件过大",
        "读取超时",
        "读取失败",
    )
    .map_err(|_| None)
}

fn scan_skills_via_git_tree(
    owner: &str,
    repo: &str,
    branch: &str,
    nodes: &[GithubTreeNode],
    repo_stars: Option<u64>,
) -> Vec<OnlineSkillEntry> {
    let mut candidates: Vec<(String, String, String)> = Vec::new();
    let mut seen_dirs = HashSet::new();

    for node in nodes {
        if node.node_type != "blob" {
            continue;
        }
        let norm = node.path.replace('\\', "/");
        let subpath = if norm == "SKILL.md" {
            ""
        } else if let Some(prefix) = norm.strip_suffix("/SKILL.md") {
            prefix
        } else {
            continue;
        };
        let dir_raw = subpath
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(repo);
        let directory = sanitize_dir_name(dir_raw, "skill");
        // Deduplicate mirrored SKILL.md copies (e.g. skills/foo + .claude/skills/foo)
        if !seen_dirs.insert(directory.to_ascii_lowercase()) {
            continue;
        }
        let subpath = subpath.to_owned();
        candidates.push((norm, subpath, directory));
        if candidates.len() >= MAX_TREE_SNIPPETS {
            break;
        }
    }

    if candidates.is_empty() {
        return Vec::new();
    }

    let deadline = Instant::now() + Duration::from_secs(10);
    let client = discovery_http_client(4).ok();

    // Fetch SKILL.md frontmatter snippets concurrently in small batches (fast, no API rate limit).
    let mut entries: Vec<OnlineSkillEntry> = Vec::with_capacity(candidates.len());
    for batch in candidates.chunks(6) {
        let batch_entries: Vec<OnlineSkillEntry> = std::thread::scope(|scope| {
            let mut handles = Vec::with_capacity(batch.len());
            for (norm, subpath, directory) in batch {
                let client_ref = client.as_ref();
                handles.push(scope.spawn(move || {
                    let snippet = if let Some(c) = client_ref {
                        if Instant::now() < deadline {
                            fetch_raw_github_bytes(
                                c,
                                owner,
                                repo,
                                branch,
                                norm,
                                MAX_SKILL_MD_SNIPPET_BYTES,
                                deadline,
                            )
                            .ok()
                            .and_then(|b| String::from_utf8(b).ok())
                            .unwrap_or_default()
                        } else {
                            String::new()
                        }
                    } else {
                        String::new()
                    };
                    let (name, description) = if snippet.is_empty() {
                        (directory.clone(), String::new())
                    } else {
                        parse_skill_frontmatter_snippet(&snippet, directory)
                    };
                    let source_url = if subpath.is_empty() {
                        format!("https://github.com/{owner}/{repo}/tree/{branch}")
                    } else {
                        format!("https://github.com/{owner}/{repo}/tree/{branch}/{subpath}")
                    };
                    OnlineSkillEntry {
                        id: format!("{owner}/{repo}:{subpath}"),
                        name,
                        description,
                        repo_owner: owner.to_owned(),
                        repo_name: repo.to_owned(),
                        repo_branch: branch.to_owned(),
                        subpath: subpath.clone(),
                        directory: directory.clone(),
                        source_url,
                        category: format!("{owner}/{repo}"),
                        repo_stars,
                        installed: false,
                    }
                }));
            }
            handles
                .into_iter()
                .filter_map(|h| h.join().ok())
                .collect()
        });
        entries.extend(batch_entries);
    }

    entries.sort_by_key(|a| a.name.to_lowercase());
    entries
}

fn probe_root_skill_via_raw(
    owner: &str,
    repo: &str,
    branch: Option<&str>,
    repo_stars: Option<u64>,
) -> Option<OnlineSkillEntry> {
    let client = discovery_http_client(4).ok()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    for candidate in candidate_branches(branch) {
        if let Ok(bytes) = fetch_raw_github_bytes(
            &client,
            owner,
            repo,
            &candidate,
            "SKILL.md",
            MAX_SKILL_MD_SNIPPET_BYTES,
            deadline,
        ) {
            let text = String::from_utf8_lossy(&bytes);
            let directory = sanitize_dir_name(repo, "skill");
            let (name, description) = parse_skill_frontmatter_snippet(&text, &directory);
            return Some(OnlineSkillEntry {
                id: format!("{owner}/{repo}:"),
                name,
                description,
                repo_owner: owner.to_owned(),
                repo_name: repo.to_owned(),
                repo_branch: candidate.clone(),
                subpath: String::new(),
                directory,
                source_url: format!("https://github.com/{owner}/{repo}/tree/{candidate}"),
                category: format!("{owner}/{repo}"),
                repo_stars,
                installed: false,
            });
        }
    }
    None
}

fn download_github_repo_zip(
    owner: &str,
    repo: &str,
    branch: Option<&str>,
    max_bytes: u64,
    timeout_secs: u64,
) -> Result<(String, Vec<u8>)> {
    let client = discovery_http_client(timeout_secs)?;
    let branches = candidate_branches(branch);
    let mut last_error = String::from("无法下载 GitHub 仓库压缩包");
    let max_mb = max_bytes / (1024 * 1024);

    for candidate in branches {
        let url = format!("https://codeload.github.com/{owner}/{repo}/zip/refs/heads/{candidate}");
        let response = match client.get(&url).send() {
            Ok(res) => res,
            Err(err) => {
                if err.is_timeout() {
                    return Err(CodexxError::Config(
                        "下载仓库压缩包超时，请检查网络或代理设置后重试".into(),
                    ));
                }
                return Err(CodexxError::Config(format!(
                    "网络请求失败（请检查网络或代理设置）：{err}"
                )));
            }
        };
        let status = response.status().as_u16();
        if status == 404 {
            last_error = format!("未找到仓库或分支 {owner}/{repo}@{candidate}（HTTP 404）");
            continue;
        }
        if !response.status().is_success() {
            return Err(CodexxError::Config(format!(
                "GitHub 返回 HTTP {status}（分支 {candidate}）"
            )));
        }
        let deadline = Instant::now() + Duration::from_secs(timeout_secs);
        let bytes = read_bounded_bytes(
            response,
            max_bytes,
            deadline,
            &format!(
                "仓库压缩包超过 {max_mb} MB 扫描限制，可点击仓库链接在 GitHub 手动下载单个技能目录后通过「从 ZIP 导入」安装"
            ),
            "下载仓库压缩包超时（仓库体积较大或网络较慢），请稍后重试或通过「从 ZIP 导入」安装",
            "读取仓库压缩包失败",
        )?;
        return Ok((candidate, bytes));
    }
    Err(CodexxError::Config(last_error))
}

fn is_yaml_block_scalar_indicator(v: &str) -> bool {
    matches!(v, ">" | ">-" | ">+" | "|" | "|-" | "|+")
}

fn parse_skill_frontmatter_snippet(text: &str, fallback: &str) -> (String, String) {
    let mut name: Option<String> = None;
    let mut desc: Option<String> = None;
    let mut in_fm = false;
    let mut collecting_desc = false;
    let mut desc_lines: Vec<String> = Vec::new();

    for (idx, raw_line) in text.lines().take(90).enumerate() {
        let t = raw_line.trim();
        if idx == 0 && t == "---" {
            in_fm = true;
            continue;
        }
        if in_fm {
            if t == "---" {
                break;
            }
            if collecting_desc {
                let indented = raw_line.starts_with(' ') || raw_line.starts_with('\t');
                if indented || t.is_empty() {
                    if !t.is_empty() {
                        desc_lines.push(t.to_owned());
                    }
                    continue;
                }
                collecting_desc = false;
            }
            if let Some((k, v)) = t.split_once(':') {
                let k = k.trim().to_ascii_lowercase();
                let v_raw = v.trim();
                let v_clean = v_raw.trim_matches(['"', '\'', '`']).trim();
                if k == "name" && !v_clean.is_empty() && name.is_none() {
                    name = Some(v_clean.to_owned());
                } else if k == "description" && desc.is_none() && desc_lines.is_empty() {
                    if v_raw.is_empty() || is_yaml_block_scalar_indicator(v_raw) {
                        collecting_desc = true;
                    } else if !v_clean.is_empty() {
                        desc = Some(v_clean.to_owned());
                    }
                }
            }
        } else if name.is_none() && t.starts_with('#') {
            name = Some(t.trim_start_matches('#').trim().to_owned());
        } else if desc.is_none() && desc_lines.is_empty() && !t.is_empty() && !t.starts_with('#') {
            desc = Some(t.chars().take(220).collect());
        }
    }
    if desc.is_none() && !desc_lines.is_empty() {
        desc = Some(desc_lines.join(" ").chars().take(260).collect());
    }
    (
        name.unwrap_or_else(|| fallback.to_owned()),
        desc.unwrap_or_default(),
    )
}

fn fetch_github_repo_stars(owner: &str, repo: &str) -> Option<u64> {
    let client = discovery_http_client(3).ok()?;
    let url = format!("https://api.github.com/repos/{owner}/{repo}");
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = crate::remote::read_bounded_utf8(
        resp,
        256 * 1024,
        "GitHub 仓库信息过大",
        "读取 GitHub 仓库信息失败",
    )
    .ok()?;
    let val: serde_json::Value = serde_json::from_str(&body).ok()?;
    val.get("stargazers_count").and_then(|v| v.as_u64())
}

fn scan_skills_in_repo_zip(
    owner: &str,
    repo: &str,
    branch: &str,
    zip_bytes: &[u8],
    repo_stars: Option<u64>,
) -> Result<Vec<OnlineSkillEntry>> {
    let mut archive = zip::ZipArchive::new(Cursor::new(zip_bytes))
        .map_err(|e| CodexxError::Config(format!("解析仓库 ZIP 失败: {e}")))?;
    if archive.len() > MAX_DISCOVERY_FILES * 4 {
        return Err(CodexxError::Config("仓库文件数过多，请指定更小的技能仓库".into()));
    }
    let mut found = Vec::new();
    let mut seen_keys = HashSet::new();
    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| CodexxError::Config(format!("读取 ZIP 条目失败: {e}")))?;
        if entry.is_dir() {
            continue;
        }
        let Some(path) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        let norm = path.to_string_lossy().replace('\\', "/");
        if !norm.ends_with("/SKILL.md") {
            continue;
        }
        let Some(after_root) = norm.split_once('/').map(|(_, rest)| rest) else {
            continue;
        };
        let subpath = after_root.strip_suffix("/SKILL.md").unwrap_or("");
        let dir_raw = subpath
            .rsplit('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(repo);
        let directory = sanitize_dir_name(dir_raw, "skill");
        let mut snippet = String::new();
        let _ = entry.by_ref().take(16 * 1024).read_to_string(&mut snippet);
        let (name, description) = parse_skill_frontmatter_snippet(&snippet, &directory);
        // Deduplicate mirrored SKILL.md copies (e.g. root + .claude/skills/foo)
        let dedup_key = format!("{}::{}", directory.to_ascii_lowercase(), name.to_ascii_lowercase());
        if !seen_keys.insert(dedup_key) {
            continue;
        }
        let source_url = if subpath.is_empty() {
            format!("https://github.com/{owner}/{repo}/tree/{branch}")
        } else {
            format!("https://github.com/{owner}/{repo}/tree/{branch}/{subpath}")
        };
        found.push(OnlineSkillEntry {
            id: format!("{owner}/{repo}:{subpath}"),
            name,
            description,
            repo_owner: owner.to_owned(),
            repo_name: repo.to_owned(),
            repo_branch: branch.to_owned(),
            subpath: subpath.to_owned(),
            directory,
            source_url,
            category: format!("{owner}/{repo}"),
            repo_stars,
            installed: false,
        });
        if found.len() >= 120 {
            break;
        }
    }
    found.sort_by_key(|a| a.name.to_lowercase());
    Ok(found)
}

#[derive(Debug, Deserialize)]
struct GithubSearchResponse {
    items: Vec<GithubRepoItem>,
}

#[derive(Debug, Deserialize)]
struct GithubRepoItem {
    full_name: String,
    description: Option<String>,
    default_branch: Option<String>,
    html_url: String,
    #[serde(default)]
    stargazers_count: u64,
}

fn search_github_skill_repos(query: &str) -> std::result::Result<Vec<OnlineSkillRepoPreset>, String> {
    let client = discovery_http_client(7).map_err(|e| e.to_string())?;
    let trimmed = query.trim();
    let lower = trimmed.to_ascii_lowercase();
    let search_q = if lower.contains("skill") {
        trimmed.to_owned()
    } else {
        format!("{trimmed} skill")
    };
    let encoded = percent_encoding::utf8_percent_encode(
        &search_q,
        percent_encoding::NON_ALPHANUMERIC,
    )
    .to_string();
    let url = format!(
        "https://api.github.com/search/repositories?q={encoded}&sort=stars&order=desc&per_page=10"
    );
    let resp = client
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|e| format!("GitHub 搜索请求失败（请检查网络或代理设置）：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub 搜索暂时不可用（HTTP {}，可能触发匿名频率限制）",
            resp.status().as_u16()
        ));
    }
    let body = crate::remote::read_bounded_utf8(
        resp,
        512 * 1024,
        "GitHub 搜索响应过大",
        "读取 GitHub 搜索响应失败",
    )
    .map_err(|e| e.to_string())?;
    let parsed: GithubSearchResponse =
        serde_json::from_str(&body).map_err(|_| "解析 GitHub 搜索结果失败".to_owned())?;
    let mut repos = Vec::new();
    for item in parsed.items {
        if let Some((owner, name)) = item.full_name.split_once('/') {
            repos.push(OnlineSkillRepoPreset {
                owner: owner.to_owned(),
                repo: name.to_owned(),
                branch: item.default_branch.unwrap_or_else(|| "main".into()),
                title: item.full_name,
                description: item.description.unwrap_or_default(),
                html_url: item.html_url,
                stars: Some(item.stargazers_count),
            });
        }
    }
    Ok(repos)
}

fn installed_skill_dirs(config_dir: Option<String>) -> HashSet<String> {
    build_skills_mcp_state_inner(config_dir)
        .map(|state| {
            state
                .skills
                .into_iter()
                .map(|s| s.directory.to_ascii_lowercase())
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn discover_online_skills_inner(
    config_dir: Option<String>,
    query: Option<String>,
    repo: Option<String>,
    repo_branch: Option<String>,
    repo_stars: Option<u64>,
) -> Result<OnlineSkillsCatalog> {
    let installed = installed_skill_dirs(config_dir);
    let repos = featured_repos();
    let mut search_repos = Vec::new();
    let mut notice = None;

    let mut skills = if let Some(repo_input) = repo.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let (owner, name, parsed_branch) = parse_repo_spec(repo_input)?;
        let requested_branch = parsed_branch.or_else(|| {
            repo_branch
                .as_deref()
                .map(str::trim)
                .filter(|b| !b.is_empty())
                .and_then(|b| validate_repo_token(b, "分支名").ok())
        });

        // Fast path 1: GitHub Git Trees API (<1s even for 500MB repos with media assets).
        match fetch_github_repo_tree(&owner, &name, requested_branch.as_deref()) {
            Ok((resolved_branch, nodes, truncated)) => {
                let stars = repo_stars.or_else(|| fetch_github_repo_stars(&owner, &name));
                let scanned = scan_skills_via_git_tree(&owner, &name, &resolved_branch, &nodes, stars);
                if scanned.is_empty() {
                    notice = Some(if truncated {
                        format!(
                            "仓库 {owner}/{name}@{resolved_branch} 目录过大（索引已截断），未在可检索范围内找到 SKILL.md"
                        )
                    } else {
                        format!(
                            "仓库 {owner}/{name}@{resolved_branch} 中未找到包含 SKILL.md 的技能目录"
                        )
                    });
                }
                scanned
            }
            Err(TreeApiError::NotFound) => {
                return Err(CodexxError::Config(format!(
                    "未找到 GitHub 仓库 {owner}/{name} 或默认分支，请检查拼写（或使用 owner/repo@branch 指定分支）"
                )));
            }
            Err(tree_err) => {
                // Fast path 2: Direct raw SKILL.md probe (zero API rate limit, ~200ms for single-skill repos).
                if let Some(root_skill) =
                    probe_root_skill_via_raw(&owner, &name, requested_branch.as_deref(), repo_stars)
                {
                    vec![root_skill]
                } else {
                    // Fallback path 3: Bounded streaming ZIP download (strict 25MB + 16s wall-clock cap).
                    match download_github_repo_zip(
                        &owner,
                        &name,
                        requested_branch.as_deref(),
                        MAX_SCAN_ZIP_BYTES,
                        16,
                    ) {
                        Ok((resolved_branch, zip_bytes)) => {
                            let scanned = scan_skills_in_repo_zip(
                                &owner,
                                &name,
                                &resolved_branch,
                                &zip_bytes,
                                repo_stars,
                            )?;
                            if scanned.is_empty() {
                                notice = Some(format!(
                                    "仓库 {owner}/{name}@{resolved_branch} 中未找到包含 SKILL.md 的技能目录"
                                ));
                            }
                            scanned
                        }
                        Err(zip_err) => {
                            if matches!(tree_err, TreeApiError::RateLimited) {
                                return Err(CodexxError::Config(format!(
                                    "GitHub API 当前触发匿名限流，且整包回退扫描未成功：{zip_err}"
                                )));
                            }
                            return Err(zip_err);
                        }
                    }
                }
            }
        }
    } else {
        let mut base = curated_skills();
        if let Some(q) = query.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let needle = q.to_ascii_lowercase();
            base.retain(|item| {
                item.name.to_ascii_lowercase().contains(&needle)
                    || item.description.to_ascii_lowercase().contains(&needle)
                    || item.directory.to_ascii_lowercase().contains(&needle)
                    || item.category.to_ascii_lowercase().contains(&needle)
            });
            match search_github_skill_repos(q) {
                Ok(gh_repos) => {
                    search_repos = gh_repos;
                }
                Err(err) => {
                    notice = Some(err);
                }
            }
        }
        base
    };

    for item in &mut skills {
        item.installed = installed.contains(&item.directory.to_ascii_lowercase());
    }

    Ok(OnlineSkillsCatalog {
        featured_repos: repos,
        search_repos,
        skills,
        notice,
    })
}

fn download_subpath_via_git_tree(
    owner: &str,
    repo: &str,
    branch: Option<&str>,
    clean_subpath: &str,
    stage_dir: &std::path::Path,
) -> std::result::Result<(String, usize), TreeApiError> {
    let (resolved_branch, nodes, _truncated) = fetch_github_repo_tree(owner, repo, branch)?;
    let prefix = if clean_subpath.is_empty() {
        String::new()
    } else {
        format!("{clean_subpath}/")
    };

    let mut targets: Vec<(String, String)> = Vec::new();
    for node in nodes {
        if node.node_type != "blob" {
            continue;
        }
        if node.size.is_some_and(|s| s > MAX_RAW_SINGLE_FILE_BYTES) {
            continue;
        }
        let norm = node.path.replace('\\', "/");
        let rel = if prefix.is_empty() {
            norm.as_str()
        } else if let Some(rest) = norm.strip_prefix(&prefix) {
            rest
        } else {
            continue;
        };
        if rel.is_empty()
            || rel
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
        {
            continue;
        }
        targets.push((norm.clone(), rel.to_owned()));
        if targets.len() > MAX_DISCOVERY_FILES {
            return Err(TreeApiError::Other);
        }
    }

    if !targets.iter().any(|(_, rel)| rel == "SKILL.md") {
        return Err(TreeApiError::Other);
    }

    let client = discovery_http_client(12).map_err(|_| TreeApiError::Other)?;
    let deadline = Instant::now() + Duration::from_secs(25);
    let mut total_bytes = 0u64;
    let mut written = 0usize;

    for (raw_path, rel_path) in targets {
        let bytes = fetch_raw_github_bytes(
            &client,
            owner,
            repo,
            &resolved_branch,
            &raw_path,
            MAX_RAW_SINGLE_FILE_BYTES,
            deadline,
        )
        .map_err(|_| TreeApiError::Other)?;
        total_bytes = total_bytes.saturating_add(bytes.len() as u64);
        if total_bytes > MAX_DISCOVERY_UNCOMPRESSED_BYTES {
            return Err(TreeApiError::Other);
        }
        let dest = stage_dir.join(PathBuf::from(&rel_path));
        if let Some(parent) = dest.parent() {
            ensure_directory(parent).map_err(|_| TreeApiError::Other)?;
        }
        fs::write(&dest, &bytes).map_err(|_| TreeApiError::Other)?;
        written += 1;
    }

    Ok((resolved_branch, written))
}

pub(crate) fn install_online_skill_inner(
    config_dir: Option<String>,
    repo_owner: String,
    repo_name: String,
    repo_branch: Option<String>,
    subpath: String,
    directory: Option<String>,
) -> Result<SkillsMcpActionResult> {
    let owner = validate_repo_token(&repo_owner, "仓库所有者")?;
    let repo = validate_repo_token(&repo_name, "仓库名称")?;
    let branch_opt = repo_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|b| validate_repo_token(b, "分支名"))
        .transpose()?;
    let clean_subpath = subpath.trim().trim_matches('/').replace('\\', "/");
    if clean_subpath
        .split('/')
        .any(|part| part == ".." || part.contains('\0'))
    {
        return Err(CodexxError::Config("Skill 子路径无效".into()));
    }

    let fallback_name = clean_subpath
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(&repo);
    let target_dir_name = sanitize_dir_name(
        directory.as_deref().unwrap_or(fallback_name),
        "online-skill",
    );

    let codex_dir = resolve_codex_dir(config_dir.clone())?;
    let skills_root = codex_skills_dir(&codex_dir);
    ensure_directory(&skills_root)?;
    let target_dir = skills_root.join(&target_dir_name);
    let stage_dir = skills_root.join(format!(
        ".staging-{}-{}",
        target_dir_name,
        chrono::Local::now().timestamp_millis()
    ));
    let _ = fs::remove_dir_all(&stage_dir);
    ensure_directory(&stage_dir)?;

    // Fast path: download only files under subpath via Git Trees API + raw.githubusercontent.com
    // (works even on 500MB repos without downloading unrelated media/assets).
    let (resolved_branch, extracted) = match download_subpath_via_git_tree(
        &owner,
        &repo,
        branch_opt.as_deref(),
        &clean_subpath,
        &stage_dir,
    ) {
        Ok((b, count)) if count > 0 && stage_dir.join("SKILL.md").is_file() => (b, count),
        _ => {
            // Reset staging dir before ZIP fallback
            let _ = fs::remove_dir_all(&stage_dir);
            ensure_directory(&stage_dir)?;
            let (resolved_branch, zip_bytes) = match download_github_repo_zip(
                &owner,
                &repo,
                branch_opt.as_deref(),
                MAX_DISCOVERY_ZIP_BYTES,
                25,
            ) {
                Ok(pair) => pair,
                Err(err) => {
                    let _ = fs::remove_dir_all(&stage_dir);
                    return Err(err);
                }
            };
            let mut archive = match zip::ZipArchive::new(Cursor::new(zip_bytes)) {
                Ok(a) => a,
                Err(e) => {
                    let _ = fs::remove_dir_all(&stage_dir);
                    return Err(CodexxError::Config(format!("解析仓库 ZIP 失败: {e}")));
                }
            };

            let extract_result = (|| -> Result<usize> {
                let mut extracted_files = 0usize;
                let mut total_uncompressed = 0u64;
                let mut buf = [0u8; 64 * 1024];

                for i in 0..archive.len() {
                    let mut file = archive
                        .by_index(i)
                        .map_err(|e| CodexxError::Config(format!("读取 ZIP 条目失败: {e}")))?;
                    if file.is_dir() {
                        continue;
                    }
                    if file.unix_mode().is_some_and(|m| (m & 0o170000) == 0o120000) {
                        continue;
                    }
                    let Some(enclosed) = file.enclosed_name().map(|p| p.to_path_buf()) else {
                        continue;
                    };
                    let norm = enclosed.to_string_lossy().replace('\\', "/");
                    let Some((_, after_root)) = norm.split_once('/') else {
                        continue;
                    };
                    let rel_str = if clean_subpath.is_empty() {
                        after_root
                    } else if let Some(rest) = after_root.strip_prefix(&format!("{clean_subpath}/")) {
                        rest
                    } else {
                        continue;
                    };
                    if rel_str.is_empty()
                        || rel_str
                            .split('/')
                            .any(|part| part.is_empty() || part == "." || part == "..")
                    {
                        continue;
                    }
                    extracted_files += 1;
                    if extracted_files > MAX_DISCOVERY_FILES {
                        return Err(CodexxError::Config("Skill 包含的文件数超过上限".into()));
                    }
                    let dest = stage_dir.join(PathBuf::from(rel_str));
                    if let Some(parent) = dest.parent() {
                        ensure_directory(parent)?;
                    }
                    let mut out = fs::File::create(&dest)
                        .map_err(|e| CodexxError::Config(format!("写入 Skill 文件失败: {e}")))?;
                    loop {
                        let n = file
                            .read(&mut buf)
                            .map_err(|e| CodexxError::Config(format!("解压 Skill 文件失败: {e}")))?;
                        if n == 0 {
                            break;
                        }
                        total_uncompressed = total_uncompressed.saturating_add(n as u64);
                        if total_uncompressed > MAX_DISCOVERY_UNCOMPRESSED_BYTES {
                            return Err(CodexxError::Config("Skill 解压大小超过 128MB 限制".into()));
                        }
                        std::io::Write::write_all(&mut out, &buf[..n])
                            .map_err(|e| CodexxError::Config(format!("写入 Skill 文件失败: {e}")))?;
                    }
                }
                Ok(extracted_files)
            })();

            let count = match extract_result {
                Ok(count) if count > 0 && stage_dir.join("SKILL.md").is_file() => count,
                Ok(_) => {
                    let _ = fs::remove_dir_all(&stage_dir);
                    return Err(CodexxError::Config(
                        "选定目录中未找到有效 SKILL.md，未安装".into(),
                    ));
                }
                Err(err) => {
                    let _ = fs::remove_dir_all(&stage_dir);
                    return Err(err);
                }
            };
            (resolved_branch, count)
        }
    };

    if target_dir.exists() {
        fs::remove_dir_all(&target_dir)
            .map_err(|e| CodexxError::Config(format!("替换已有 Skill 目录失败: {e}")))?;
    }
    fs::rename(&stage_dir, &target_dir)
        .map_err(|e| CodexxError::Config(format!("安装 Skill 目录失败: {e}")))?;

    let (title, description) = read_skill_metadata(&target_dir, &target_dir_name);
    let state = build_skills_mcp_state_inner(config_dir)?;
    if let Some(skill) = state
        .skills
        .iter()
        .find(|s| s.directory.eq_ignore_ascii_case(&target_dir_name))
    {
        if let Ok(conn) = open_db() {
            let _ = conn.execute(
                "INSERT INTO managed_skills (
                    id, name, directory, description, enabled, source, content_hash, update_status,
                    repo_owner, repo_name, repo_branch, subpath, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, '已是最新', ?7, ?8, ?9, ?10, ?11)
                 ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    description = excluded.description,
                    enabled = 1,
                    source = excluded.source,
                    content_hash = excluded.content_hash,
                    update_status = '已是最新',
                    repo_owner = excluded.repo_owner,
                    repo_name = excluded.repo_name,
                    repo_branch = excluded.repo_branch,
                    subpath = excluded.subpath,
                    updated_at = excluded.updated_at",
                params![
                    skill.id,
                    title,
                    skill.directory,
                    description,
                    format!("GitHub:{owner}/{repo}"),
                    skill.content_hash,
                    owner,
                    repo,
                    resolved_branch,
                    clean_subpath,
                    now_rfc3339(),
                ],
            );
        }
    }

    let final_state = build_skills_mcp_state_inner(Some(codex_dir.display().to_string()))?;
    Ok(SkillsMcpActionResult {
        message: format!("已从 {owner}/{repo} 安装 Skill「{target_dir_name}」（共 {extracted} 个文件）"),
        imported_skills: 1,
        imported_mcp: 0,
        state: final_state,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_repo_spec_and_curated_catalog_work() {
        let (o, r, b) = parse_repo_spec("https://github.com/openai/skills@main").unwrap();
        assert_eq!((o.as_str(), r.as_str(), b.as_deref()), ("openai", "skills", Some("main")));
        let (o2, r2, b2) = parse_repo_spec("anthropics/skills").unwrap();
        assert_eq!((o2.as_str(), r2.as_str(), b2), ("anthropics", "skills", None));
        assert!(parse_repo_spec("../evil/repo").is_err());
        assert!(!curated_skills().is_empty());

        let yaml_block = "---\nname: nature-academic-search\ndescription: >-\n  Search Nature journals and\n  extract citations.\n---\n# Title\n";
        let (n, d) = parse_skill_frontmatter_snippet(yaml_block, "fallback");
        assert_eq!(n, "nature-academic-search");
        assert_eq!(d, "Search Nature journals and extract citations.");

        assert_eq!(encode_github_path("skills/.curated/foo bar/SKILL.md"), "skills/.curated/foo%20bar/SKILL.md");
        assert_eq!(candidate_branches(None), vec!["main".to_string(), "master".to_string()]);
        assert_eq!(candidate_branches(Some("dev")), vec!["dev".to_string()]);
    }
}
