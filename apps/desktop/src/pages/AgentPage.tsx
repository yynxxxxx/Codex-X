import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  FolderGit2,
  FolderPlus,
  Loader2,
  PencilLine,
  Plus,
  Plug,
  RefreshCw,
  Save,
  Shield,
  Sparkles,
  Trash2,
  Webhook,
} from "lucide-react";
import { PageTransition } from "../components/PageTransition";
import {
  Button,
  ComboBox,
  IconButton,
  ModalShell,
  Select,
  Toggle,
  type SelectOption,
} from "../components/ui";
import type { Lang } from "../types";
import "../styles/agent-page.css";

type CustomAgentEntry = {
  id: string;
  filename: string;
  path: string;
  name: string;
  description: string;
  model: string | null;
  reasoningEffort: string | null;
  sandboxMode: string | null;
  instructions: string;
};

type CodexPluginEntry = { id: string; enabled: boolean };
type CodexHookEntry = { event: string; summary: string };

type AgentCenterState = {
  codexDir: string;
  agentsDir: string;
  sandboxMode: string;
  approvalPolicy: string;
  maxThreads: number | null;
  maxDepth: number | null;
  customAgents: CustomAgentEntry[];
  plugins: CodexPluginEntry[];
  hooks: CodexHookEntry[];
};

type ProjectWorkspaceSummary = {
  path: string;
  label: string;
  exists: boolean;
  hasCodexConfig: boolean;
  hasAgentsMd: boolean;
  model: string | null;
  sandboxMode: string | null;
  approvalPolicy: string | null;
  updatedAt: string;
};

type ProjectWorkspaceDetail = {
  path: string;
  label: string;
  exists: boolean;
  configPath: string;
  agentsPath: string;
  model: string;
  modelReasoningEffort: string;
  sandboxMode: string;
  approvalPolicy: string;
  agentsMd: string;
};

type AgentTemplate = {
  id: string;
  zhName: string;
  enName: string;
  zhDesc: string;
  enDesc: string;
  reasoningEffort: string;
  sandboxMode: string;
  instructionsZh: string;
  instructionsEn: string;
};

const SUBAGENT_TEMPLATES: readonly AgentTemplate[] = [
  {
    id: "explorer",
    zhName: "代码库探索员",
    enName: "Codebase Explorer",
    zhDesc: "只读快速定位调用链、模块结构与依赖关系",
    enDesc: "Read-only fast search across modules, call graphs, and configs",
    reasoningEffort: "medium",
    sandboxMode: "read-only",
    instructionsZh:
      "你是只读代码库探索专家。快速定位相关文件、核心符号和依赖关系，给出准确的文件路径、行号与精炼结论，不要修改任何文件。",
    instructionsEn:
      "You are a read-only codebase explorer. Locate relevant files, symbols, and call chains quickly and report exact paths and concise findings without editing files.",
  },
  {
    id: "reviewer",
    zhName: "代码与安全审查员",
    enName: "Code & Security Reviewer",
    zhDesc: "只读深度审查改动风险、边界 Bug 与安全隐患",
    enDesc: "Read-only deep audit for regressions, edge cases, and security flaws",
    reasoningEffort: "high",
    sandboxMode: "read-only",
    instructionsZh:
      "你是严格的代码审查与安全审计专家。重点检查空值/并发边界、权限校验、错误处理、回滚安全性与测试覆盖，按严重程度列出具体问题和修复建议，不直接修改文件。",
    instructionsEn:
      "You are a thorough code and security reviewer. Audit diffs for correctness, concurrency bugs, permission checks, error handling, and missing tests. Report concrete findings by severity without modifying files.",
  },
  {
    id: "worker",
    zhName: "独立实现执行员",
    enName: "Scoped Implementation Worker",
    zhDesc: "沙盒读写权限，专注按规格修改代码并补充测试",
    enDesc: "Workspace-write implementer focused on targeted edits and tests",
    reasoningEffort: "medium",
    sandboxMode: "workspace-write",
    instructionsZh:
      "你是专注落地的工程实现代理。严格按任务边界修改指定模块，遵循仓库现有代码风格，改动后运行相关测试并汇报实际验证结果。",
    instructionsEn:
      "You are a focused implementation worker. Make clean, minimal edits within your assigned scope following repository conventions, run relevant tests, and report verified outcomes.",
  },
];

