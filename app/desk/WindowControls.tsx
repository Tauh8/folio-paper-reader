"use client";
import { useSyncExternalStore } from "react";
import {
  closeDesktopWindow,
  isWindowsDesktop,
  minimizeDesktopWindow,
  toggleMaximizeDesktopWindow,
} from "../../lib/desktop-bridge";

function subscribeMaximized(onStoreChange: () => void) {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-desktop-maximized", "data-desktop-platform"],
  });
  return () => observer.disconnect();
}

function getMaximized() {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.desktopMaximized === "true";
}

function getIsWindows() {
  return isWindowsDesktop();
}

export default function WindowControls() {
  const isWin = useSyncExternalStore(
    subscribeMaximized,
    getIsWindows,
    () => false,
  );
  const maximized = useSyncExternalStore(
    subscribeMaximized,
    getMaximized,
    () => false,
  );

  if (!isWin) return null;

  return (
    <div
      className="win-caption-controls"
      role="group"
      aria-label="窗口控制"
      onMouseDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="win-caption-btn"
        aria-label="最小化"
        title="最小化"
        onClick={minimizeDesktopWindow}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button
        type="button"
        className="win-caption-btn"
        aria-label={maximized ? "向下还原" : "最大化"}
        title={maximized ? "向下还原" : "最大化"}
        onClick={toggleMaximizeDesktopWindow}
      >
        {maximized ? (
          <svg
            viewBox="0 0 10 10"
            width="10"
            height="10"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M2.5 2.5v-2h7v7h-2"
              stroke="currentColor"
              strokeWidth="1"
            />
            <rect
              x="0.5"
              y="2.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        ) : (
          <svg
            viewBox="0 0 10 10"
            width="10"
            height="10"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              stroke="currentColor"
              strokeWidth="1"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="win-caption-btn win-caption-close"
        aria-label="关闭"
        title="关闭"
        onClick={closeDesktopWindow}
      >
        <svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true">
          <path
            d="M0.5 0.5l9 9M9.5 0.5l-9 9"
            stroke="currentColor"
            strokeWidth="1.05"
          />
        </svg>
      </button>
    </div>
  );
}
