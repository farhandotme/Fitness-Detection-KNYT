/**
 * Convert legacy local upload URLs that point directly at the competition
 * backend (:4000) into same-origin /uploads/... URLs. This keeps existing
 * events created by older Docker builds working after the local reverse
 * proxy is enabled. External URLs (e.g. Cloudinary) are left untouched.
 */
export function normalizeMediaUrl(url: string): string {
  const value = url.trim();
  if (!value) return value;

  try {
    const parsed = new URL(value, window.location.origin);
    const isLocalCompetitionBackend =
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") &&
      parsed.port === "4000";

    if (isLocalCompetitionBackend && parsed.pathname.startsWith("/uploads/")) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
  } catch {
    // Relative URL or malformed legacy value: return as-is and let the browser
    // decide how to handle it.
  }

  return value;
}