const SECURITY_PRESETS = [
  {
    id: "readonly",
    sandboxMode: "read-only",
    approvalPolicy: "on-request",
    zhTitle: "只读审查",
    enTitle: "Read-only review",
    zhDesc: "只能读取代码与分析，无法修改文件，适合看代码和排错。",
    enDesc: "Inspect code only without editing files. Safest for exploration.",
  },
  {
    id: "safe",
    sandboxMode: "workspace-write",
    approvalPolicy: "on-request",
    zhTitle: "工作区安全写（推荐）",
    enTitle: "Workspace safe (recommended)",
    zhDesc: "允许在当前项目目录内写代码，高风险操作前先请求确认。",
    enDesc: "Edits files inside the workspace and asks before risky actions.",
  },
  {
    id: "auto",
    sandboxMode: "workspace-write",
    approvalPolicy: "never",
    zhTitle: "沙盒全自动",
    enTitle: "Sandbox full-auto",
    zhDesc: "项目沙盒内自动编辑并运行测试，减少中途弹窗确认。",
    enDesc: "Edits and runs tests automatically inside the workspace sandbox.",
  },
] as const;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AgentPage({
  lang,
  configDir,
  active = true,
  availableModels = [],
  onConfigChanged,
}: {
  lang: Lang;
  configDir: string;
  active?: boolean;
  availableModels?: readonly SelectOption[];
  onConfigChanged?: () => void | Promise<void>;
}) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const tabId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [subTab, setSubTab] = useState<"center" | "workspaces">("center");

  // --- Agent Center state ---
  const [center, setCenter] = useState<AgentCenterState | null>(null);
  const [centerLoading, setCenterLoading] = useState(false);
  const [centerSaving, setCenterSaving] = useState(false);
  const [sandboxMode, setSandboxMode] = useState("");
  const [approvalPolicy, setApprovalPolicy] = useState("");
  const [maxThreads, setMaxThreads] = useState("");
  const [maxDepth, setMaxDepth] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  // --- Custom Subagent modal state ---
  const [agentModalOpen, setAgentModalOpen] = useState(false);
  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [agentId, setAgentId] = useState("");
  const [agentName, setAgentName] = useState("");
  const [agentDesc, setAgentDesc] = useState("");
  const [agentModel, setAgentModel] = useState("");
  const [agentEffort, setAgentEffort] = useState("");
  const [agentSandbox, setAgentSandbox] = useState("");
  const [agentInstructions, setAgentInstructions] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);

  // --- Project Workspaces state ---
  const [workspaces, setWorkspaces] = useState<ProjectWorkspaceSummary[]>([]);
  const [wsLoading, setWsLoading] = useState(false);
  const [selectedWsPath, setSelectedWsPath] = useState<string | null>(null);
  const [wsDetail, setWsDetail] = useState<ProjectWorkspaceDetail | null>(null);
  const [wsSaving, setWsSaving] = useState(false);

  const hydrateCenter = (state: AgentCenterState) => {
    setCenter(state);
    setSandboxMode(state.sandboxMode || "");
    setApprovalPolicy(state.approvalPolicy || "");
    setMaxThreads(state.maxThreads ? String(state.maxThreads) : "");
    setMaxDepth(state.maxDepth ? String(state.maxDepth) : "");
  };

  const loadCenter = useCallback(async () => {
    setCenterLoading(true);
    setError("");
    try {
      const state = await invoke<AgentCenterState>("get_agent_center_state", {
        configDir: configDir || null,
      });
      hydrateCenter(state);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCenterLoading(false);
    }
  }, [configDir]);

  const loadWorkspaces = useCallback(async (keepPath?: string | null) => {
    setWsLoading(true);
    setError("");
    try {
      const list = await invoke<ProjectWorkspaceSummary[]>("list_project_workspaces");
      setWorkspaces(list);
      const target = keepPath ?? selectedWsPath ?? list[0]?.path ?? null;
      if (target && list.some((w) => w.path === target)) {
        setSelectedWsPath(target);
        const detail = await invoke<ProjectWorkspaceDetail>("get_project_workspace_detail", {
          path: target,
        });
        setWsDetail(detail);
      } else if (list.length > 0) {
        setSelectedWsPath(list[0].path);
        const detail = await invoke<ProjectWorkspaceDetail>("get_project_workspace_detail", {
          path: list[0].path,
        });
        setWsDetail(detail);
      } else {
        setSelectedWsPath(null);
        setWsDetail(null);
      }
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setWsLoading(false);
    }
  }, [selectedWsPath]);

  useEffect(() => {
    if (!active) return;
    if (subTab === "center") {
      void loadCenter();
    } else {
      void loadWorkspaces();
    }
  }, [active, subTab, configDir]);

  const saveRuntimeSettings = async () => {
    setCenterSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await invoke<AgentCenterState>("save_agent_runtime_settings", {
        configDir: configDir || null,
        input: {
          sandboxMode: sandboxMode || null,
          approvalPolicy: approvalPolicy || null,
          maxThreads: maxThreads.trim() ? Number(maxThreads) : null,
          maxDepth: maxDepth.trim() ? Number(maxDepth) : null,
        },
      });
      hydrateCenter(next);
      setNotice(tr("Agent 安全与多代理设置已保存并写入 config.toml。", "Agent security & concurrency settings saved to config.toml."));
      await onConfigChanged?.();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCenterSaving(false);
    }
  };

  const openNewAgentModal = (template?: AgentTemplate) => {
    setEditingAgentId(null);
    setAgentId(template?.id ?? "");
    setAgentName(template ? (zh ? template.zhName : template.enName) : "");
    setAgentDesc(template ? (zh ? template.zhDesc : template.enDesc) : "");
    setAgentModel("");
    setAgentEffort(template?.reasoningEffort ?? "");
    setAgentSandbox(template?.sandboxMode ?? "read-only");
    setAgentInstructions(template ? (zh ? template.instructionsZh : template.instructionsEn) : "");
    setAgentModalOpen(true);
  };

  const openEditAgentModal = (entry: CustomAgentEntry) => {
    setEditingAgentId(entry.id);
    setAgentId(entry.id);
    setAgentName(entry.name);
    setAgentDesc(entry.description);
    setAgentModel(entry.model ?? "");
    setAgentEffort(entry.reasoningEffort ?? "");
    setAgentSandbox(entry.sandboxMode ?? "");
    setAgentInstructions(entry.instructions);
    setAgentModalOpen(true);
  };

  const saveAgent = async () => {
    setAgentBusy(true);
    setError("");
    setNotice("");
    try {
      const next = await invoke<AgentCenterState>("save_custom_agent", {
        configDir: configDir || null,
        input: {
          id: agentId,
          name: agentName,
          description: agentDesc,
          model: agentModel.trim() || null,
          reasoningEffort: agentEffort || null,
          sandboxMode: agentSandbox || null,
          instructions: agentInstructions,
        },
      });
      hydrateCenter(next);
      setAgentModalOpen(false);
      setNotice(tr(`已保存 Subagent：${agentId}.toml`, `Saved subagent: ${agentId}.toml`));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setAgentBusy(false);
    }
  };

  const deleteAgent = async (id: string) => {
    setCenterSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await invoke<AgentCenterState>("delete_custom_agent", {
        configDir: configDir || null,
        id,
      });
      hydrateCenter(next);
      setNotice(tr(`已移除 Subagent：${id}.toml`, `Removed subagent: ${id}.toml`));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCenterSaving(false);
    }
  };

  const togglePlugin = async (pluginId: string, enabled: boolean) => {
    setCenterSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await invoke<AgentCenterState>("toggle_codex_plugin", {
        configDir: configDir || null,
        pluginId,
        enabled,
      });
      hydrateCenter(next);
      setNotice(
        enabled
          ? tr(`已启用插件 ${pluginId}`, `Enabled plugin ${pluginId}`)
          : tr(`已停用插件 ${pluginId}`, `Disabled plugin ${pluginId}`),
      );
      await onConfigChanged?.();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setCenterSaving(false);
    }
  };

  const handleAddProjectFolder = async () => {
    setError("");
    setNotice("");
    try {
      const folder = await invoke<string | null>("pick_project_workspace_dir");
      if (!folder) return;
      const detail = await invoke<ProjectWorkspaceDetail>("add_project_workspace", {
        path: folder,
        label: null,
      });
      await loadWorkspaces(detail.path);
      setNotice(tr(`已添加项目工作区：${detail.label}`, `Added project workspace: ${detail.label}`));
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const handleSelectWorkspace = async (path: string) => {
    setSelectedWsPath(path);
    setError("");
    setNotice("");
    try {
      const detail = await invoke<ProjectWorkspaceDetail>("get_project_workspace_detail", { path });
      setWsDetail(detail);
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const handleRemoveWorkspace = async (path: string) => {
    setError("");
    setNotice("");
    try {
      await invoke("remove_project_workspace", { path });
      await loadWorkspaces(selectedWsPath === path ? null : selectedWsPath);
      setNotice(tr("已从工作区列表移除（项目内的文件未被删除）。", "Removed from list (project files remain untouched)."));
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const handleSaveWorkspace = async () => {
    if (!wsDetail) return;
    setWsSaving(true);
    setError("");
    setNotice("");
    try {
      const saved = await invoke<ProjectWorkspaceDetail>("save_project_workspace_config", {
        input: {
          path: wsDetail.path,
          label: wsDetail.label,
          model: wsDetail.model || null,
          modelReasoningEffort: wsDetail.modelReasoningEffort || null,
          sandboxMode: wsDetail.sandboxMode || null,
          approvalPolicy: wsDetail.approvalPolicy || null,
          agentsMd: wsDetail.agentsMd,
        },
      });
      setWsDetail(saved);
      await loadWorkspaces(saved.path);
      setNotice(tr("项目级 .codex/config.toml 与 AGENTS.md 已保存。", "Saved project .codex/config.toml & AGENTS.md."));
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setWsSaving(false);
    }
  };

  const globalSandboxOptions = useMemo<SelectOption[]>(() => [
    { value: "", label: tr("跟随 Codex 默认", "Codex default") },
    { value: "read-only", label: tr("read-only（仅只读）", "read-only"), description: tr("只允许读取与分析，禁止写入文件", "Inspect code without writing files") },
    { value: "workspace-write", label: tr("workspace-write（工作区读写）", "workspace-write"), description: tr("仅在当前项目目录内读写文件", "Write files inside the project directory") },
    { value: "danger-full-access", label: tr("danger-full-access（完全访问，慎用）", "danger-full-access (caution)"), description: tr("放开系统级读写与命令执行权限", "Unrestricted file & shell access") },
  ], [zh]);

  const workspaceSandboxOptions = useMemo<SelectOption[]>(() => [
    { value: "", label: tr("跟随全局默认", "Inherit global") },
    { value: "read-only", label: tr("read-only（只读）", "read-only") },
    { value: "workspace-write", label: tr("workspace-write（工作区读写）", "workspace-write") },
    { value: "danger-full-access", label: tr("danger-full-access（完全访问，慎用）", "danger-full-access (caution)") },
  ], [zh]);

  const subagentSandboxOptions = useMemo<SelectOption[]>(() => [
    { value: "", label: tr("跟随默认", "Default") },
    { value: "read-only", label: tr("read-only（只读）", "read-only"), description: tr("适合探索与审查类子代理", "Recommended for explorer/reviewer roles") },
    { value: "workspace-write", label: tr("workspace-write（工作区读写）", "workspace-write"), description: tr("适合编码与改文件子代理", "Recommended for implementation workers") },
  ], [zh]);

  const globalApprovalOptions = useMemo<SelectOption[]>(() => [
    { value: "", label: tr("跟随 Codex 默认", "Codex default") },
    { value: "untrusted", label: tr("untrusted（非信任命令均询问）", "untrusted") },
    { value: "on-request", label: tr("on-request（需要时询问，推荐）", "on-request (recommended)") },
    { value: "on-failure", label: tr("on-failure（仅失败后询问）", "on-failure") },
    { value: "never", label: tr("never（全自动不询问）", "never (full auto)") },
  ], [zh]);

  const workspaceApprovalOptions = useMemo<SelectOption[]>(() => [
    { value: "", label: tr("跟随全局默认", "Inherit global") },
    { value: "untrusted", label: "untrusted" },
    { value: "on-request", label: tr("on-request（按需询问）", "on-request") },
    { value: "on-failure", label: "on-failure" },
    { value: "never", label: tr("never（沙盒自动）", "never") },
  ], [zh]);

  const effortOptions = useMemo<SelectOption[]>(() => [
    { value: "", label: tr("跟随默认", "Default") },
    { value: "minimal", label: "minimal", description: tr("极快响应，低推理耗时", "Fastest, minimal reasoning") },
    { value: "low", label: "low", description: tr("轻量推理，适合简单检索", "Light reasoning for quick tasks") },
    { value: "medium", label: "medium", description: tr("速度与质量均衡（推荐）", "Balanced speed & depth (recommended)") },
    { value: "high", label: "high", description: tr("深度推理，适合审查与复杂排错", "Deep reasoning for complex debugging") },
    { value: "xhigh", label: "xhigh", description: tr("最高推理深度，耗时更长", "Maximum reasoning depth") },
  ], [zh]);

  const subagentModelOptions = useMemo<SelectOption[]>(() => [
    {
      value: "",
      label: tr("跟随主模型（留空）", "Follow main model (blank)"),
      description: tr("不单独指定模型，自动继承主会话模型", "Inherit active session model automatically"),
    },
    ...availableModels,
  ], [availableModels, zh]);

  const workspaceModelOptions = useMemo<SelectOption[]>(() => [
    {
      value: "",
      label: tr("跟随全局默认（留空）", "Inherit global model (blank)"),
      description: tr("不写入项目专用 model 覆盖", "Use global default model"),
    },
    ...availableModels,
  ], [availableModels, zh]);

  return (
    <section className="cx-utility cx-page cx-agent-page">
      <header className="cx-agent-header">
        <div>
          <p className="cx-agent-eyebrow">
            <Bot size={14} aria-hidden="true" />
            {tr("AGENT & WORKSPACES", "AGENT & WORKSPACES")}
          </p>
          <h2>{tr("Agent 能力中心与项目工作区", "Agent Center & Project Workspaces")}</h2>
          <span>
            {tr(
              "可视化管理 Codex 沙盒权限、自定义 Subagents，以及为不同代码仓库配置互不干扰的专属 .codex/ 规则。",
              "Visually manage Codex sandbox & subagent defaults, plus isolated per-project .codex/ overrides and AGENTS.md.",
            )}
          </span>
        </div>
        <IconButton
          size="sm"
          label={tr("刷新", "Refresh")}
          icon={<RefreshCw size={16} className={centerLoading || wsLoading ? "cx-page-spin" : ""} />}
          onClick={() => (subTab === "center" ? void loadCenter() : void loadWorkspaces())}
        />
      </header>

      <div className="cx-settings-tabs cx-agent-tabs-bar" role="tablist" aria-label={tr("Agent 与项目工作区", "Agent and workspaces")}>
        {(["center", "workspaces"] as const).map((value, index, tabs) => {
          const Icon = value === "center" ? Bot : FolderGit2;
          const label = value === "center"
            ? tr("Agent 能力中心（全局）", "Agent Center (Global)")
            : tr("项目工作区（.codex/）", "Project Workspaces (.codex/)");
          return (
            <button
              key={value}
              ref={(el) => { tabRefs.current[index] = el; }}
              type="button"
              role="tab"
              id={`${tabId}-${value}-tab`}
              aria-controls={`${tabId}-${value}-panel`}
              aria-selected={subTab === value}
              tabIndex={subTab === value ? 0 : -1}
              className="cx-settings-tab"
              onClick={() => { setSubTab(value); setNotice(""); setError(""); }}
              onKeyDown={(event) => {
                if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                event.preventDefault();
                const next = event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? tabs.length - 1
                    : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
                tabRefs.current[next]?.click();
                tabRefs.current[next]?.focus();
              }}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="cx-agent-banner cx-agent-banner--error" role="alert">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="cx-agent-banner cx-agent-banner--ok" role="status">
          <CheckCircle2 size={16} />
          <span>{notice}</span>
        </div>
      )}

      <PageTransition pageKey={`agent:${subTab}`}>
      {subTab === "center" ? (
        <div className="cx-agent-stack" role="tabpanel" id={`${tabId}-center-panel`} aria-labelledby={`${tabId}-center-tab`}>
          {/* Card 1: Security & Concurrency */}
          <section className="cx-agent-card">
            <div className="cx-agent-card-head">
              <div>
                <h3><Shield size={16} />{tr("安全沙盒与多代理并发", "Security sandbox & multi-agent concurrency")}</h3>
                <p>
                  {tr(
                    "一键套用安全预设即可，无需手写 TOML。更改会自动备份并写入全局 config.toml。",
                    "Pick a clear preset instead of hand-editing TOML. Saves safely with automatic backup.",
                  )}
                </p>
              </div>
              <Button
                size="sm"
                icon={centerSaving ? <Loader2 size={14} className="cx-page-spin" /> : <Save size={14} />}
                disabled={centerSaving || centerLoading}
                onClick={() => void saveRuntimeSettings()}
              >
                {tr("保存设置", "Save settings")}
              </Button>
            </div>

            <div className="cx-agent-preset-grid">
              {SECURITY_PRESETS.map((preset) => {
                const selected =
                  sandboxMode === preset.sandboxMode && approvalPolicy === preset.approvalPolicy;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`cx-agent-preset${selected ? " is-selected" : ""}`}
                    onClick={() => {
                      setSandboxMode(preset.sandboxMode);
                      setApprovalPolicy(preset.approvalPolicy);
                    }}
                  >
                    <strong>{zh ? preset.zhTitle : preset.enTitle}</strong>
                    <small>{zh ? preset.zhDesc : preset.enDesc}</small>
                  </button>
                );
              })}
            </div>

            <div className="cx-agent-form-grid">
              <div className="cx-agent-field">
                <label className="cx-agent-field-label" htmlFor={`${tabId}-global-sandbox`}>
                  {tr("沙盒模式 (sandbox_mode)", "Sandbox mode")}
                </label>
                <Select
                  id={`${tabId}-global-sandbox`}
                  value={sandboxMode}
                  onValueChange={setSandboxMode}
                  options={globalSandboxOptions}
                  aria-label={tr("沙盒模式", "Sandbox mode")}
                />
              </div>
              <div className="cx-agent-field">
                <label className="cx-agent-field-label" htmlFor={`${tabId}-global-approval`}>
                  {tr("操作审批策略 (approval_policy)", "Approval policy")}
                </label>
                <Select
                  id={`${tabId}-global-approval`}
                  value={approvalPolicy}
                  onValueChange={setApprovalPolicy}
                  options={globalApprovalOptions}
                  aria-label={tr("操作审批策略", "Approval policy")}
                />
              </div>
              <div className="cx-agent-field">
                <label className="cx-agent-field-label" htmlFor={`${tabId}-max-threads`}>
                  {tr("最大并发子代理数 (agents.max_threads)", "Max concurrent subagents")}
                </label>
                <input
                  id={`${tabId}-max-threads`}
                  type="number"
                  min={1}
                  max={32}
                  placeholder={tr("默认（留空跟随官方）", "Default (leave blank)")}
                  value={maxThreads}
                  onChange={(e) => setMaxThreads(e.target.value)}
                />
              </div>
              <div className="cx-agent-field">
                <label className="cx-agent-field-label" htmlFor={`${tabId}-max-depth`}>
                  {tr("最大嵌套层级 (agents.max_depth)", "Max nesting depth")}
                </label>
                <input
                  id={`${tabId}-max-depth`}
                  type="number"
                  min={1}
                  max={8}
                  placeholder={tr("默认（如 1 或 2）", "Default (e.g. 1 or 2)")}
                  value={maxDepth}
                  onChange={(e) => setMaxDepth(e.target.value)}
                />
              </div>
            </div>
          </section>

          {/* Card 2: Custom Subagents */}
          <section className="cx-agent-card">
            <div className="cx-agent-card-head">
              <div>
                <h3><Sparkles size={16} />{tr("自定义 Subagents 角色", "Custom Subagents")}</h3>
                <p>
                  {tr(
                    `保存在 ${center?.agentsDir || "~/.codex/agents"}/*.toml。你可以直接点选下方推荐模板一键创建，或新建自己的专属角色。`,
                    `Stored in ${center?.agentsDir || "~/.codex/agents"}/*.toml. Start from a template below or create a custom role.`,
                  )}
                </p>
              </div>
              <Button size="sm" icon={<Plus size={14} />} onClick={() => openNewAgentModal()}>
                {tr("新建角色", "New subagent")}
              </Button>
            </div>

            <div className="cx-agent-templates">
              <span>{tr("常用模板一键添加：", "Quick starter templates:")}</span>
              {SUBAGENT_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="cx-agent-template-chip"
                  onClick={() => openNewAgentModal(tpl)}
                >
                  <Plus size={13} />
                  <strong>{zh ? tpl.zhName : tpl.enName}</strong>
                  <small>{tpl.id}</small>
                </button>
              ))}
            </div>

            {!center?.customAgents.length ? (
              <div className="cx-agent-empty">
                {tr(
                  "当前还没有自定义 Subagent。点击上方任意推荐模板（如“代码与安全审查员”）即可 10 秒创建。",
                  "No custom subagents yet. Click any starter template above to create one in seconds.",
                )}
              </div>
            ) : (
              <div className="cx-agent-list">
                {center.customAgents.map((entry) => (
                  <article key={entry.id} className="cx-agent-item">
                    <div className="cx-agent-item-copy">
                      <div className="cx-agent-item-title">
                        <strong>{entry.name}</strong>
                        <code>{entry.filename}</code>
                        {entry.sandboxMode && <span className="cx-agent-tag">{entry.sandboxMode}</span>}
                        {entry.reasoningEffort && <span className="cx-agent-tag">{entry.reasoningEffort}</span>}
                      </div>
                      <p>{entry.description || entry.instructions.slice(0, 110)}</p>
                    </div>
                    <div className="cx-agent-item-actions">
                      <IconButton
                        size="sm"
                        label={tr("编辑", "Edit")}
                        icon={<PencilLine size={15} />}
                        onClick={() => openEditAgentModal(entry)}
                      />
                      <IconButton
                        size="sm"
                        variant="ghost"
                        label={tr("删除", "Delete")}
                        icon={<Trash2 size={15} />}
                        onClick={() => void deleteAgent(entry.id)}
                      />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* Card 3: Plugins & Hooks */}
          <section className="cx-agent-card">
            <div className="cx-agent-card-head">
              <div>
                <h3><Plug size={16} />{tr("Codex 插件与钩子概览", "Codex Plugins & Hooks")}</h3>
                <p>
                  {tr(
                    "展示全局 config.toml 中已配置的 [plugins.*] 开关和 [hooks] / notify 钩子状态。",
                    "Displays [plugins.*] toggles and [hooks] / notify entries detected in your config.toml.",
                  )}
                </p>
              </div>
            </div>
            <div className="cx-agent-split">
              <div>
                <h4><Plug size={14} />{tr("插件列表", "Plugins")}</h4>
                {!center?.plugins.length ? (
                  <p className="cx-agent-muted">
                    {tr("当前 config.toml 中暂无 [plugins.*] 配置。", "No [plugins.*] entries found in config.toml.")}
                  </p>
                ) : (
                  <ul className="cx-agent-simple-list">
                    {center.plugins.map((plugin) => (
                      <li key={plugin.id}>
                        <span>{plugin.id}</span>
                        <Toggle
                          checked={plugin.enabled}
                          disabled={centerSaving}
                          aria-label={plugin.id}
                          onCheckedChange={(checked) => void togglePlugin(plugin.id, checked)}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <h4><Webhook size={14} />{tr("已配置钩子 (Hooks / Notify)", "Configured Hooks / Notify")}</h4>
                {!center?.hooks.length ? (
                  <p className="cx-agent-muted">
                    {tr("当前未配置任务通知或自定义 Hook。", "No hooks or notify triggers configured.")}
                  </p>
                ) : (
                  <ul className="cx-agent-simple-list">
                    {center.hooks.map((hook) => (
                      <li key={hook.event}>
                        <strong>{hook.event}</strong>
                        <code>{hook.summary}</code>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </section>
        </div>
      ) : (
        <div className="cx-agent-stack" role="tabpanel" id={`${tabId}-workspaces-panel`} aria-labelledby={`${tabId}-workspaces-tab`}>
          <div className="cx-agent-scope-note">
            <FolderGit2 size={18} />
            <div>
              <strong>{tr("什么是项目工作区（.codex/）？", "What are Project Workspaces (.codex/)?")}</strong>
              <p>
                {tr(
                  "当你同时开发多个项目（例如公司仓库用只读+安全规范、个人仓库用全自动+专属模型），可以在这里为每个项目单独管理 <项目>/.codex/config.toml 和 <项目>/AGENTS.md。它只对该项目生效，不会修改你的全局配置；从下方列表移除也绝不会删除项目文件。",
                  "Manage <project>/.codex/config.toml and <project>/AGENTS.md per repository. Overrides apply only inside that project without touching global ~/.codex/. Removing a workspace here never deletes any project files.",
                )}
              </p>
            </div>
            <Button size="sm" icon={<FolderPlus size={15} />} onClick={() => void handleAddProjectFolder()}>
              {tr("添加项目目录", "Add project folder")}
            </Button>
          </div>

          <div className="cx-workspace-layout">
            <aside className="cx-workspace-list">
              {workspaces.length === 0 ? (
                <div className="cx-agent-empty">
                  {tr(
                    "还没有添加项目。点击右上角“添加项目目录”选择本地代码仓库即可开始。",
                    "No projects added yet. Click “Add project folder” to pick a local repository.",
                  )}
                </div>
              ) : (
                workspaces.map((ws) => (
                  <div
                    key={ws.path}
                    className={`cx-workspace-item${selectedWsPath === ws.path ? " is-selected" : ""}`}
                    onClick={() => void handleSelectWorkspace(ws.path)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        void handleSelectWorkspace(ws.path);
                      }
                    }}
                  >
                    <div className="cx-workspace-item-copy">
                      <strong>{ws.label}</strong>
                      <small title={ws.path}>{ws.path}</small>
                      <div className="cx-workspace-badges">
                        {ws.hasCodexConfig && <span>.codex</span>}
                        {ws.hasAgentsMd && <span>AGENTS.md</span>}
                        {!ws.exists && <span className="is-missing">{tr("目录不存在", "Missing")}</span>}
                      </div>
                    </div>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      label={tr("从列表移除", "Remove from list")}
                      icon={<Trash2 size={14} />}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveWorkspace(ws.path);
                      }}
                    />
                  </div>
                ))
              )}
            </aside>

            <section className="cx-agent-card cx-workspace-editor">
              {!wsDetail ? (
                <div className="cx-agent-empty">
                  {tr("从左侧选择一个项目，或先添加一个项目目录。", "Select a project on the left or add a new project folder.")}
                </div>
              ) : (
                <>
                  <div className="cx-agent-card-head">
                    <div>
                      <h3>{wsDetail.label}</h3>
                      <p title={wsDetail.path}>{wsDetail.path}</p>
                    </div>
                    <Button
                      size="sm"
                      icon={wsSaving ? <Loader2 size={14} className="cx-page-spin" /> : <Save size={14} />}
                      disabled={wsSaving}
                      onClick={() => void handleSaveWorkspace()}
                    >
                      {wsSaving ? tr("保存中…", "Saving…") : tr("保存项目配置", "Save project config")}
                    </Button>
                  </div>

                  <div className="cx-agent-form-grid">
                    <div className="cx-agent-field">
                      <label className="cx-agent-field-label" htmlFor={`${tabId}-ws-label`}>
                        {tr("工作区备注名称", "Workspace label")}
                      </label>
                      <input
                        id={`${tabId}-ws-label`}
                        value={wsDetail.label}
                        onChange={(e) => setWsDetail({ ...wsDetail, label: e.target.value })}
                      />
                    </div>
                    <div className="cx-agent-field">
                      <label className="cx-agent-field-label" htmlFor={`${tabId}-ws-model`}>
                        {tr("项目专用模型（留空则跟随全局）", "Project model (blank = global)")}
                      </label>
                      <ComboBox
                        id={`${tabId}-ws-model`}
                        value={wsDetail.model}
                        onValueChange={(value) => setWsDetail({ ...wsDetail, model: value })}
                        options={workspaceModelOptions}
                        placeholder={tr("留空跟随全局，或选择 / 输入模型", "Blank = global, or pick/type model")}
                        emptyText={tr("未匹配预设模型，可直接输入自定义模型名", "No preset match — type any custom model")}
                        aria-label={tr("项目专用模型", "Project model")}
                      />
                    </div>
                    <div className="cx-agent-field">
                      <label className="cx-agent-field-label" htmlFor={`${tabId}-ws-effort`}>
                        {tr("项目推理强度", "Reasoning effort")}
                      </label>
                      <Select
                        id={`${tabId}-ws-effort`}
                        value={wsDetail.modelReasoningEffort}
                        onValueChange={(value) => setWsDetail({ ...wsDetail, modelReasoningEffort: value })}
                        options={effortOptions}
                        aria-label={tr("项目推理强度", "Reasoning effort")}
                      />
                    </div>
                    <div className="cx-agent-field">
                      <label className="cx-agent-field-label" htmlFor={`${tabId}-ws-sandbox`}>
                        {tr("项目沙盒权限", "Project sandbox")}
                      </label>
                      <Select
                        id={`${tabId}-ws-sandbox`}
                        value={wsDetail.sandboxMode}
                        onValueChange={(value) => setWsDetail({ ...wsDetail, sandboxMode: value })}
                        options={workspaceSandboxOptions}
                        aria-label={tr("项目沙盒权限", "Project sandbox")}
                      />
                    </div>
                    <div className="cx-agent-field">
                      <label className="cx-agent-field-label" htmlFor={`${tabId}-ws-approval`}>
                        {tr("项目审批策略", "Project approval policy")}
                      </label>
                      <Select
                        id={`${tabId}-ws-approval`}
                        value={wsDetail.approvalPolicy}
                        onValueChange={(value) => setWsDetail({ ...wsDetail, approvalPolicy: value })}
                        options={workspaceApprovalOptions}
                        aria-label={tr("项目审批策略", "Project approval policy")}
                      />
                    </div>
                  </div>

                  <div className="cx-workspace-agents-editor">
                    <div className="cx-workspace-agents-head">
                      <label htmlFor="cx-ws-agents-md">
                        {tr("项目专属指令（写入项目根目录 AGENTS.md）", "Project instructions (<project>/AGENTS.md)")}
                      </label>
                      {!wsDetail.agentsMd.trim() && (
                        <button
                          type="button"
                          className="cx-workspace-starter-btn"
                          onClick={() =>
                            setWsDetail({
                              ...wsDetail,
                              agentsMd: zh
                                ? "# 项目协作约定\n\n- 改动前先阅读相关模块与现有测试。\n- 提交修改前请运行测试与类型检查，确保零报错。\n- 不要修改无关文件或覆盖用户未提交的更改。\n"
                                : "# Project Guidelines\n\n- Read existing modules and tests before editing.\n- Run unit tests and typecheck before finishing.\n- Keep changes minimal and scoped to the request.\n",
                            })
                          }
                        >
                          {tr("填入常用模板", "Insert starter template")}
                        </button>
                      )}
                    </div>
                    <textarea
                      id="cx-ws-agents-md"
                      rows={8}
                      spellCheck={false}
                      value={wsDetail.agentsMd}
                      onChange={(e) => setWsDetail({ ...wsDetail, agentsMd: e.target.value })}
                      placeholder={tr(
                        "在这里写只针对本项目的架构说明、测试命令、代码规范等；留空保存则移除该项目 AGENTS.md。",
                        "Write project-specific conventions, build/test commands, or architecture notes here.",
                      )}
                    />
                  </div>
                </>
              )}
            </section>
          </div>
        </div>
      )}
      </PageTransition>

      {/* Custom Subagent Editor Modal */}
      <ModalShell
        open={agentModalOpen}
        onClose={() => { if (!agentBusy) setAgentModalOpen(false); }}
        title={
          editingAgentId
            ? tr(`编辑 Subagent：${editingAgentId}`, `Edit Subagent: ${editingAgentId}`)
            : tr("新建自定义 Subagent", "Create Custom Subagent")
        }
        description={tr(
          "保存为 ~/.codex/agents/<标识>.toml，Codex 在多代理协作时可直接按角色调用。",
          "Saved as ~/.codex/agents/<id>.toml so Codex can invoke this role during multi-agent workflows.",
        )}
        size="lg"
        closeLabel={tr("取消", "Cancel")}
        footer={(
          <>
            <Button variant="secondary" disabled={agentBusy} onClick={() => setAgentModalOpen(false)}>
              {tr("取消", "Cancel")}
            </Button>
            <Button
              disabled={agentBusy || !agentId.trim() || !agentName.trim() || !agentInstructions.trim()}
              icon={agentBusy ? <Loader2 size={15} className="cx-page-spin" /> : <Save size={15} />}
              onClick={() => void saveAgent()}
            >
              {agentBusy ? tr("保存中…", "Saving…") : tr("保存角色", "Save role")}
            </Button>
          </>
        )}
      >
        <div className="cx-agent-modal-form">
          <div className="cx-agent-form-grid">
            <div className="cx-agent-field">
              <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-id`}>
                {tr("角色标识（英文，即文件名）", "Role ID (ASCII filename)")}
              </label>
              <input
                id={`${tabId}-agent-id`}
                value={agentId}
                disabled={Boolean(editingAgentId)}
                placeholder="reviewer / explorer / worker"
                spellCheck={false}
                onChange={(e) => setAgentId(e.target.value)}
              />
            </div>
            <div className="cx-agent-field">
              <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-name`}>
                {tr("显示名称", "Display name")}
              </label>
              <input
                id={`${tabId}-agent-name`}
                value={agentName}
                placeholder={tr("例如：代码与安全审查员", "e.g. Code Reviewer")}
                onChange={(e) => setAgentName(e.target.value)}
              />
            </div>
            <div className="cx-agent-field">
              <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-model`}>
                {tr("指定模型（可选，留空跟随主模型）", "Model override (optional)")}
              </label>
              <ComboBox
                id={`${tabId}-agent-model`}
                value={agentModel}
                onValueChange={setAgentModel}
                options={subagentModelOptions}
                placeholder={tr("留空跟随主模型，或点选 / 输入模型", "Blank = main model, or pick/type")}
                emptyText={tr("未匹配预设模型，可直接输入自定义模型名", "No preset match — type any custom model")}
                aria-label={tr("指定模型", "Model override")}
              />
            </div>
            <div className="cx-agent-field">
              <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-effort`}>
                {tr("推理强度", "Reasoning effort")}
              </label>
              <Select
                id={`${tabId}-agent-effort`}
                value={agentEffort}
                onValueChange={setAgentEffort}
                options={effortOptions}
                aria-label={tr("推理强度", "Reasoning effort")}
              />
            </div>
            <div className="cx-agent-field">
              <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-sandbox`}>
                {tr("沙盒权限", "Sandbox mode")}
              </label>
              <Select
                id={`${tabId}-agent-sandbox`}
                value={agentSandbox}
                onValueChange={setAgentSandbox}
                options={subagentSandboxOptions}
                aria-label={tr("沙盒权限", "Sandbox mode")}
              />
            </div>
            <div className="cx-agent-field">
              <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-desc`}>
                {tr("一句话用途说明", "Short description")}
              </label>
              <input
                id={`${tabId}-agent-desc`}
                value={agentDesc}
                placeholder={tr("何时调用此子代理", "When Codex should invoke this subagent")}
                onChange={(e) => setAgentDesc(e.target.value)}
              />
            </div>
          </div>
          <div className="cx-agent-modal-textarea">
            <label className="cx-agent-field-label" htmlFor={`${tabId}-agent-instructions`}>
              {tr("角色核心指令 (developer_instructions)", "Role instructions (developer_instructions)")}
            </label>
            <textarea
              id={`${tabId}-agent-instructions`}
              rows={6}
              value={agentInstructions}
              onChange={(e) => setAgentInstructions(e.target.value)}
              placeholder={tr("描述这个子代理的职责、边界与输出要求…", "Describe this subagent's mission, guardrails, and expected output…")}
            />
          </div>
        </div>
      </ModalShell>
    </section>
  );
}
