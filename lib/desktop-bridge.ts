import type { MouseEvent } from "react";

export type DesktopPlatform = "macos" | "windows";

export type DesktopCommandName =
  | "open-settings"
  | "open-import"
  | "focus-search"
  | "go-home"
  | "reload"
  | "toggle-sidebar";

export type DesktopIncomingFile = {
  name: string;
  mimeType?: string;
  base64: string;
};

export type UpdateState = {
  phase:
    | "idle"
    | "checking"
    | "available"
    | "preparing"
    | "downloading"
    | "extracting"
    | "ready"
    | "restarting"
    | "current"
    | "error";
  manual: boolean;
  summary: string;
  version: string;
  message: string;
  bytes: number;
  progress: number;
  automatic: boolean;
  download: boolean;
  beta: boolean;
  lastCheck: number;
};

export type DesktopEvent =
  | { v?: number; event: "updates"; payload: UpdateState }
  | {
      v?: number;
      event: "command";
      payload?: { name?: DesktopCommandName };
    }
  | {
      v?: number;
      event: "import-files";
      payload?: { files?: DesktopIncomingFile[]; openFirst?: boolean };
    }
  | {
      v?: number;
      event: "window-state";
      payload?: {
        platform?: DesktopPlatform;
        fullscreen?: boolean;
        focused?: boolean;
        maximized?: boolean;
        appVersion?: string;
      };
    };

type WebKitBridge = {
  messageHandlers?: {
    folio?: {
      postMessage: (message: unknown) => void;
    };
  };
};

type WebView2Bridge = {
  webview?: {
    postMessage: (message: unknown) => void;
  };
};

declare global {
  interface Window {
    webkit?: WebKitBridge;
    chrome?: WebView2Bridge;
    __FOLIO_DESKTOP_META__?: {
      platform?: DesktopPlatform;
      version?: string;
      protocolVersion?: number;
    };
    __FOLIO_BRIDGE_ACTIVE__?: boolean;
    __FOLIO_DESKTOP_RECEIVE__?: (envelope: DesktopEvent) => void;
  }
}

export function getDesktopPlatform(): DesktopPlatform | null {
  if (typeof window === "undefined") return null;
  if (window.webkit?.messageHandlers?.folio) return "macos";
  if (window.chrome?.webview) return "windows";
  const fromMeta = window.__FOLIO_DESKTOP_META__?.platform;
  if (fromMeta === "macos" || fromMeta === "windows") return fromMeta;
  const fromAttr = document.documentElement.dataset.desktopPlatform;
  if (fromAttr === "macos" || fromAttr === "windows") return fromAttr;
  return null;
}

export function isDesktopShell(): boolean {
  return getDesktopPlatform() !== null;
}

export function postDesktopMessage(
  action: string,
  payload: Record<string, unknown> = {},
): boolean {
  if (typeof window === "undefined") return false;
  const envelope = { v: 1, action, payload };
  const macHandler = window.webkit?.messageHandlers?.folio;
  if (macHandler) {
    macHandler.postMessage(envelope);
    return true;
  }
  const winHandler = window.chrome?.webview;
  if (winHandler) {
    winHandler.postMessage(envelope);
    return true;
  }
  return false;
}

/** Native windows always start at the app's own origin. The browser can
 * choose a window or a tab according to its popup preferences. */
export function openReaderWindow(id?: string): void {
  if (isDesktopShell() && postDesktopMessage("window.new", id ? { id } : {}))
    return;
  const url = new URL(window.location.href);
  url.searchParams.set("window", "secondary");
  url.hash = id ? "read/" + encodeURIComponent(id) : "";
  window.open(url.href, "_blank", "popup,noopener");
}

export function isWindowsDesktop(): boolean {
  return getDesktopPlatform() === "windows";
}

export function isMacLikePlatform(): boolean {
  const desktop = getDesktopPlatform();
  if (desktop) return desktop === "macos";
  if (typeof navigator === "undefined") return true;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export function minimizeDesktopWindow(): void {
  postDesktopMessage("window.minimize");
}

export function toggleMaximizeDesktopWindow(): void {
  postDesktopMessage("window.toggleZoom");
}

export function closeDesktopWindow(): void {
  postDesktopMessage("window.close");
}

export function setDesktopTheme(dark: boolean): void {
  postDesktopMessage("window.setTheme", { dark });
}

export function decodeIncomingFile(item: DesktopIncomingFile): File | null {
  if (!item?.name || !item?.base64) return null;
  try {
    const binary = atob(item.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], item.name, {
      type: item.mimeType || "application/pdf",
    });
  } catch {
    return null;
  }
}

const titlebarControls =
  'button, a, input, select, textarea, [role="button"], .popover-content';

export function handleTitlebarMouseDown(event: MouseEvent<HTMLElement>): void {
  if (event.button !== 0 || event.detail !== 1 || !isDesktopShell()) return;
  const target = event.target as Element | null;
  if (target?.closest(titlebarControls)) return;
  postDesktopMessage("window.startDrag");
}

export function handleTitlebarDoubleClick(
  event: MouseEvent<HTMLElement>,
): void {
  if (!isDesktopShell()) return;
  const target = event.target as Element | null;
  if (target?.closest(titlebarControls)) return;
  postDesktopMessage("window.toggleZoom");
}

export function subscribeDesktopEvents(
  listener: (event: DesktopEvent) => void,
): () => void {
  if (typeof window === "undefined" || !isDesktopShell()) {
    return () => {};
  }
  const previous = window.__FOLIO_DESKTOP_RECEIVE__;
  window.__FOLIO_BRIDGE_ACTIVE__ = true;
  window.__FOLIO_DESKTOP_RECEIVE__ = (envelope: DesktopEvent) => {
    if (envelope?.event === "window-state" && envelope.payload) {
      const root = document.documentElement;
      if (envelope.payload.platform) {
        root.dataset.desktopPlatform = envelope.payload.platform;
      }
      if (typeof envelope.payload.fullscreen === "boolean") {
        root.dataset.desktopFullscreen = String(envelope.payload.fullscreen);
      }
      if (typeof envelope.payload.focused === "boolean") {
        root.dataset.desktopFocused = String(envelope.payload.focused);
      }
      if (typeof envelope.payload.maximized === "boolean") {
        root.dataset.desktopMaximized = String(envelope.payload.maximized);
      }
    }
    listener(envelope);
  };
  postDesktopMessage("app.ready", {
    version: window.__FOLIO_DESKTOP_META__?.version ?? "",
  });
  return () => {
    if (window.__FOLIO_DESKTOP_RECEIVE__) {
      window.__FOLIO_DESKTOP_RECEIVE__ = previous;
    }
  };
}
