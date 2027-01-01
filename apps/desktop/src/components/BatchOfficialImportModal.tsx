import { useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, CheckCircle2, FileUp, Loader2, Upload } from "lucide-react";
import { Button, ModalShell } from "./ui";
import {
  extractBatchOfficialAuthCandidates,
  MAX_BATCH_IMPORT_BYTES,
  MAX_BATCH_IMPORT_ITEMS,
  OfficialAuthImportError,
  type BatchOfficialImportCandidate,
} from "../officialAuthImport";
import type { CodexState, Lang, OfficialProfileSummary } from "../types";

type PreviewItem = {
  index: number;
  sourceName: string | null;
  suggestedName: string;
  status: "new" | "duplicate_existing" | "duplicate_in_batch" | "invalid";
  email: string | null;
  planType: string | null;
  existingProfileId: string | null;
  existingProfileName: string | null;
  error: string | null;
};

type ImportPreview = {
  items: PreviewItem[];
  newCount: number;
  duplicateCount: number;
  invalidCount: number;
};

type BatchImportResult = {
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  message: string;
  profiles: OfficialProfileSummary[];
  state: CodexState;
};

export function BatchOfficialImportModal({
  open,
  lang,
  configDir,
  onClose,
  onImported,
}: {
  open: boolean;
  lang: Lang;
  configDir: string;
  onClose: () => void;
  onImported: (result: BatchImportResult) => void | Promise<void>;
}) {
  const zh = lang === "zh";
  const tr = (cn: string, en: string) => (zh ? cn : en);
  const importErrorMessage = (err: unknown) => {
    if (err instanceof OfficialAuthImportError) {
      if (err.code === "too_large") return tr("批量导入内容总大小超过 8 MiB 限制。", "Batch import content exceeds the 8 MiB limit.");
      if (err.code === "too_many_items") return tr("单次最多批量导入 200 个官方账号。", "At most 200 official accounts can be imported at once.");
      return tr("粘贴内容不是有效的 JSON 对象或数组。", "Pasted content must be a valid JSON object or array.");
    }
    return err instanceof Error ? err.message : String(err);
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const [pasteText, setPasteText] = useState("");
  const [candidates, setCandidates] = useState<BatchOfficialImportCandidate[]>([]);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [onDuplicate, setOnDuplicate] = useState<"skip" | "update">("skip");
  const [busyAction, setBusyAction] = useState<"preview" | "import" | null>(null);
  const busy = busyAction !== null;
  const [error, setError] = useState("");

  const resetAll = () => {
    setPasteText("");
    setCandidates([]);
    setPreview(null);
    setOnDuplicate("skip");
    setError("");
  };

  const runPreview = async (items: BatchOfficialImportCandidate[]) => {
    if (!items.length) {
      setError(tr("没有解析到任何官方账号 JSON。", "No official account JSON items found."));
      return;
    }
    setBusyAction("preview");
    setError("");
    try {
      const res = await invoke<ImportPreview>("preview_official_profiles_import", {
        configDir: configDir || null,
        items,
      });
      setCandidates(items);
      setPreview(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleFilesSelected = async (files: FileList | null) => {
    if (!files?.length) return;
    setError("");
    const collected: BatchOfficialImportCandidate[] = [];
    const encoder = new TextEncoder();
    let collectedBytes = 0;
    try {
      for (const file of Array.from(files)) {
        if (file.size > MAX_BATCH_IMPORT_BYTES) {
          throw new OfficialAuthImportError("too_large");
        }
        const text = await file.text();
        const before = collected.length;
        try {
          collected.push(...extractBatchOfficialAuthCandidates(text, file.name));
        } catch (err) {
          // Bounds are hard refusals; only malformed content falls through
          // so the preview can mark that one file invalid.
          if (err instanceof OfficialAuthImportError && err.code !== "invalid_json" && err.code !== "unsupported_shape") throw err;
          collected.push({ sourceName: file.name, authJson: text });
        }
        if (collected.length > MAX_BATCH_IMPORT_ITEMS) {
          throw new OfficialAuthImportError("too_many_items");
        }
        // Check the aggregate bound as candidates are collected, so a large
        // selection is refused before every file's text is held at once.
        for (const item of collected.slice(before)) {
          collectedBytes += encoder.encode(item.authJson).byteLength;
          if (collectedBytes > MAX_BATCH_IMPORT_BYTES) {
            throw new OfficialAuthImportError("too_large");
          }
        }
      }
      await runPreview(collected);
    } catch (err) {
      // A refused selection must not leave an earlier preview importable.
      setCandidates([]);
      setPreview(null);
      setError(importErrorMessage(err));
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleParsePaste = async () => {
    try {
      const parsed = extractBatchOfficialAuthCandidates(pasteText, "pasted.json");
      await runPreview(parsed);
    } catch (err) {
      setCandidates([]);
      setPreview(null);
      setError(importErrorMessage(err));
    }
  };

  const updateCandidateName = (index: number, name: string) => {
    setCandidates((prev) =>
      prev.map((item, idx) => (idx === index ? { ...item, providerName: name } : item)),
    );
    setPreview((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((item) =>
              item.index === index ? { ...item, suggestedName: name } : item,
            ),
          }
        : prev,
    );
  };

  const handleConfirmImport = async () => {
    if (!candidates.length || busy) return;
    setBusyAction("import");
    setError("");
    try {
      const result = await invoke<BatchImportResult>("import_official_profiles", {
        configDir: configDir || null,
        items: candidates,
        onDuplicate,
      });
      await onImported(result);
      resetAll();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const actionableCount = preview
    ? preview.newCount +
      (onDuplicate === "update"
        ? preview.items.filter((i) => i.status === "duplicate_existing").length
        : 0)
    : 0;

  return (
    <ModalShell
      open={open}
      onClose={() => {
        if (!busy) {
          resetAll();
          onClose();
        }
      }}
      title={tr("批量导入官方账号 JSON", "Batch import official accounts")}
      description={tr(
        "一次选择多个 auth.json 文件，或粘贴 JSON 数组。系统会自动去重，且不会覆盖你当前正在使用的账号。",
        "Select multiple auth.json files or paste a JSON array. Duplicates are detected automatically and your active account stays untouched.",
      )}
      size="lg"
      closeLabel={tr("取消", "Cancel")}
      footer={(
        <>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => {
              resetAll();
              onClose();
            }}
          >
            {tr("取消", "Cancel")}
          </Button>
          {preview && (
            <Button
              disabled={busy || actionableCount === 0}
              icon={busyAction === "import" ? <Loader2 size={15} className="cx-page-spin" /> : <CheckCircle2 size={15} />}
              onClick={() => void handleConfirmImport()}
            >
              {busyAction === "import" ? tr("导入中…", "Importing…") : tr(`确认导入 (${actionableCount})`, `Import (${actionableCount})`)}
            </Button>
          )}
        </>
      )}
    >
      <div className="cx-batch-import">
        <div className="cx-batch-import-source">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".json,application/json"
            style={{ display: "none" }}
            onChange={(e) => void handleFilesSelected(e.currentTarget.files)}
          />
          <Button
            variant="secondary"
            icon={<FileUp size={15} />}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {tr("选择多个 .json 文件…", "Choose .json files…")}
          </Button>
          <span className="cx-batch-import-or">{tr("或直接粘贴 JSON / JSON 数组：", "or paste JSON / array:")}</span>
        </div>

        <textarea
          className="cx-batch-import-textarea"
          rows={4}
          spellCheck={false}
          disabled={busy}
          value={pasteText}
          onChange={(e) => setPasteText(e.target.value)}
          placeholder={tr(
            '支持粘贴单个 auth.json 或数组：[{"auth_mode":"chatgpt","tokens":{...}}, ...]',
            'Paste a single auth.json or JSON array: [{"auth_mode":"chatgpt","tokens":{...}}, ...]',
          )}
        />
        <div className="cx-batch-import-actions">
          <Button
            size="sm"
            variant="secondary"
            icon={busyAction === "preview" ? <Loader2 size={14} className="cx-page-spin" /> : <Upload size={14} />}
            disabled={busy || !pasteText.trim()}
            onClick={() => void handleParsePaste()}
          >
            {busyAction === "preview" ? tr("解析中…", "Parsing…") : tr("解析并预览", "Parse & preview")}
          </Button>
          {preview && (
            <div className="cx-batch-import-dup-mode">
              <span>{tr("遇到重复账号：", "On duplicates:")}</span>
              <button
                type="button"
                className={onDuplicate === "skip" ? "is-active" : ""}
                onClick={() => setOnDuplicate("skip")}
              >
                {tr("跳过（推荐）", "Skip (recommended)")}
              </button>
              <button
                type="button"
                className={onDuplicate === "update" ? "is-active" : ""}
                onClick={() => setOnDuplicate("update")}
              >
                {tr("更新凭证", "Update existing")}
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="cx-batch-import-error" role="alert">
            <AlertCircle size={15} />
            <span>{error}</span>
          </div>
        )}

        {preview && (
          <div className="cx-batch-import-preview">
            <div className="cx-batch-import-summary">
              <span className="is-new">{tr(`新增 ${preview.newCount}`, `${preview.newCount} new`)}</span>
              <span className="is-dup">{tr(`重复 ${preview.duplicateCount}`, `${preview.duplicateCount} duplicate`)}</span>
              <span className="is-bad">{tr(`无效 ${preview.invalidCount}`, `${preview.invalidCount} invalid`)}</span>
            </div>
            <ul className="cx-batch-import-list">
              {preview.items.map((item) => (
                <li key={item.index} className={`is-${item.status}`}>
                  <input
                    type="text"
                    value={item.suggestedName}
                    disabled={item.status === "invalid" || item.status === "duplicate_in_batch"}
                    onChange={(e) => updateCandidateName(item.index, e.target.value)}
                    aria-label={tr("账号名称", "Account name")}
                  />
                  <div className="cx-batch-import-meta">
                    <span>{item.email || item.sourceName || `#${item.index + 1}`}</span>
                    {item.planType && <small>{item.planType}</small>}
                    {item.error && <small className="is-error">{item.error}</small>}
                    {item.existingProfileName && (
                      <small>
                        {tr(`匹配已有：${item.existingProfileName}`, `Matches: ${item.existingProfileName}`)}
                      </small>
                    )}
                  </div>
                  <span className={`cx-batch-import-badge is-${item.status}`}>
                    {item.status === "new"
                      ? tr("新增", "New")
                      : item.status === "duplicate_existing"
                        ? onDuplicate === "update"
                          ? tr("将更新", "Update")
                          : tr("重复·跳过", "Duplicate")
                        : item.status === "duplicate_in_batch"
                          ? tr("批内重复", "In-batch dup")
                          : tr("无效", "Invalid")}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
