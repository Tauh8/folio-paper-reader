"use client";
import { useState, useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDownToLine,
  Check,
  RefreshCw,
  X,
  ArrowUpRight,
} from "lucide-react";
import { type UpdateState, postDesktopMessage } from "../../lib/desktop-bridge";
import { flush } from "./workspace";
import { version } from "../../package.json";

function act(command: string, value?: boolean) {
  postDesktopMessage("app.update", { command, value });
}

export function UpdateSettings({ state }: { state: UpdateState }) {
  return (
    <>
      <div className="settings-row">
        <div>
          <strong>软件更新</strong>
          <small>
            {state.lastCheck
              ? "上次检查 " +
                new Date(state.lastCheck * 1000).toLocaleString("zh-CN", {
                  month: "short",
                  day: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })
              : "尚未检查"}
          </small>
        </div>
        <button
          type="button"
          className="settings-quiet-btn"
          disabled={state.phase === "checking"}
          onClick={() => act("check")}
        >
          <RefreshCw size={14} />
          检查更新
        </button>
      </div>
      {(
        [
          ["automatic", "自动检查更新", "启动时和使用期间每小时检查一次。"],
          ["download", "在后台下载更新", "下载后提醒你选择重启时间。"],
          [
            "beta",
            "接收测试版",
            "测试版可能不稳定，关闭后将等待下一次正式版。",
          ],
        ] as const
      ).map(([key, label, hint]) => (
        <label className="settings-row" key={key}>
          <span>
            <strong>{label}</strong>
            <small>{hint}</small>
          </span>
          <input
            role="switch"
            aria-label={label}
            type="checkbox"
            className="update-switch"
            checked={state[key]}
            disabled={key === "download" && !state.automatic}
            onChange={(e) => act(key, e.target.checked)}
          />
        </label>
      ))}
    </>
  );
}

const titles: Record<UpdateState["phase"], string> = {
  idle: "",
  checking: "正在检查更新",
  current: "已是最新版本",
  available: "有新版本可用",
  preparing: "正在准备更新",
  downloading: "正在下载更新",
  extracting: "正在准备安装",
  ready: "更新已就绪",
  restarting: "正在重启 Folio",
  error: "更新未完成",
};

const currentDialog = () =>
  Array.from(document.querySelectorAll<HTMLDialogElement>("dialog[open]")).at(
    -1,
  ) ?? null;
function watchDialogs(notify: () => void) {
  const observer = new MutationObserver(notify);
  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["open"],
    childList: true,
  });
  return () => observer.disconnect();
}

function editorBusy() {
  return (
    !!document.querySelector(
      '[aria-label="停止生成"],.translation-pending,.translated[aria-busy="true"],.pen-layer:active,[contenteditable=true]:focus',
    ) ||
    Array.from(document.querySelectorAll<HTMLTextAreaElement>("textarea")).some(
      (el) => el.value.trim() && !el.readOnly,
    )
  );
}

export function UpdateCard({
  state,
  working,
}: {
  state: UpdateState;
  working: boolean;
}) {
  const host = useSyncExternalStore(watchDialogs, currentDialog, () => null);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const [writing, setWriting] = useState(editorBusy);
  const { phase, manual } = state;
  const ready = phase === "ready",
    available = phase === "available",
    transfer = phase === "downloading" || phase === "extracting";
  useEffect(() => {
    if (!ready && !available) return;
    const monitor = () =>
      setWriting(
        editorBusy() ||
          document.activeElement?.matches(
            "textarea,input,[contenteditable=true]",
          ) === true,
      );
    const timer = setInterval(monitor, 700);
    return () => clearInterval(timer);
  }, [ready, available]);
  async function restart() {
    if (working || editorBusy()) {
      setProblem("请先完成当前任务并保存正在编辑的内容。");
      return;
    }
    setSaving(true);
    try {
      await flush();
      if (editorBusy()) throw Error("编辑中");
      act("restart");
    } catch {
      setProblem("请先保存当前内容，再重试更新。");
      setSaving(false);
    }
  }
  if (!manual && (working || writing || host) && (available || ready))
    return null;
  const details = () =>
    postDesktopMessage("shell.openExternal", {
      url:
        "https://github.com/Tauh8/folio-paper-reader/releases" +
        (state.version ? "/tag/v" + state.version : ""),
    });
  const card = (
    <aside
      className="update-card"
      role="region"
      aria-label="软件更新"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="update-head">
        <span>
          {phase === "current" || ready ? <Check /> : <ArrowDownToLine />}
        </span>
        <div role="status">
          <strong>{titles[phase]}</strong>
          <small>
            Folio {version}
            {state.version &&
            phase !== "current" &&
            phase !== "checking" &&
            phase !== "error"
              ? " → " + state.version
              : ""}
            {(available || transfer) && state.bytes > 0
              ? " · " + (state.bytes / 1048576).toFixed(1) + " MB"
              : ""}
          </small>
        </div>
        {(available || phase === "current" || phase === "error") && (
          <button
            type="button"
            aria-label="关闭更新提醒"
            onClick={() => act("close")}
          >
            <X />
          </button>
        )}
      </div>
      {available && state.summary && <p>{state.summary}</p>}
      {phase === "error" && (
        <p role="alert">{state.message || "暂时无法检查更新，请稍后重试。"}</p>
      )}
      {transfer && (
        <progress
          aria-label={titles[phase]}
          max={1}
          value={state.progress || undefined}
        />
      )}
      {ready && (
        <p>
          {working || writing
            ? "请先完成当前任务并保存正在编辑的内容。"
            : problem || "重启后继续阅读，文献与设置都会保留。"}
        </p>
      )}
      <div className="update-actions">
        {(available || phase === "error" || phase === "current") && (
          <button type="button" onClick={details}>
            更新日志 <ArrowUpRight size={12} />
          </button>
        )}
        {available && (
          <>
            <button type="button" onClick={() => act("later")}>
              明天提醒
            </button>
            <button
              type="button"
              className="do-update"
              onClick={() => act("install")}
            >
              立即更新
            </button>
          </>
        )}
        {phase === "error" && (
          <button
            type="button"
            className="do-update"
            onClick={() => act("check")}
          >
            重试
          </button>
        )}
        {ready && (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => act("later")}
            >
              退出时安装
            </button>
            <button
              type="button"
              className="do-update"
              disabled={working || writing || saving}
              onClick={() => void restart()}
            >
              立即重启
            </button>
          </>
        )}
        {(phase === "checking" || phase === "downloading") && (
          <button type="button" onClick={() => act("cancel")}>
            取消
          </button>
        )}
      </div>
    </aside>
  );
  return host ? createPortal(card, host) : card;
}
