"use client";
import Image from "next/image";
import { desktopStore } from "./workspace";
import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Check,
  Eye,
  EyeOff,
  LoaderCircle,
  Plug,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { type Source } from "./data";
import {
  providers,
  providerFor,
  defaultsFor,
  type Provider,
  type Connection,
} from "./modelProviders";

async function request<T>(route: string, body?: object): Promise<T> {
  const response = await fetch("/api/reader/" + route, {
    method: body ? "POST" : "GET",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  if (!response.ok)
    throw new Error((data as { error?: string })?.error || "连接失败");
  return data as T;
}

export default function ModelSettings({
  source,
  onSaveSource,
}: {
  source: Source;
  onSaveSource: (s: Source) => void;
}) {
  const desktop = desktopStore();
  const initial =
    !desktop && source.kind === "deepseek"
      ? { ...source, base: providers[0].base }
      : source;
  const [items, setItems] = useState<Connection[]>(
    initial.configured ? [initial] : [],
  );
  const [provider, setProvider] = useState(() => providerFor(initial.base));
  const [base, setBase] = useState(initial.base);
  const [model, setModel] = useState(source.model);
  const [key, setKey] = useState("");
  const [show, setShow] = useState(false);
  const [forget, setForget] = useState(false);
  const [available, setAvailable] = useState<string[]>([]);
  const [pending, setPending] = useState("");
  const [info, setInfo] = useState("");
  const [error, setError] = useState("");
  const address = base.trim().replace(/\/+$/, "");
  const known = items.find((x) => x.base === address);
  const canLoad = !!address && (!!key.trim() || !!known);
  const valid = !!model.trim() && canLoad;
  const custom = !provider.base;
  const label = providerFor(initial.base).label;
  const current = initial.base === address && source.configured;
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    void request<{ items: Connection[] }>("connections")
      .then((v) => {
        if (live) setItems(v.items);
      })
      .catch(() => {
        if (live) setError("无法载入已保存的连接");
      });
    return () => {
      live = false;
    };
  }, [source, desktop]);
  function reset() {
    setError("");
    setInfo("");
    setForget(false);
  }
  function select(p: Provider, saved?: Source) {
    const config = saved ?? defaultsFor(p, items);
    setAvailable([]);
    setProvider(p);
    setBase(config.base);
    setModel(config.model);
    setKey("");
    setShow(false);
    reset();
  }
  async function submit(action: "test" | "save" | "forget" | "models") {
    if (
      pending ||
      (action === "models" ? !canLoad : !valid && action !== "forget")
    )
      return;
    reset();
    setPending(action);
    const input = {
      kind: address === providers[0].base ? "deepseek" : "custom",
      base: address,
      model: model.trim(),
      key: key.trim(),
    };
    try {
      if (action === "models") {
        const { models } = await request<{ models: string[] }>("connections", {
          ...input,
          action,
        });
        setAvailable(models);
      } else if (action === "test") {
        const check = await request<{ ms: number }>("connections", {
          ...input,
          action,
        });
        setInfo("连接成功 · " + check.ms.toLocaleString() + " ms");
      } else if (action === "forget") {
        await request("connections", { action, base: address });
        const { items: updated } = await request<{ items: Connection[] }>(
          "connections",
        );
        setItems(updated);
        select(providerFor(source.base), source);
        setInfo("已移除本机保存的连接");
      } else {
        const next = await request<Source>("source", input);
        if (!desktop && next.kind === "deepseek") next.base = providers[0].base;
        if (!desktop) setItems([next]);
        onSaveSource(next);
        select(providerFor(next.base), next);
        setInfo("已启用 " + next.model);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "连接失败，请重试");
    } finally {
      setPending("");
    }
  }
  return (
    <form
      className="settings-section connections"
      onSubmit={(e) => {
        e.preventDefault();
        void submit("save");
      }}
    >
      <header className="settings-pane-head">
        <h2>模型与翻译</h2>
        <p>
          {source.configured ? (
            <>
              <i />
              正在使用{" "}
              {label === "自定义"
                ? new URL(source.base).hostname
                : label} · {source.model}
            </>
          ) : (
            "选择服务商，填写 API Key 即可启用。"
          )}
        </p>
      </header>
      <fieldset disabled={!!pending}>
        <div className="provider-tiles" role="group" aria-label="模型服务商">
          {providers.map((p) => (
            <button
              type="button"
              key={p.label}
              aria-label={p.label}
              aria-pressed={provider === p}
              onClick={() => select(p)}
            >
              <span className="provider-logo" aria-hidden="true">
                {p.logo ? (
                  <Image
                    src={p.logo}
                    alt=""
                    width={24}
                    height={24}
                    unoptimized
                  />
                ) : (
                  <Plug strokeWidth={1.7} />
                )}
              </span>
              {p.label}
              {p.base && items.some((x) => x.base === p.base) && (
                <Check className="provider-saved" aria-label="已保存" />
              )}
            </button>
          ))}
        </div>
        {custom && (
          <>
            {items.some((x) => !providerFor(x.base).base) && (
              <div className="saved-hosts">
                {items
                  .filter((x) => !providerFor(x.base).base)
                  .map((x) => (
                    <button
                      type="button"
                      key={x.base}
                      title={x.base}
                      onClick={() => select(provider, x)}
                    >
                      {new URL(x.base).host} · {x.model}
                    </button>
                  ))}
              </div>
            )}
            <label className="settings-field">
              <span>兼容 Chat Completions 的接口地址</span>
              <input
                type="url"
                required
                value={base}
                placeholder="https://example.com/v1"
                onChange={(e) => {
                  setAvailable([]);
                  setBase(e.target.value);
                  setKey("");
                  setShow(false);
                  reset();
                }}
              />
            </label>
          </>
        )}
        <div className="connection-field">
          <div>
            <label htmlFor="connection-token">API Key</label>
            {provider.portal && (
              <a href={provider.portal} target="_blank" rel="noreferrer">
                获取密钥
                <ArrowUpRight />
              </a>
            )}
          </div>
          <div className="secret-field">
            <input
              id="connection-token"
              type={show ? "text" : "password"}
              spellCheck={false}
              autoComplete="new-password"
              value={key}
              placeholder={
                known
                  ? "已配置，留空沿用现有密钥"
                  : "粘贴 " + provider.label + " API Key"
              }
              onChange={(e) => {
                setAvailable([]);
                setKey(e.target.value);
                reset();
              }}
            />
            <button
              aria-label={show ? "隐藏输入" : "显示输入"}
              type="button"
              disabled={!key}
              onClick={() => setShow(!show)}
            >
              {show ? <EyeOff /> : <Eye />}
            </button>
          </div>
        </div>
        <div className="connection-field">
          <div>
            <label htmlFor="connection-model">模型 ID</label>
            {desktop && (
              <button
                className="model-refresh"
                type="button"
                disabled={!canLoad}
                onClick={() => void submit("models")}
              >
                {pending === "models" ? "正在获取…" : "获取模型列表"}
              </button>
            )}
          </div>
          {available.length > 0 && (
            <select
              aria-label="从服务商返回的模型中选择"
              value={available.includes(model) ? model : ""}
              onChange={(e) => {
                setModel(e.target.value);
                reset();
              }}
            >
              <option value="" disabled>
                选择模型 · {available.length} 个
              </option>
              {available.map((item) => (
                <option key={item}>{item}</option>
              ))}
            </select>
          )}
          <input
            list="connection-options"
            id="connection-model"
            readOnly={!desktop && provider === providers[0]}
            required
            placeholder="输入模型 ID"
            autoComplete="off"
            spellCheck={false}
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              reset();
            }}
          />
          <datalist id="connection-options">
            {(available.length ? available : provider.models).map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          {provider.models.length > 1 && (
            <div className="saved-hosts">
              {provider.models.map((m) => (
                <button
                  type="button"
                  key={m}
                  aria-pressed={m === model}
                  onClick={() => {
                    setModel(m);
                    reset();
                  }}
                >
                  {m}
                </button>
              ))}
            </div>
          )}
        </div>
        <p className="settings-hint">
          <ShieldCheck size={14} />
          {desktop ? (
            <span>
              问答、翻译和路线图共用。密钥保存在本机。测试会向{" "}
              {address ? address.split("/")[2] : "当前接口"}{" "}
              发送一次简短请求，不含文献。
            </span>
          ) : (
            <span>
              网页版保留当前连接。密钥会发送到当前站点并由服务器加密保存至浏览器。
            </span>
          )}
        </p>
        {error ? (
          <p role="alert">{error}</p>
        ) : info ? (
          <p role="status">{info}</p>
        ) : null}
        <div className="settings-actions-row">
          {known && !current && !known.fromConfig && (
            <button
              className="forget-host"
              type="button"
              onClick={() => (forget ? void submit("forget") : setForget(true))}
            >
              {forget ? "确认移除" : "移除连接"}
            </button>
          )}
          {desktop && (
            <button
              type="button"
              className="settings-quiet-btn"
              disabled={!valid}
              onClick={() => void submit("test")}
            >
              {pending === "test" ? <LoaderCircle className="spin" /> : <Zap />}
              测试连接
            </button>
          )}
          <button
            className="settings-primary-btn"
            disabled={!valid}
            type="submit"
          >
            {pending === "save" ? "保存中…" : "保存并启用"}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
