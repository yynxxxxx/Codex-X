import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  ArrowLeft,
  Blocks,
  Check,
  Compass,
  Download,
  ExternalLink,
  FolderInput,
  Loader2,
  PackageOpen,
  PencilLine,
  PlugZap,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  Upload,
  X,
} from "lucide-react";

import { PageTransition } from "../components/PageTransition";
import { Button, IconButton, ModalShell, StatusBadge, Toggle, cx } from "../components/ui";
import type { Lang, ManagedMcpServer, ManagedSkill, SkillsMcpImportPreview, SkillsMcpState } from "../types";
import "../styles/skills-prompts-pages.css";

export type SkillsMcpTab = "mcp" | "skills";
export type SkillsMcpNoteKind = "mcp" | "skill";

type OnlineSkillEntry = {
  id: string;
  name: string;
  description: string;
  repoOwner: string;
  repoName: string;
  repoBranch: string;
  subpath: string;
  directory: string;
  sourceUrl: string;
  category: string;
  repoStars: number | null;
  installed: boolean;
};

type OnlineSkillRepoPreset = {
  owner: string;
  repo: string;
  branch: string;
  title: string;
  description: string;
  htmlUrl: string;
  stars: number | null;
};

type OnlineSkillsCatalog = {
  featuredRepos: OnlineSkillRepoPreset[];
  searchRepos: OnlineSkillRepoPreset[];
  skills: OnlineSkillEntry[];
  notice: string | null;
};

