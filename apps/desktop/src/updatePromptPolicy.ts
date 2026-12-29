export function normalizeReleaseVersion(version?: string | null): string {
  return (version ?? "").trim().replace(/^v/i, "");
}

export function shouldAutoOpenUpdatePrompt(options: {
  latestVersion?: string | null;
  skippedVersion?: string | null;
  modalBusy?: boolean;
}): boolean {
  if (options.modalBusy) return false;
  const latest = normalizeReleaseVersion(options.latestVersion);
  if (!latest) return false;
  const skipped = normalizeReleaseVersion(options.skippedVersion);
  return skipped !== latest;
}
