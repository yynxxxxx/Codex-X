export const MAX_AUTH_IMPORT_BYTES = 1024 * 1024;
// Mirror the native batch bounds so oversized input is refused before it is
// parsed in the renderer or copied across IPC to the preview command.
export const MAX_BATCH_IMPORT_ITEMS = 200;
export const MAX_BATCH_IMPORT_BYTES = 8 * 1024 * 1024;
type ImportErrorCode = "too_large" | "too_many_items" | "invalid_text" | "invalid_json" | "unsupported_shape";

export class OfficialAuthImportError extends Error {
  readonly code: ImportErrorCode;
  constructor(code: ImportErrorCode) {
    super(code);
    this.name = "OfficialAuthImportError";
    this.code = code;
  }
}

export function parseOfficialAuthImport(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_AUTH_IMPORT_BYTES) throw new OfficialAuthImportError("too_large");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "").trim(); }
  catch { throw new OfficialAuthImportError("invalid_text"); }
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new OfficialAuthImportError("invalid_json"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new OfficialAuthImportError("unsupported_shape");
  const auth = value as Record<string, unknown>;
  const tokens = auth.tokens && typeof auth.tokens === "object" && !Array.isArray(auth.tokens)
    ? auth.tokens as Record<string, unknown> : null;
  const nonempty = (value: unknown) => typeof value === "string" && Boolean(value.trim());
  if (["base_url", "baseUrl", "api_base", "endpoint"].some(key => Object.prototype.hasOwnProperty.call(auth, key))
    || !(nonempty(auth.OPENAI_API_KEY) || (tokens && [tokens.access_token, tokens.id_token, tokens.refresh_token].some(nonempty)))) {
    throw new OfficialAuthImportError("unsupported_shape");
  }
  // Only load the editor draft. The existing save command validates credentials.
  return text;
}

export async function readOfficialAuthImport(file: Pick<File, "size" | "arrayBuffer">): Promise<string> {
  if (file.size > MAX_AUTH_IMPORT_BYTES) throw new OfficialAuthImportError("too_large");
  return parseOfficialAuthImport(new Uint8Array(await file.arrayBuffer()));
}

export type BatchOfficialImportCandidate = {
  sourceName?: string;
  providerName?: string;
  authJson: string;
  model?: string;
};

export function extractBatchOfficialAuthCandidates(
  rawText: string,
  sourceName?: string,
): BatchOfficialImportCandidate[] {
  const trimmed = rawText.replace(/^\uFEFF/, "").trim();
  if (!trimmed) return [];
  if (new TextEncoder().encode(trimmed).byteLength > MAX_BATCH_IMPORT_BYTES) {
    throw new OfficialAuthImportError("too_large");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed) as unknown; }
  catch { throw new OfficialAuthImportError("invalid_json"); }
  const toCandidate = (entry: unknown, index: number): BatchOfficialImportCandidate => {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const record = entry as Record<string, unknown>;
      // Support wrapper objects like { providerName, authJson } or raw auth.json objects.
      if (typeof record.authJson === "string") {
        return {
          sourceName: typeof record.sourceName === "string" ? record.sourceName : sourceName,
          providerName: typeof record.providerName === "string" ? record.providerName : undefined,
          authJson: record.authJson,
          model: typeof record.model === "string" ? record.model : undefined,
        };
      }
      if (record.auth && typeof record.auth === "object" && !Array.isArray(record.auth)) {
        return {
          sourceName: sourceName ? `${sourceName}#${index + 1}` : undefined,
          providerName: typeof record.name === "string" ? record.name : typeof record.providerName === "string" ? record.providerName : undefined,
          authJson: JSON.stringify(record.auth),
          model: typeof record.model === "string" ? record.model : undefined,
        };
      }
      return {
        sourceName: sourceName ? (index === 0 ? sourceName : `${sourceName}#${index + 1}`) : undefined,
        authJson: JSON.stringify(record),
      };
    }
    return { sourceName, authJson: JSON.stringify(entry) };
  };
  const candidates = (() => {
    if (Array.isArray(parsed)) {
      return parsed.map((entry, idx) => toCandidate(entry, idx));
    }
    if (parsed && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const list = Array.isArray(record.accounts)
        ? record.accounts
        : Array.isArray(record.profiles)
          ? record.profiles
          : null;
      if (list) {
        return list.map((entry, idx) => toCandidate(entry, idx));
      }
      return [toCandidate(record, 0)];
    }
    throw new OfficialAuthImportError("unsupported_shape");
  })();
  if (candidates.length > MAX_BATCH_IMPORT_ITEMS) {
    throw new OfficialAuthImportError("too_many_items");
  }
  const encoder = new TextEncoder();
  const totalBytes = candidates.reduce((sum, item) => sum + encoder.encode(item.authJson).byteLength, 0);
  if (totalBytes > MAX_BATCH_IMPORT_BYTES) {
    throw new OfficialAuthImportError("too_large");
  }
  return candidates;
}