function formatStars(count: number | null | undefined): string {
  if (count == null || !Number.isFinite(count)) return "";
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10_000 ? 0 : 1)}k`;
  return String(count);
}

type MaybeAsyncAction = () => void | Promise<void>;

export type SkillsMcpPageProps = {
  active?: boolean;
  lang: Lang;
  configDir?: string;
  state: SkillsMcpState | null;
  loadError?: string;
  activeTab: SkillsMcpTab;
  actionBusy: string;
  noteBusyKey: string;
  importOpen: boolean;
  importPreview: SkillsMcpImportPreview | null;
  className?: string;
  onTabChange: (tab: SkillsMcpTab) => void;
  onLoad: MaybeAsyncAction;
  onOpenImportPreview: MaybeAsyncAction;
  onCloseImportPreview: () => void;
  onConfirmImport: MaybeAsyncAction;
  onInstallZip: MaybeAsyncAction;
  onExport: (kind: SkillsMcpTab) => void | Promise<void>;
  onCheckUpdates: MaybeAsyncAction;
  onToggleSkill: (id: string, enabled: boolean) => void | Promise<void>;
  onToggleMcp: (id: string, enabled: boolean) => void | Promise<void>;
  onSaveNote: (itemKind: SkillsMcpNoteKind, id: string, note: string) => Promise<boolean>;
  onOnlineSkillInstalled?: (result: { message: string; state: SkillsMcpState }) => void;
};

type NoteTarget = {
  itemKind: SkillsMcpNoteKind;
  id: string;
  name: string;
  note: string;
};

type SkillsMcpCopy = ReturnType<typeof getCopy>;

function getCopy(lang: Lang) {
  return lang === "zh"
    ? {
        eyebrow: "SKILLS / MCP",
        title: "技能和MCP",
        description: "管理 Codex 当前可用的 Skills 与 MCP，导入已有内容、安装技能包并控制启用状态。",
        refresh: "刷新",
        importExisting: "导入已有",
        installZip: "从 ZIP 导入",
        exportZip: "导出 ZIP",
        exportHint: "导出当前标签页的全部内容，可通过 ZIP 再次导入；MCP 包可能包含连接密钥，请妥善保存。",
        checkUpdates: "检查更新",
        loading: "正在读取本地 Skills / MCP...",
        mcpHelp: (count: number) => `当前共有 ${count} 个 MCP，启用后会写入 Codex config.toml。`,
        skillsHelp: (count: number) => `当前共有 ${count} 个 Skills，启用后会放入 Codex skills 目录。`,
        total: (count: number) => `共 ${count} 个`,
        noMcp: "还没有发现 MCP，请先导入已有内容。",
        noSkills: "还没有发现 Skills，请导入已有内容或安装 ZIP 技能包。",
        enableMcp: "启用 MCP",
        disableMcp: "关闭 MCP",
        enableSkill: "启用 Skill",
        disableSkill: "禁用 Skill",
        updateStatus: "更新状态",
        addNote: "添加备注",
        editNote: "编辑备注",
        noteTitle: "自定义备注",
        noteDescription: (name: string) => `为“${name}”添加便于识别的说明。`,
        noteLabel: "备注内容",
        notePlaceholder: "例如：用于查询项目文档，依赖本地 Node.js",
        noteEmptyHint: "留空保存将清除现有备注",
        noteCount: (count: number) => `${count} / 1000`,
        saveNote: "保存备注",
        savingNote: "保存中",
        importTitle: "确认导入已有内容",
        importDescription: "以下内容来自本机现有配置。导入后可在此统一启用或禁用。",
        noImportItems: "没有发现可导入的已有 Skills / MCP。",
        noImportSkills: "没有可导入的 Skill",
        noImportMcp: "没有可导入的 MCP",
        cancel: "取消",
        importing: "正在导入",
        confirmImport: "导入",
        warnings: "需要留意",
      }
    : {
        eyebrow: "SKILLS / MCP",
        title: "Skills & MCP",
        description: "Manage the Skills and MCP servers available to Codex, import existing items, install packages, and control their state.",
        refresh: "Refresh",
        importExisting: "Import existing",
        installZip: "Import ZIP",
        exportZip: "Export ZIP",
        exportHint: "Export all items in this tab for ZIP import. MCP archives may contain connection credentials; keep them private.",
        checkUpdates: "Check updates",
        loading: "Loading local Skills / MCP...",
        mcpHelp: (count: number) => `${count} MCP server(s). Enabling one writes it to Codex config.toml.`,
        skillsHelp: (count: number) => `${count} Skill(s). Enabling one places it in the Codex skills directory.`,
        total: (count: number) => `${count} total`,
        noMcp: "No MCP server found. Import existing items first.",
        noSkills: "No Skills found. Import existing items or install a ZIP package.",
        enableMcp: "Enable MCP",
        disableMcp: "Disable MCP",
        enableSkill: "Enable Skill",
        disableSkill: "Disable Skill",
        updateStatus: "Update status",
        addNote: "Add note",
        editNote: "Edit note",
        noteTitle: "Custom note",
        noteDescription: (name: string) => `Add a description that helps you recognize “${name}”.`,
        noteLabel: "Note",
        notePlaceholder: "For example: searches project docs; requires local Node.js",
        noteEmptyHint: "Save an empty note to remove it",
        noteCount: (count: number) => `${count} / 1000`,
        saveNote: "Save note",
        savingNote: "Saving",
        importTitle: "Confirm import",
        importDescription: "These items were found in the existing local configuration. Import them to manage their state here.",
        noImportItems: "No existing Skills / MCP items were found.",
        noImportSkills: "No Skill to import",
        noImportMcp: "No MCP to import",
        cancel: "Cancel",
        importing: "Importing",
        confirmImport: "Import",
        warnings: "Review these items",
      };
}

function run(action: MaybeAsyncAction) {
  void action();
}

function McpRow({
  server,
  busy,
  disabled,
  copy,
  onToggle,
  onEditNote,
}: {
  server: ManagedMcpServer;
  busy: boolean;
  disabled: boolean;
  copy: SkillsMcpCopy;
  onToggle: SkillsMcpPageProps["onToggleMcp"];
  onEditNote: (target: NoteTarget) => void;
}) {
  const name = server.name || server.id;
  const details = [server.note, server.summary, server.transport, server.source].filter(Boolean).join("\n");
  return (
    <article className="cx-skills-row">
      <div className={cx("cx-skills-row-copy", Boolean(server.note) && "cx-skills-row-copy--noted")}>
        <strong title={details ? `${name}\n${details}` : name}>{name}</strong>
        {server.note && <span className="cx-skills-row-note" title={server.note}>{server.note}</span>}
      </div>
      <div className="cx-skills-row-control">
        {busy && <Loader2 size={15} className="cx-skills-spin" aria-hidden="true" />}
        <IconButton
          icon={<PencilLine size={15} strokeWidth={1.9} />}
          label={server.note ? copy.editNote : copy.addNote}
          size="sm"
          className="cx-skills-note-button"
          onClick={() => onEditNote({ itemKind: "mcp", id: server.id, name, note: server.note || "" })}
          disabled={disabled}
        />
        <Toggle
          checked={server.enabled}
          onCheckedChange={(enabled) => void onToggle(server.id, enabled)}
          disabled={disabled}
          aria-label={server.enabled ? copy.disableMcp : copy.enableMcp}
        />
      </div>
    </article>
  );
}

function SkillRow({
  skill,
  busy,
  disabled,
  copy,
  onToggle,
  onEditNote,
}: {
  skill: ManagedSkill;
  busy: boolean;
  disabled: boolean;
  copy: SkillsMcpCopy;
  onToggle: SkillsMcpPageProps["onToggleSkill"];
  onEditNote: (target: NoteTarget) => void;
}) {
  const name = skill.name || skill.directory;
  const updateTone = skill.updateStatus.includes("失败") || skill.updateStatus.toLowerCase().includes("fail")
    ? "danger"
    : skill.updateStatus.includes("新版本") || skill.updateStatus.toLowerCase().includes("update")
      ? "warning"
      : "neutral";

  const showUpdateStatus = Boolean(skill.updateStatus && skill.updateStatus !== "未检查");
  const details = [skill.note, skill.description, skill.source].filter(Boolean).join("\n");

  return (
    <article className="cx-skills-row">
      <div className={cx("cx-skills-row-copy", Boolean(skill.note) && "cx-skills-row-copy--noted")}>
        <strong title={details ? `${name}\n${details}` : name}>{name}</strong>
        {skill.note && <span className="cx-skills-row-note" title={skill.note}>{skill.note}</span>}
        {showUpdateStatus && (
          <StatusBadge tone={updateTone} dot={false} title={`${copy.updateStatus}: ${skill.updateStatus}`}>
            {skill.updateStatus}
          </StatusBadge>
        )}
      </div>
      <div className="cx-skills-row-control">
        {busy && <Loader2 size={15} className="cx-skills-spin" aria-hidden="true" />}
        <IconButton
          icon={<PencilLine size={15} strokeWidth={1.9} />}
          label={skill.note ? copy.editNote : copy.addNote}
          size="sm"
          className="cx-skills-note-button"
          onClick={() => onEditNote({ itemKind: "skill", id: skill.id, name, note: skill.note || "" })}
          disabled={disabled}
        />
        <Toggle
          checked={skill.enabled}
          onCheckedChange={(enabled) => void onToggle(skill.id, enabled)}
          disabled={disabled}
          aria-label={skill.enabled ? copy.disableSkill : copy.enableSkill}
        />
      </div>
    </article>
  );
}

function ImportPreviewContent({ preview, copy }: { preview: SkillsMcpImportPreview | null; copy: SkillsMcpCopy }) {
  const skillCount = preview?.skills.length ?? 0;
  const mcpCount = preview?.mcpServers.length ?? 0;
  if (!preview || skillCount + mcpCount === 0) {
    return (
      <div className="cx-skills-empty cx-skills-empty--compact">
        <FolderInput size={22} strokeWidth={1.7} aria-hidden="true" />
        <span>{copy.noImportItems}</span>
      </div>
    );
  }

  return (
    <div className="cx-skills-import-content">
      <div className="cx-skills-import-summary" aria-label={`${skillCount} Skills, ${mcpCount} MCP`}>
        <div><strong>{skillCount}</strong><span>Skills</span></div>
        <div><strong>{mcpCount}</strong><span>MCP</span></div>
      </div>

      <section className="cx-skills-import-section" aria-labelledby="cx-skills-import-skills">
        <div className="cx-skills-import-section-head">
          <strong id="cx-skills-import-skills">Skills</strong>
          <span>{skillCount}</span>
        </div>
        <div className="cx-skills-import-list">
          {skillCount === 0 ? <p>{copy.noImportSkills}</p> : preview.skills.map((skill) => (
            <div className="cx-skills-import-row" key={`skill-${skill.id}-${skill.path}`}>
              <strong>{skill.name || skill.directory}</strong>
              <span title={skill.path}>{skill.directory}</span>
              <em>{skill.source}</em>
            </div>
          ))}
        </div>
      </section>

      <section className="cx-skills-import-section" aria-labelledby="cx-skills-import-mcp">
        <div className="cx-skills-import-section-head">
          <strong id="cx-skills-import-mcp">MCP</strong>
          <span>{mcpCount}</span>
        </div>
        <div className="cx-skills-import-list">
          {mcpCount === 0 ? <p>{copy.noImportMcp}</p> : preview.mcpServers.map((server) => (
            <div className="cx-skills-import-row" key={`mcp-${server.id}-${server.source}`}>
              <strong>{server.name || server.id}</strong>
              <span>{server.transport}</span>
              <em>{server.source}</em>
            </div>
          ))}
        </div>
      </section>

      {preview.warnings.length > 0 && (
        <section className="cx-skills-import-warnings" aria-label={copy.warnings}>
          <strong><AlertCircle size={15} aria-hidden="true" />{copy.warnings}</strong>
          {preview.warnings.map((warning, index) => <p key={`${index}-${warning}`}>{warning}</p>)}
        </section>
      )}
    </div>
  );
}

export const SkillsMcpPage = memo(function SkillsMcpPage({
  active = true,
  lang,
  configDir = "",
  state,
  loadError = "",
  activeTab,
  actionBusy,
  noteBusyKey,
  importOpen,
  importPreview,
  className,
  onTabChange,
  onLoad,
  onOpenImportPreview,
  onCloseImportPreview,
  onConfirmImport,
  onInstallZip,
  onExport,
  onCheckUpdates,
  onToggleSkill,
  onToggleMcp,
  onSaveNote,
  onOnlineSkillInstalled,
}: SkillsMcpPageProps) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const copy = useMemo(() => getCopy(lang), [lang]);
  void active;
  const tabId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [discoverOpen, setDiscoverOpen] = useState(false);
  const [discoverQuery, setDiscoverQuery] = useState("");
  const [discoverRepo, setDiscoverRepo] = useState("");
  const [catalog, setCatalog] = useState<OnlineSkillsCatalog | null>(null);
  const [lastSearchCatalog, setLastSearchCatalog] = useState<{ query: string; catalog: OnlineSkillsCatalog } | null>(null);
  const [discoverBusyTarget, setDiscoverBusyTarget] = useState<string | null>(null);
  const [discoverBusyLabel, setDiscoverBusyLabel] = useState("");
  const discoverReqIdRef = useRef(0);
  const discoverLoading = discoverBusyTarget !== null;
  const [discoverError, setDiscoverError] = useState("");
  const [discoverNotice, setDiscoverNotice] = useState("");
  const [installingId, setInstallingId] = useState<string | null>(null);

  const cancelDiscover = () => {
    discoverReqIdRef.current += 1;
    setDiscoverBusyTarget(null);
    setDiscoverBusyLabel("");
  };

  const loadDiscover = async (opts?: {
    query?: string;
    repo?: string;
    repoBranch?: string | null;
    repoStars?: number | null;
    target?: string;
    fromSearch?: boolean;
  }) => {
    const reqId = ++discoverReqIdRef.current;
    const queryVal = (opts?.query ?? discoverQuery).trim();
    const repoVal = (opts?.repo ?? discoverRepo).trim();
    const target = opts?.target ?? (repoVal ? `repo:${repoVal}` : queryVal ? "search" : "initial");

    if (opts?.fromSearch && catalog?.searchRepos?.length) {
      setLastSearchCatalog({ query: discoverQuery, catalog });
    } else if (!repoVal) {
      setLastSearchCatalog(null);
    }

    setDiscoverBusyTarget(target);
    setDiscoverBusyLabel(
      repoVal
        ? tr(`正在扫描 ${repoVal} 中的 Skills…`, `Scanning Skills in ${repoVal}…`)
        : queryVal
          ? tr(`正在搜索“${queryVal}”…`, `Searching “${queryVal}”…`)
          : tr("正在加载精选 Skills 目录…", "Loading curated Skills catalog…"),
    );
    setDiscoverError("");
    setDiscoverNotice("");
    try {
      const next = await invoke<OnlineSkillsCatalog>("discover_online_skills", {
        configDir: configDir || null,
        query: queryVal || null,
        repo: repoVal || null,
        repoBranch: opts?.repoBranch ?? null,
        repoStars: opts?.repoStars ?? null,
      });
      if (discoverReqIdRef.current !== reqId) return;
      setCatalog(next);
      if (next.notice) setDiscoverNotice(next.notice);
    } catch (e) {
      if (discoverReqIdRef.current !== reqId) return;
      setDiscoverError(e instanceof Error ? e.message : String(e));
    } finally {
      if (discoverReqIdRef.current === reqId) {
        setDiscoverBusyTarget(null);
        setDiscoverBusyLabel("");
      }
    }
  };

  useEffect(() => {
    if (discoverOpen && !catalog && !discoverLoading) {
      void loadDiscover({ query: "", repo: "", target: "initial" });
    }
  }, [discoverOpen]);

  const handleInstallOnlineSkill = async (skill: OnlineSkillEntry) => {
    if (installingId) return;
    setInstallingId(skill.id);
    setDiscoverError("");
    setDiscoverNotice("");
    try {
      const res = await invoke<{ message: string; state: SkillsMcpState }>("install_online_skill", {
        configDir: configDir || null,
        repoOwner: skill.repoOwner,
        repoName: skill.repoName,
        repoBranch: skill.repoBranch,
        subpath: skill.subpath,
        directory: skill.directory,
      });
      setDiscoverNotice(res.message);
      setCatalog((prev) =>
        prev
          ? {
              ...prev,
              skills: prev.skills.map((item) =>
                item.id === skill.id ? { ...item, installed: true } : item,
              ),
            }
          : prev,
      );
      onOnlineSkillInstalled?.(res);
    } catch (e) {
      setDiscoverError(e instanceof Error ? e.message : String(e));
    } finally {
      setInstallingId(null);
    }
  };

  const visualTab: "mcp" | "skills" | "discover" = discoverOpen ? "discover" : activeTab;
  const anyBusy = Boolean(actionBusy);
  const importBusy = actionBusy === "importExistingSkillsMcp";
  const activeItems = activeTab === "mcp" ? state?.mcpServers ?? [] : state?.skills ?? [];
  const [noteTarget, setNoteTarget] = useState<NoteTarget | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const noteBusy = noteTarget
    ? noteBusyKey === `note:${noteTarget.itemKind}:${noteTarget.id}`
    : false;
  const openNoteEditor = (target: NoteTarget) => {
    setNoteTarget(target);
    setNoteDraft(target.note);
  };
  const closeNoteEditor = () => {
    if (!noteBusy) setNoteTarget(null);
  };
  const updateNoteDraft = (value: string) => {
    setNoteDraft(Array.from(value).slice(0, 1000).join(""));
  };
  const saveNote = async () => {
    if (!noteTarget || noteBusy) return;
    if (await onSaveNote(noteTarget.itemKind, noteTarget.id, noteDraft)) {
      setNoteTarget(null);
    }
  };

  return (
    <section className={cx("cx-skills-page", className)} aria-label={copy.title}>
      <header className="cx-skills-header">
        <div className="cx-skills-heading">
          <p><Blocks size={14} aria-hidden="true" />{copy.eyebrow}</p>
          <h2>{copy.title}</h2>
          <span>{copy.description}</span>
        </div>
        <div className="cx-skills-actions">
          <Button
            variant="secondary"
            icon={actionBusy === "loadSkillsMcp" ? <Loader2 className="cx-skills-spin" /> : <RefreshCw />}
            onClick={() => run(onLoad)}
            disabled={anyBusy}
          >
            {copy.refresh}
          </Button>
          <Button
            variant="secondary"
            icon={actionBusy === "previewExistingSkillsMcp" ? <Loader2 className="cx-skills-spin" /> : <Download />}
            onClick={() => run(onOpenImportPreview)}
            disabled={anyBusy}
          >
            {copy.importExisting}
          </Button>
          <Button
            variant="secondary"
            icon={actionBusy === "installSkillZip" ? <Loader2 className="cx-skills-spin" /> : <Upload />}
            onClick={() => run(onInstallZip)}
            disabled={anyBusy}
          >
            {copy.installZip}
          </Button>
          <Button
            icon={actionBusy === "checkSkillUpdates" ? <Loader2 className="cx-skills-spin" /> : <Sparkles />}
            onClick={() => run(onCheckUpdates)}
            disabled={anyBusy}
          >
            {copy.checkUpdates}
          </Button>
        </div>
      </header>

      {!state ? (
        loadError && actionBusy !== "loadSkillsMcp" ? (
          <div className="cx-skills-empty" role="alert">
            <AlertCircle size={23} aria-hidden="true" />
            <span>{loadError}</span>
            <Button variant="secondary" icon={<RefreshCw />} onClick={() => run(onLoad)} disabled={anyBusy}>
              {lang === "zh" ? "重试" : "Retry"}
            </Button>
          </div>
        ) : (
          <div className="cx-skills-empty cx-skills-empty--loading" role="status">
            <Loader2 size={23} className="cx-skills-spin" aria-hidden="true" />
            <span>{copy.loading}</span>
          </div>
        )
      ) : (
        <>
          <div className="cx-skills-tabs" role="tablist" aria-label="Skills and MCP">
            {(["mcp", "skills", "discover"] as const).map((value, index, tabs) => (
              <button
                key={value}
                ref={(element) => { tabRefs.current[index] = element; }}
                id={`${tabId}-${value}-tab`}
                type="button"
                role="tab"
                aria-selected={visualTab === value}
                tabIndex={visualTab === value ? 0 : -1}
                aria-controls={`${tabId}-${value}-panel`}
                className={cx("cx-skills-tab", visualTab === value && "cx-skills-tab--active")}
                onClick={() => {
                  if (value === "discover") {
                    setDiscoverOpen(true);
                  } else {
                    setDiscoverOpen(false);
                    onTabChange(value);
                  }
                }}
                onKeyDown={(event) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                  const target = tabs[next];
                  if (target === "discover") {
                    setDiscoverOpen(true);
                  } else {
                    setDiscoverOpen(false);
                    onTabChange(target);
                  }
                  tabRefs.current[next]?.focus();
                }}
              >
                {value === "mcp" ? (
                  <>MCP <span>{state.mcpServers.length}</span></>
                ) : value === "skills" ? (
                  <>Skills <span>{state.skills.length}</span></>
                ) : (
                  <><Compass size={14} aria-hidden="true" /> {tr("在线发现", "Discover")}</>
                )}
              </button>
            ))}
          </div>

          <p className="cx-skills-help">
            <span aria-hidden="true" />
            {visualTab === "discover"
              ? tr(
                  "浏览精选官方 Skills 或输入任意 GitHub 仓库（如 openai/skills）一键扫描安装，安装后支持自动检查更新。",
                  "Browse curated official Skills or scan any GitHub repo (e.g. openai/skills) for 1-click install with automatic update checks.",
                )
              : activeTab === "mcp"
                ? copy.mcpHelp(state.mcpServers.length)
                : copy.skillsHelp(state.skills.length)}
          </p>

          <PageTransition pageKey={`skills-mcp:${visualTab}`}>
            {visualTab === "discover" ? (
              <section
                id={`${tabId}-discover-panel`}
                role="tabpanel"
                aria-labelledby={`${tabId}-discover-tab`}
                className="cx-skills-list-panel cx-discover-panel"
              >
                <div className="cx-discover-bar">
                  <div className="cx-discover-input-group">
                    <Search size={15} aria-hidden="true" />
                    <input
                      type="text"
                      value={discoverQuery}
                      placeholder={tr("搜索关键词（如 security / react / pdf）…", "Search curated skills (e.g. security, react, pdf)…")}
                      onChange={(e) => setDiscoverQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          setDiscoverRepo("");
                          void loadDiscover({ query: discoverQuery, repo: "", target: "search" });
                        }
                      }}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={discoverLoading}
                      icon={discoverBusyTarget === "search" ? <Loader2 size={14} className="cx-skills-spin" /> : undefined}
                      onClick={() => {
                        setDiscoverRepo("");
                        void loadDiscover({ query: discoverQuery, repo: "", target: "search" });
                      }}
                    >
                      {discoverBusyTarget === "search" ? tr("搜索中…", "Searching…") : tr("搜索", "Search")}
                    </Button>
                  </div>
                  <div className="cx-discover-input-group">
                    <input
                      type="text"
                      value={discoverRepo}
                      placeholder={tr("或输入 GitHub 仓库：owner/repo", "Or scan GitHub repo: owner/repo")}
                      onChange={(e) => setDiscoverRepo(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && discoverRepo.trim()) {
                          void loadDiscover({ query: "", repo: discoverRepo, target: "repo-input" });
                        }
                      }}
                    />
                    <Button
                      size="sm"
                      disabled={discoverLoading || !discoverRepo.trim()}
                      icon={discoverBusyTarget === "repo-input" ? <Loader2 size={14} className="cx-skills-spin" /> : undefined}
                      onClick={() => void loadDiscover({ query: "", repo: discoverRepo, target: "repo-input" })}
                    >
                      {discoverBusyTarget === "repo-input" ? tr("扫描中…", "Scanning…") : tr("扫描仓库", "Scan repo")}
                    </Button>
                  </div>
                </div>

                {catalog?.featuredRepos.length ? (
                  <div className="cx-discover-repos">
                    <span>{tr("热门官方仓库：", "Featured repos:")}</span>
                    {catalog.featuredRepos.map((repo) => (
                      <button
                        key={`${repo.owner}/${repo.repo}`}
                        type="button"
                        className="cx-discover-repo-chip"
                        title={repo.description}
                        disabled={discoverLoading}
                        onClick={() => {
                          const spec = `${repo.owner}/${repo.repo}`;
                          setDiscoverRepo(spec);
                          void loadDiscover({
                            query: "",
                            repo: spec,
                            repoBranch: repo.branch,
                            repoStars: repo.stars,
                            target: `featured:${spec}`,
                          });
                        }}
                      >
                        {repo.owner}/{repo.repo}
                      </button>
                    ))}
                  </div>
                ) : null}

                {discoverLoading && discoverBusyLabel && (
                  <div className="cx-discover-status-bar" role="status">
                    <Loader2 size={14} className="cx-skills-spin" aria-hidden="true" />
                    <span>{discoverBusyLabel}</span>
                    <button
                      type="button"
                      className="cx-discover-cancel-btn"
                      onClick={cancelDiscover}
                    >
                      <X size={13} aria-hidden="true" />
                      {tr("取消", "Cancel")}
                    </button>
                  </div>
                )}

                {!discoverLoading && lastSearchCatalog && !catalog?.searchRepos?.length && (
                  <div className="cx-discover-back-bar">
                    <button
                      type="button"
                      className="cx-discover-back-btn"
                      onClick={() => {
                        setDiscoverQuery(lastSearchCatalog.query);
                        setDiscoverRepo("");
                        setCatalog(lastSearchCatalog.catalog);
                        setLastSearchCatalog(null);
                        setDiscoverError("");
                        setDiscoverNotice("");
                      }}
                    >
                      <ArrowLeft size={14} aria-hidden="true" />
                      {tr(
                        `返回“${lastSearchCatalog.query}”的仓库搜索结果 (${lastSearchCatalog.catalog.searchRepos.length})`,
                        `Back to search results for “${lastSearchCatalog.query}” (${lastSearchCatalog.catalog.searchRepos.length})`,
                      )}
                    </button>
                  </div>
                )}

                {discoverError && (
                  <p className="cx-discover-msg cx-discover-msg--error" role="alert">
                    <AlertCircle size={15} /> {discoverError}
                  </p>
                )}
                {discoverNotice && (
                  <p className="cx-discover-msg cx-discover-msg--ok" role="status">
                    <Check size={15} /> {discoverNotice}
                  </p>
                )}

                <div className="cx-skills-list cx-discover-list">
                  {discoverLoading && !catalog ? (
                    <div className="cx-skills-empty cx-skills-empty--loading">
                      <Loader2 size={20} className="cx-skills-spin" />
                      <span>{tr("正在加载 Skills 目录…", "Loading Skills catalog…")}</span>
                    </div>
                  ) : (!catalog?.skills.length && !catalog?.searchRepos?.length) ? (
                    <div className="cx-skills-empty">
                      <Compass size={22} />
                      <span>{tr("没有匹配的 Skill 或仓库，试试更换关键词或直接输入 GitHub 仓库 owner/repo。", "No matching skills or repos found. Try another keyword or scan owner/repo directly.")}</span>
                    </div>
                  ) : (
                    <>
                      {catalog.searchRepos?.length ? (
                        <div className="cx-discover-section">
                          <h4 className="cx-discover-section-title">
                            {tr(`GitHub 相关仓库（共 ${catalog.searchRepos.length} 个，点击扫描内含 Skills）`, `GitHub repositories (${catalog.searchRepos.length}) — click to scan Skills`)}
                          </h4>
                          {catalog.searchRepos.map((repo) => {
                            const spec = `${repo.owner}/${repo.repo}`;
                            const isThisScanning = discoverBusyTarget === `repo:${spec}`;
                            return (
                              <article key={`repo-${spec}`} className="cx-discover-card">
                                <div className="cx-discover-card-copy">
                                  <div className="cx-discover-card-head">
                                    <strong>{spec}</strong>
                                    {repo.stars !== null && (
                                      <span className="cx-discover-stars" title={`GitHub Stars: ${repo.stars}`}>
                                        <Star size={11} aria-hidden="true" />
                                        {formatStars(repo.stars)}
                                      </span>
                                    )}
                                  </div>
                                  <p>{repo.description || tr("点击右侧扫描此仓库中的所有 SKILL.md", "Scan this repository for SKILL.md packages")}</p>
                                </div>
                                <div className="cx-discover-card-actions">
                                  <IconButton
                                    size="sm"
                                    variant="ghost"
                                    label={tr("在 GitHub 打开仓库", "Open on GitHub")}
                                    icon={<ExternalLink size={14} />}
                                    onClick={() => void invoke("open_url", { url: repo.htmlUrl })}
                                  />
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={discoverLoading}
                                    icon={isThisScanning ? <Loader2 size={14} className="cx-skills-spin" /> : undefined}
                                    onClick={() => {
                                      setDiscoverRepo(spec);
                                      void loadDiscover({
                                        query: "",
                                        repo: spec,
                                        repoBranch: repo.branch,
                                        repoStars: repo.stars,
                                        target: `repo:${spec}`,
                                        fromSearch: true,
                                      });
                                    }}
                                  >
                                    {isThisScanning ? tr("扫描中…", "Scanning…") : tr("扫描 Skills", "Scan Skills")}
                                  </Button>
                                </div>
                              </article>
                            );
                          })}
                        </div>
                      ) : null}

                      {catalog.skills.length > 0 && (
                        <div className="cx-discover-section">
                          {catalog.searchRepos?.length ? (
                            <h4 className="cx-discover-section-title">
                              {tr("精选 Skills", "Curated Skills")}
                            </h4>
                          ) : null}
                          {catalog.skills.map((item) => (
                            <article key={item.id} className="cx-discover-card">
                              <div className="cx-discover-card-copy">
                                <div className="cx-discover-card-head">
                                  <strong>{item.name}</strong>
                                  <span className="cx-discover-cat">{item.category}</span>
                                  {item.repoStars !== null && (
                                    <span className="cx-discover-stars" title={`GitHub Stars: ${item.repoStars}`}>
                                      <Star size={11} aria-hidden="true" />
                                      {formatStars(item.repoStars)}
                                    </span>
                                  )}
                                  <code>{item.directory}</code>
                                </div>
                                <p>{item.description || `${item.repoOwner}/${item.repoName}`}</p>
                              </div>
                              <div className="cx-discover-card-actions">
                                <IconButton
                                  size="sm"
                                  variant="ghost"
                                  label={tr("在 GitHub 查看源码", "View on GitHub")}
                                  icon={<ExternalLink size={14} />}
                                  onClick={() => void invoke("open_url", { url: item.sourceUrl })}
                                />
                                <Button
                                  size="sm"
                                  variant={item.installed ? "secondary" : "primary"}
                                  disabled={Boolean(installingId)}
                                  icon={
                                    installingId === item.id ? (
                                      <Loader2 size={14} className="cx-skills-spin" />
                                    ) : item.installed ? (
                                      <Check size={14} />
                                    ) : (
                                      <Download size={14} />
                                    )
                                  }
                                  onClick={() => void handleInstallOnlineSkill(item)}
                                >
                                  {installingId === item.id
                                    ? tr("安装中…", "Installing…")
                                    : item.installed
                                      ? tr("重新安装", "Reinstall")
                                      : tr("一键安装", "Install")}
                                </Button>
                              </div>
                            </article>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </section>
            ) : (
            <section
              id={`${tabId}-${activeTab}-panel`}
              role="tabpanel"
              aria-labelledby={`${tabId}-${activeTab}-tab`}
              className="cx-skills-list-panel"
            >
              <div className="cx-skills-list-head">
                <div>
                  {activeTab === "mcp" ? <PlugZap size={17} aria-hidden="true" /> : <PackageOpen size={17} aria-hidden="true" />}
                  <h3>{activeTab === "mcp" ? "MCP" : "Skills"}</h3>
                </div>
                <div className="cx-skills-list-tools">
                  <span>{copy.total(activeItems.length)}</span>
                  <Button variant="ghost" size="sm" icon={actionBusy === "exportSkillsMcp" ? <Loader2 className="cx-skills-spin" /> : <Download />}
                    title={copy.exportHint} disabled={anyBusy || activeItems.length === 0}
                    onClick={() => void onExport(activeTab)}>{copy.exportZip}</Button>
                </div>
              </div>

              <div className="cx-skills-list">
                {activeTab === "mcp" ? (
                  state.mcpServers.length === 0 ? (
                    <div className="cx-skills-empty"><PlugZap size={22} aria-hidden="true" /><span>{copy.noMcp}</span></div>
                  ) : state.mcpServers.map((server) => (
                    <McpRow
                      key={server.id}
                      server={server}
                      busy={actionBusy === `mcp:${server.id}`}
                      disabled={anyBusy}
                      copy={copy}
                      onToggle={onToggleMcp}
                      onEditNote={openNoteEditor}
                    />
                  ))
                ) : state.skills.length === 0 ? (
                  <div className="cx-skills-empty"><PackageOpen size={22} aria-hidden="true" /><span>{copy.noSkills}</span></div>
                ) : state.skills.map((skill) => (
                  <SkillRow
                    key={skill.id}
                    skill={skill}
                    busy={actionBusy === `skill:${skill.id}`}
                    disabled={anyBusy}
                    copy={copy}
                    onToggle={onToggleSkill}
                    onEditNote={openNoteEditor}
                  />
                ))}
              </div>
            </section>
            )}
          </PageTransition>

          {state.warnings.length > 0 && (
            <section className="cx-skills-warnings" aria-label={copy.warnings}>
              {state.warnings.map((warning, index) => (
                <p key={`${index}-${warning}`}><AlertCircle size={15} aria-hidden="true" />{warning}</p>
              ))}
            </section>
          )}
        </>
      )}

      <ModalShell
        open={importOpen}
        onClose={() => {
          if (!importBusy) onCloseImportPreview();
        }}
        title={copy.importTitle}
        description={copy.importDescription}
        closeLabel={copy.cancel}
        size="lg"
        closeOnBackdrop={!importBusy}
        closeOnEscape={!importBusy}
        showCloseButton={!importBusy}
        className="cx-skills-import-modal"
        bodyClassName="cx-skills-import-modal-body"
        footer={(
          <>
            <Button variant="secondary" onClick={onCloseImportPreview} disabled={importBusy}>
              {copy.cancel}
            </Button>
            <Button
              icon={importBusy ? <Loader2 className="cx-skills-spin" /> : <Download />}
              onClick={() => run(onConfirmImport)}
              disabled={importBusy || !importPreview || importPreview.skills.length + importPreview.mcpServers.length === 0}
            >
              {importBusy ? copy.importing : copy.confirmImport}
            </Button>
          </>
        )}
      >
        <ImportPreviewContent preview={importPreview} copy={copy} />
      </ModalShell>

      <ModalShell
        open={Boolean(noteTarget)}
        onClose={closeNoteEditor}
        title={copy.noteTitle}
        description={noteTarget ? copy.noteDescription(noteTarget.name) : undefined}
        closeLabel={copy.cancel}
        size="sm"
        closeOnBackdrop={!noteBusy}
        closeOnEscape={!noteBusy}
        showCloseButton={!noteBusy}
        className="cx-skills-note-modal"
        footer={(
          <>
            <Button variant="secondary" onClick={closeNoteEditor} disabled={noteBusy}>
              {copy.cancel}
            </Button>
            <Button
              icon={noteBusy ? <Loader2 className="cx-skills-spin" /> : <PencilLine />}
              onClick={() => void saveNote()}
              disabled={noteBusy}
            >
              {noteBusy ? copy.savingNote : copy.saveNote}
            </Button>
          </>
        )}
      >
        <label className="cx-skills-note-field">
          <span>{copy.noteLabel}</span>
          <textarea
            value={noteDraft}
            onChange={(event) => updateNoteDraft(event.target.value)}
            placeholder={copy.notePlaceholder}
            rows={5}
            disabled={noteBusy}
            data-initial-focus
          />
        </label>
        <div className="cx-skills-note-meta">
          <span>{copy.noteEmptyHint}</span>
          <span>{copy.noteCount(Array.from(noteDraft).length)}</span>
        </div>
      </ModalShell>
    </section>
  );
}, (prev, next) => (
  prev.active === false
  && next.active === false
  && !prev.importOpen
  && !next.importOpen
));
