import {
  isDesktopShell,
  postDesktopMessage,
} from "../../lib/desktop-bridge.ts";

/**
 * Validate and normalize an external URL before opening it.
 * Only `http:`, `https:`, and `mailto:` are permitted.
 */
export function normalizeExternalUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 4096) return null;
  if (/^mailto:/i.test(trimmed)) {
    const rest = trimmed.slice(7).trim();
    if (!rest || !/^[^\s@]+@[^\s@]+\.[^\s@]+/.test(rest.split("?")[0] || "")) {
      return null;
    }
    return "mailto:" + rest;
  }
  const withScheme = /^www\./i.test(trimmed) ? "https://" + trimmed : trimmed;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function formatUrlHint(raw: string): string {
  const normalized = normalizeExternalUrl(raw);
  if (!normalized) return raw;
  if (normalized.startsWith("mailto:")) {
    return normalized.slice(7).split("?")[0] || normalized;
  }
  try {
    const u = new URL(normalized);
    const path = u.pathname === "/" ? "" : u.pathname;
    const compact = u.host + path + u.search;
    return compact.length > 56 ? compact.slice(0, 53) + "…" : compact;
  } catch {
    return normalized;
  }
}

export function openExternalUrl(raw: string): boolean {
  const url = normalizeExternalUrl(raw);
  if (!url) return false;
  if (isDesktopShell()) {
    postDesktopMessage("shell.openExternal", { url });
    return true;
  }
  if (url.startsWith("mailto:")) {
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener noreferrer";
    a.click();
    return true;
  }
  window.open(url, "_blank", "noopener,noreferrer");
  return true;
}
