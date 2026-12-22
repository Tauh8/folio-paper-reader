"use client";
import { useEffect, useState } from "react";
import {
  Check,
  Compass,
  Copy,
  Download,
  ExternalLink,
  FolderSync,
  GraduationCap,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import { version } from "../../package.json";
import { Dialog } from "./Dialogs";
import type { Source } from "./data";
import {
  DEFAULT_SCHOLAR_METRICS,
  SCHOLAR_METRIC_OPTIONS,
  fetchScholarConfig,
  saveScholarConfig,
  type ScholarConfig,
  type ScholarMetricKey,
} from "./easyscholar";
import { UpdateSettings } from "./Updates";
import {
  getDesktopPlatform,
  isMacLikePlatform,
  type UpdateState,
} from "../../lib/desktop-bridge";
import ModelSettings from "./ModelSettings";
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

export default function SettingsModal({
  initialTab = "model",
  source,
  paperCount,
  folderCount,
  roadmaps,
  onSaveSource,
  update,
  onRestoreRoadmapFolders,
  onRefreshCatalog,
  onSyncScholar,
  onScholarConfigChange,
  notify,
  onClose,
}: {
  initialTab?: SettingsTab;
  update?: UpdateState;
  source: Source;
  paperCount: number;
  folderCount: number;
  roadmaps: FolderRoadmap[];
  onSaveSource: (s: Source) => void;
  onRestoreRoadmapFolders: (rm: FolderRoadmap) => void;
  onRefreshCatalog: () => Promise<void>;
  onSyncScholar?: (force?: boolean) => Promise<void>;
  onScholarConfigChange?: (cfg: ScholarConfig) => void;
  notify: (msg: string) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);

  // External AI Skill state
  const [skillInfo, setSkillInfo] = useState<SkillInfo | null>(null);
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillErr, setSkillErr] = useState("");
  const [installingTarget, setInstallingTarget] = useState("");
  const [showSkillPreview, setShowSkillPreview] = useState(false);
  const [refreshingLib, setRefreshingLib] = useState(false);

  // EasyScholar state
  const [scholarCfg, setScholarCfg] = useState<ScholarConfig | null>(null);
  const [scholarKeyInput, setScholarKeyInput] = useState("");
  const [scholarEnabled, setScholarEnabled] = useState(false);
  const [scholarMetrics, setScholarMetrics] = useState<ScholarMetricKey[]>(
    DEFAULT_SCHOLAR_METRICS,
  );
  const [scholarSaving, setScholarSaving] = useState(false);
  const [scholarSyncing, setScholarSyncing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchScholarConfig()
      .then((cfg) => {
        if (cancelled) return;
        setScholarCfg(cfg);
        setScholarEnabled(cfg.enabled);
        setScholarMetrics(
          cfg.metrics?.length ? cfg.metrics : DEFAULT_SCHOLAR_METRICS,
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleSaveScholar(clearKey = false) {
    setScholarSaving(true);
    try {
      const next = await saveScholarConfig({
        ...(clearKey
          ? { clearKey: true }
          : scholarKeyInput.trim()
            ? { secretKey: scholarKeyInput.trim() }
            : {}),
        enabled: clearKey ? false : scholarEnabled || !!scholarKeyInput.trim(),
        metrics: scholarMetrics,
      });
      setScholarCfg(next);
      setScholarEnabled(next.enabled);
      setScholarMetrics(next.metrics);
      setScholarKeyInput("");
      onScholarConfigChange?.(next);
      notify(
        clearKey ? "已清除 EasyScholar 密钥" : "EasyScholar 指标设置已保存",
      );
      if (!clearKey && next.enabled && onSyncScholar) {
        setScholarSyncing(true);
        try {
          await onSyncScholar(false);
        } finally {
          setScholarSyncing(false);
        }
      }
    } catch (e) {
      notify((e as Error).message || "保存失败");
    } finally {
      setScholarSaving(false);
    }
  }

  async function handleSyncScholarNow() {
    if (!onSyncScholar) return;
    setScholarSyncing(true);
    try {
      await onSyncScholar(true);
      const latest = await fetchScholarConfig().catch(() => null);
      if (latest) {
        setScholarCfg(latest);
        onScholarConfigChange?.(latest);
      }
    } finally {
      setScholarSyncing(false);
    }
  }

  function toggleScholarMetric(key: ScholarMetricKey) {
    setScholarMetrics((prev) => {
      if (prev.includes(key)) {
        return prev.length > 1 ? prev.filter((k) => k !== key) : prev;
      }
      return [...prev, key];
    });
  }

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
            <ModelSettings source={source} onSaveSource={onSaveSource} />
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

              <div className="settings-subblock">
                <div className="scholar-settings-head">
                  <h3>
                    <GraduationCap size={15} />
                    EasyScholar 期刊与会议指标联动
                  </h3>
                  <a
                    href="https://www.easyscholar.cc/console/user/open"
                    target="_blank"
                    rel="noreferrer"
                    className="scholar-link"
                  >
                    获取 SecretKey
                    <ExternalLink size={12} />
                  </a>
                </div>
                <div className="scholar-settings-card">
                  <div className="settings-row">
                    <div>
                      <strong>启用 EasyScholar 分区与影响因子</strong>
                      <small>
                        密钥仅保存在本机状态目录，查询结果本地缓存 30
                        天以节省免费额度
                        {scholarCfg
                          ? ` · 已缓存 ${scholarCfg.cachedCount} 条期刊/会议指标`
                          : ""}
                      </small>
                    </div>
                    <label className="scholar-toggle">
                      <input
                        type="checkbox"
                        checked={scholarEnabled}
                        onChange={(e) => setScholarEnabled(e.target.checked)}
                      />
                      <span>{scholarEnabled ? "已开启" : "未开启"}</span>
                    </label>
                  </div>
                  <div className="scholar-key-row">
                    <input
                      type="password"
                      value={scholarKeyInput}
                      onChange={(e) => setScholarKeyInput(e.target.value)}
                      placeholder={
                        scholarCfg?.configured
                          ? "已保存 SecretKey（留空保持不变，输入新值可覆盖）"
                          : "粘贴 EasyScholar 开放平台 SecretKey"
                      }
                      aria-label="EasyScholar SecretKey"
                    />
                    <button
                      type="button"
                      className="settings-primary-btn"
                      disabled={scholarSaving}
                      onClick={() => void handleSaveScholar(false)}
                    >
                      {scholarSaving ? (
                        <LoaderCircle size={13} className="spin" />
                      ) : (
                        <Check size={13} />
                      )}
                      保存设置
                    </button>
                    {scholarCfg?.configured && (
                      <button
                        type="button"
                        className="settings-quiet-btn"
                        disabled={scholarSaving}
                        onClick={() => void handleSaveScholar(true)}
                      >
                        清除密钥
                      </button>
                    )}
                  </div>
                  <div className="scholar-metrics-block">
                    <span className="scholar-metrics-label">
                      表格与详情展示指标：
                    </span>
                    <div className="scholar-metrics-grid">
                      {SCHOLAR_METRIC_OPTIONS.map((opt) => {
                        const checked = scholarMetrics.includes(opt.key);
                        return (
                          <label
                            key={opt.key}
                            className={
                              "scholar-metric-chip" + (checked ? " active" : "")
                            }
                            title={opt.hint}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleScholarMetric(opt.key)}
                            />
                            <span>{opt.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  {scholarCfg?.configured && onSyncScholar && (
                    <div className="scholar-sync-row">
                      <small>
                        文献库表格和论文详情将自动匹配已识别的期刊与顶会（如
                        NeurIPS、CVPR、ICML、ACL、Nature 等）。
                      </small>
                      <button
                        type="button"
                        className="settings-quiet-btn"
                        disabled={scholarSyncing}
                        onClick={() => void handleSyncScholarNow()}
                      >
                        <RefreshCw
                          size={13}
                          className={scholarSyncing ? "spin" : ""}
                        />
                        {scholarSyncing ? "同步中…" : "立即刷新指标"}
                      </button>
                    </div>
                  )}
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
                    <small>
                      Folio Paper Reader ·{" "}
                      {getDesktopPlatform() === "windows"
                        ? "Windows 原生桌面工作台"
                        : getDesktopPlatform() === "macos"
                          ? "macOS 原生桌面工作台"
                          : "桌面文献工作台"}
                    </small>
                  </div>
                  <span className="settings-mono">v{version}</span>
                </div>
                {update && <UpdateSettings state={update} />}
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
                    <kbd>{isMacLikePlatform() ? "⌘K" : "Ctrl+K"}</kbd>
                    <kbd>{isMacLikePlatform() ? "⌘," : "Ctrl+,"}</kbd>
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
