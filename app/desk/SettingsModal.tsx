"use client";
import { useEffect, useState } from "react";
import {
  Check,
  Compass,
  Copy,
  Download,
  FolderSync,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  X,
  Zap,
} from "lucide-react";
import { version } from "../../package.json";
import { Dialog } from "./Dialogs";
import { defaultSource, type Source } from "./data";
import type { FolderRoadmap } from "./roadmap";

export type SettingsTab = "model" | "skill" | "library" | "general";

type SkillTarget = {
  id: string;
  label: string;
  path: string;
  displayPath: string;
  installed: boolean;
};

type SkillInfo = {
  ok: boolean;
  skillName: string;
  baseUrl: string;
  libraryPath: string;
  paperCount: number;
  folderCount: number;
  targets: SkillTarget[];
  skillMarkdown: string;
};

const CUSTOM_PRESETS = [
  {
    id: "deepseek-api",
    label: "DeepSeek API",
    base: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
  },
  {
    id: "openai",
    label: "OpenAI",
    base: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
  },
  {
    id: "kimi",
    label: "Kimi",
    base: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
  },
  {
    id: "qwen",
    label: "通义千问",
    base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
  },
];

export default function SettingsModal({
  initialTab = "model",
  source,
  paperCount,
  folderCount,
  roadmaps,
  onSaveSource,
  onRestoreRoadmapFolders,
  onRefreshCatalog,
  notify,
  onClose,
}: {
  initialTab?: SettingsTab;
  source: Source;
  paperCount: number;
  folderCount: number;
  roadmaps: FolderRoadmap[];
  onSaveSource: (s: Source) => void;
  onRestoreRoadmapFolders: (rm: FolderRoadmap) => void;
  onRefreshCatalog: () => Promise<void>;
  notify: (msg: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  // Model / Translation source form state
  const [kind, setKind] = useState(source.kind);
  const [base, setBase] = useState(source.kind === "custom" ? source.base : "");
  const [model, setModel] = useState(
    source.kind === "custom" ? source.model : "",
  );
  const [apiKey, setApiKey] = useState("");
  const [savingSource, setSavingSource] = useState(false);
  const [sourceErr, setSourceErr] = useState("");

  // External AI Skill state
  const [skillInfo, setSkillInfo] = useState<SkillInfo | null>(null);
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillErr, setSkillErr] = useState("");
  const [installingTarget, setInstallingTarget] = useState("");
  const [showSkillPreview, setShowSkillPreview] = useState(false);
  const [refreshingLib, setRefreshingLib] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function loadSkill() {
      setSkillLoading(true);
      setSkillErr("");
      try {
        const res = await fetch("/api/library/skill/info", {
          cache: "no-store",
        });
        if (!res.ok) throw new Error("本地文献服务暂未响应");
        const data = (await res.json()) as SkillInfo;
        if (!cancelled) setSkillInfo(data);
      } catch (e) {
        if (!cancelled) setSkillErr((e as Error).message);
      } finally {
        if (!cancelled) setSkillLoading(false);
      }
    }
    void loadSkill();
    return () => {
      cancelled = true;
    };
  }, []);

  const retained =
    source.configured &&
    source.kind === "custom" &&
    source.base === base.trim();

  async function saveSource(e: React.FormEvent) {
    e.preventDefault();
    setSavingSource(true);
    setSourceErr("");
    try {
      const r = await fetch("/api/reader/source", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          base: base.trim(),
          model: model.trim(),
          key: apiKey,
        }),
      });
      const v = (await r.json()) as Source & { error?: string };
      if (!r.ok) throw new Error(v.error || "保存失败");
      onSaveSource(v);
      setApiKey("");
      notify("模型与翻译源配置已保存");
    } catch (e) {
      setSourceErr((e as Error).message);
    } finally {
      setSavingSource(false);
    }
  }

  async function installSkillTo(targetId: string, label: string) {
    setInstallingTarget(targetId);
    try {
      const res = await fetch("/api/library/skill/install", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Reader-Action": "1",
        },
        body: JSON.stringify({ target: targetId }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        path?: string;
        targets?: SkillTarget[];
        error?: string;
      };
      if (!res.ok || !data.ok) throw new Error(data.error || "安装失败");
      if (data.targets) {
        setSkillInfo((old) => (old ? { ...old, targets: data.targets! } : old));
      }
      notify(`已安装 Folio Skill 到 ${label}`);
    } catch (e) {
      notify((e as Error).message || "安装失败");
    } finally {
      setInstallingTarget("");
    }
  }

  async function copySkillMarkdown() {
    if (!skillInfo?.skillMarkdown) return;
    try {
      await navigator.clipboard.writeText(skillInfo.skillMarkdown);
      notify("已复制 SKILL.md 内容，可直接粘贴给外部 AI 工具");
    } catch {
      notify("复制失败，请使用下载按钮");
    }
  }

  async function handleRefreshCatalog() {
    setRefreshingLib(true);
    try {
      await onRefreshCatalog();
      notify("已同步最新本地文献库");
    } catch {
      notify("刷新文献库失败");
    } finally {
      setRefreshingLib(false);
    }
  }

  const navItems: {
    id: SettingsTab;
    label: string;
    icon: typeof Sparkles;
  }[] = [
    { id: "model", label: "模型与翻译", icon: Sparkles },
    { id: "skill", label: "外部 AI Skill", icon: Terminal },
    { id: "library", label: "文献库与路线图", icon: Compass },
    { id: "general", label: "通用", icon: SlidersHorizontal },
  ];

  const roadmapsWithBackup = roadmaps.filter((r) => !!r.reorganizationBackup);

  return (
    <Dialog className="settings-modal" title="系统设置" onClose={onClose}>
      <div className="settings-shell">
        <aside className="settings-rail" aria-label="设置分类">
          <div className="settings-rail-head">
            <button
              type="button"
              className="settings-close-btn"
              aria-label="关闭设置"
              onClick={onClose}
            >
              <X size={15} />
            </button>
            <span>设置</span>
          </div>
          <nav className="settings-nav">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={tab === item.id ? "active" : ""}
                  onClick={() => setTab(item.id)}
                >
                  <Icon size={16} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <section className="settings-pane">
          {tab === "model" && (
            <form onSubmit={saveSource} className="settings-section">
              <header className="settings-pane-head">
                <h2>模型与翻译</h2>
                <p>划词翻译、论文智能问答与多 Agent 路线图均共用此模型配置。</p>
              </header>

              <div className="settings-group">
                <div className="settings-seg">
                  <button
                    type="button"
                    className={kind === "deepseek" ? "active" : ""}
                    onClick={() => {
                      setKind("deepseek");
                      setApiKey("");
                    }}
                  >
                    <Zap size={14} />
                    DeepSeek 官方
                  </button>
                  <button
                    type="button"
                    className={kind === "custom" ? "active" : ""}
                    onClick={() => {
                      setKind("custom");
                      setApiKey("");
                    }}
                  >
                    自定义兼容接口
                  </button>
                </div>

                {kind === "deepseek" ? (
                  <div className="settings-form-fields">
                    <div className="settings-info-row">
                      <div>
                        <strong>DeepSeek API</strong>
                        <small>
                          {source.kind === "deepseek"
                            ? source.model
                            : defaultSource.model}
                        </small>
                      </div>
                      {source.kind === "deepseek" && source.configured && (
                        <span className="settings-status-pill ok">
                          <Check size={12} />
                          已配置
                        </span>
                      )}
                    </div>
                    <label className="settings-field">
                      <span>API Key</span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder="留空沿用已有的 DeepSeek 密钥"
                      />
                    </label>
                  </div>
                ) : (
                  <div className="settings-form-fields">
                    <div className="settings-preset-chips">
                      {CUSTOM_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setApiKey("");
                            setBase(p.base);
                            setModel(p.model);
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <label className="settings-field">
                      <span>接口地址（Base URL）</span>
                      <input
                        required
                        type="url"
                        value={base}
                        onChange={(e) => {
                          setBase(e.target.value);
                          setApiKey("");
                        }}
                        placeholder="https://api.openai.com/v1"
                      />
                    </label>
                    <label className="settings-field">
                      <span>模型名称（Model ID）</span>
                      <input
                        required
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                        placeholder="输入服务商提供的模型 ID"
                      />
                    </label>
                    <label className="settings-field">
                      <span>API Key</span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        required={!retained}
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder={
                          retained
                            ? "已安全保存，留空将沿用当前密钥"
                            : "输入该服务商的 API Key"
                        }
                      />
                    </label>
                  </div>
                )}

                <p className="settings-hint">
                  <ShieldCheck size={14} />
                  桌面版将密钥保存在本机，仅向选定的模型接口发送密钥和本次任务所需的内容。
                </p>

                {sourceErr && (
                  <p role="alert" className="error">
                    {sourceErr}
                  </p>
                )}

                <div className="settings-actions-row">
                  <button
                    type="submit"
                    className="settings-primary-btn"
                    disabled={savingSource}
                  >
                    {savingSource ? "保存中…" : "保存配置"}
                  </button>
                </div>
              </div>
            </form>
          )}

          {tab === "skill" && (
            <div className="settings-section">
              <header className="settings-pane-head">
                <h2>外部 AI Skill</h2>
                <p>
                  提供标准 <code>folio-paper-manager</code> Skill，让 Claude
                  Code、Codex、Cursor、Gemini CLI 等外部 AI
                  工具直接下载论文（arXiv / PDF URL）并按目录整理到你的 Folio
                  文献库。
                </p>
              </header>

              <div className="settings-row-list">
                <div className="settings-row">
                  <div>
                    <strong>本地连接端点</strong>
                    <small>
                      {skillInfo
                        ? `${skillInfo.baseUrl}/api/library/skill/* · 仅本机回环访问`
                        : skillLoading
                          ? "正在检测本地文献服务…"
                          : skillErr || "本地文献服务未连接"}
                    </small>
                  </div>
                  <span
                    className={
                      "settings-status-pill " + (skillInfo ? "ok" : "warn")
                    }
                  >
                    {skillInfo ? "运行中" : skillLoading ? "检测中" : "离线"}
                  </span>
                </div>

                <div className="settings-row">
                  <div>
                    <strong>下载或复制 Skill 文件</strong>
                    <small>
                      标准 Agent Skill 规范（SKILL.md），支持下载 arXiv/URL
                      PDF、导入本地 PDF、创建文件夹与批量归类。
                    </small>
                  </div>
                  <div className="settings-inline-btns">
                    <button
                      type="button"
                      className="settings-quiet-btn"
                      disabled={!skillInfo}
                      onClick={() => void copySkillMarkdown()}
                    >
                      <Copy size={13} />
                      复制
                    </button>
                    <a
                      className="settings-primary-btn"
                      href="/api/library/skill/package"
                      download="SKILL.md"
                    >
                      <Download size={13} />
                      下载 SKILL.md
                    </a>
                  </div>
                </div>
              </div>

              <div className="settings-subblock">
                <h3>一键安装到本机 AI 工具</h3>
                <div className="settings-target-list">
                  {(skillInfo?.targets ?? []).map((t) => (
                    <div key={t.id} className="settings-target-row">
                      <div>
                        <strong>{t.label}</strong>
                        <code>{t.displayPath}</code>
                      </div>
                      <button
                        type="button"
                        className={
                          t.installed
                            ? "settings-quiet-btn"
                            : "settings-install-btn"
                        }
                        disabled={installingTarget === t.id}
                        onClick={() => void installSkillTo(t.id, t.label)}
                      >
                        {installingTarget === t.id ? (
                          <LoaderCircle size={13} className="spin" />
                        ) : t.installed ? (
                          <Check size={13} />
                        ) : null}
                        {t.installed ? "已安装 · 更新" : "一键安装"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {skillInfo?.skillMarkdown && (
                <div className="settings-subblock">
                  <button
                    type="button"
                    className="settings-disclosure-btn"
                    onClick={() => setShowSkillPreview((v) => !v)}
                  >
                    {showSkillPreview
                      ? "收起 SKILL.md 预览"
                      : "查看 SKILL.md 完整内容"}
                  </button>
                  {showSkillPreview && (
                    <pre className="settings-skill-pre">
                      {skillInfo.skillMarkdown}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === "library" && (
            <div className="settings-section">
              <header className="settings-pane-head">
                <h2>文献库与路线图</h2>
                <p>管理本地文献存储同步与研究路线图绑定规则。</p>
              </header>

              <div className="settings-row-list">
                <div className="settings-row">
                  <div>
                    <strong>当前文献库规模</strong>
                    <small>
                      共 {paperCount} 篇文献 · {folderCount} 个文件夹 ·{" "}
                      {roadmaps.length} 个已绑定路线图
                    </small>
                  </div>
                  <button
                    type="button"
                    className="settings-quiet-btn"
                    disabled={refreshingLib}
                    onClick={() => void handleRefreshCatalog()}
                  >
                    <RefreshCw
                      size={13}
                      className={refreshingLib ? "spin" : ""}
                    />
                    刷新文献库
                  </button>
                </div>

                {skillInfo?.libraryPath && (
                  <div className="settings-row">
                    <div>
                      <strong>本地数据目录</strong>
                      <code>{skillInfo.libraryPath}</code>
                    </div>
                  </div>
                )}

                <div className="settings-row">
                  <div>
                    <strong>路线图无损绑定</strong>
                    <small>
                      认可并绑定研究路线图后，仅在路线图视图中建立论文映射，不会移动或修改你原有的文件夹结构。
                    </small>
                  </div>
                  <span className="settings-status-pill ok">已保护</span>
                </div>
              </div>

              {roadmapsWithBackup.length > 0 && (
                <div className="settings-subblock">
                  <h3>历史目录还原</h3>
                  <div className="settings-target-list">
                    {roadmapsWithBackup.map((rm) => (
                      <div key={rm.id} className="settings-target-row">
                        <div>
                          <strong>{rm.folder}</strong>
                          <small>
                            检测到该路线图此前曾重排过子文件夹，可一键恢复原有目录结构
                          </small>
                        </div>
                        <button
                          type="button"
                          className="settings-primary-btn"
                          onClick={() => onRestoreRoadmapFolders(rm)}
                        >
                          <RotateCcw size={13} />
                          还原原有文件夹
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "general" && (
            <div className="settings-section">
              <header className="settings-pane-head">
                <h2>通用</h2>
                <p>Folio 桌面工作台偏好与快捷键说明。</p>
              </header>

              <div className="settings-row-list">
                <div className="settings-row">
                  <div>
                    <strong>应用版本</strong>
                    <small>Folio Paper Reader · macOS 原生桌面工作台</small>
                  </div>
                  <span className="settings-mono">v{version}</span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>外部工具自动同步</strong>
                    <small>
                      当外部 AI 工具通过 Skill 下载或整理文献后，切回 Folio
                      窗口将自动刷新目录。
                    </small>
                  </div>
                  <span className="settings-status-pill ok">
                    <FolderSync size={12} />
                    自动开启
                  </span>
                </div>
                <div className="settings-row">
                  <div>
                    <strong>快捷键</strong>
                    <small>快速搜索文献 / 打开系统设置</small>
                  </div>
                  <div className="settings-kbds">
                    <kbd>⌘K</kbd>
                    <kbd>⌘,</kbd>
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      </div>
    </Dialog>
  );
}
