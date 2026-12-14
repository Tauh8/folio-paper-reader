import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
} from "react";
import {
  ArrowRight,
  Check,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  House,
  Inbox,
  Pencil,
  Search,
  Trash2,
} from "lucide-react";
import { Modal } from "./Dialogs";
import {
  type Filing,
  join,
  leaf,
  parent,
  placement,
  relocate,
  restructure,
  slash,
  validName,
  within,
} from "./filing";
import type { Paper } from "./data";
import FolioSpark from "./FolioSpark";

export type Action = "create" | "rename" | "transfer" | "delete" | "move";
export type Request = { action: Action; path: string; papers?: Paper[] };
export type FileDrag = { papers: Paper[] } | { folder: string };
export type Folders = {
  open: (path: string) => void;
  menu: (e: MouseEvent, path: string) => void;
  drop: (path: string, root?: boolean) => React.HTMLAttributes<HTMLElement>;
  drag: (payload: FileDrag) => React.HTMLAttributes<HTMLElement>;
  counts: Map<string, number>;
};

export function useDrag(move: (what: FileDrag, target: string) => void) {
  const from = useRef<FileDrag | null>(null),
    over = useRef<HTMLElement | null>(null);
  function highlight(el: HTMLElement | null) {
    if (over.current) delete over.current.dataset.over;
    over.current = el;
    if (el) el.dataset.over = "true";
  }
  function end() {
    from.current = null;
    highlight(null);
  }
  function drag(payload: FileDrag) {
    return {
      draggable: true,
      onDragStart: (e: DragEvent<HTMLElement>) => {
        e.stopPropagation();
        from.current = payload;
        e.dataTransfer.setData("application/x-folio-library", "move");
        e.dataTransfer.effectAllowed = "move";
      },
      onDragEnd: end,
    };
  }
  function drop(path: string, root = false) {
    function accept() {
      const item = from.current;
      if (!item) return false;
      return "folder" in item
        ? (!!path || root) &&
            !within(path, item.folder) &&
            parent(item.folder) !== path
        : !root && item.papers.some((p) => p.folder !== path);
    }
    return {
      onDragOver: (e: DragEvent<HTMLElement>) => {
        if (!accept()) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "move";
        highlight(e.currentTarget);
      },
      onDragLeave: (e: DragEvent<HTMLElement>) => {
        if (
          over.current === e.currentTarget &&
          !e.currentTarget.contains(e.relatedTarget as Node | null)
        )
          highlight(null);
      },
      onDrop: (e: DragEvent<HTMLElement>) => {
        if (!accept() || !from.current) return;
        e.preventDefault();
        e.stopPropagation();
        const payload = from.current;
        end();
        move(payload, path);
      },
    };
  }
  return { drag, drop };
}

// The local file actions load after the menu opens. Reposition as its height changes.
export function PaperMenu({
  at,
  children,
}: {
  at: { x: number; y: number; alignRight: boolean };
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const place = () => {
      const x = at.alignRight ? at.x - el.offsetWidth : at.x;
      const y =
        at.alignRight &&
        at.y + el.offsetHeight > innerHeight - 8 &&
        at.y - 38 > el.offsetHeight
          ? at.y - el.offsetHeight - 38
          : at.y;
      el.style.left =
        Math.max(6, Math.min(x, innerWidth - el.offsetWidth - 6)) + "px";
      el.style.top =
        Math.max(6, Math.min(y, innerHeight - el.offsetHeight - 6)) + "px";
    };
    const observer = new ResizeObserver(place);
    place();
    observer.observe(el);
    window.addEventListener("resize", place);
    el.querySelector("button")?.focus({ preventScroll: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [at]);
  return (
    <div
      className="menu-host popup paper-context"
      role="group"
      aria-label="文献操作"
      ref={ref}
    >
      {children}
    </div>
  );
}

export function FolderMenu({
  at,
  close,
  run,
  ai,
}: {
  at: { x: number; y: number; path: string };
  close: () => void;
  run: (a: Action) => void;
  ai?: (path: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.querySelector("button")?.focus({ preventScroll: true });
    function outside(e: Event) {
      if (!el.contains(e.target as Node)) close();
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key);
    };
  }, [close]);
  return (
    <div
      role="group"
      aria-label="文件夹操作"
      className="folder-menu"
      ref={ref}
      style={{
        left: Math.max(6, Math.min(at.x, innerWidth - 202)),
        top: Math.max(6, Math.min(at.y, innerHeight - 260)),
      }}
      onBlur={(e) => {
        if (
          e.relatedTarget &&
          !e.currentTarget.contains(e.relatedTarget as Node)
        )
          close();
      }}
    >
      <strong title={at.path}>{leaf(at.path)}</strong>
      <button onClick={() => run("create")}>
        <FolderPlus />
        新建子文件夹
      </button>
      <button onClick={() => run("rename")}>
        <Pencil />
        重命名
      </button>
      <button onClick={() => run("transfer")}>
        <FolderInput />
        移动文件夹
      </button>
      {ai && (
        <button onClick={() => ai(at.path)}>
          <FolioSpark />
          AI 整理此文件夹
        </button>
      )}
      <button className="danger" onClick={() => run("delete")}>
        <Trash2 />
        删除文件夹
      </button>
    </div>
  );
}

export function DirectoryBar({
  path,
  folders,
  actions,
  recursive,
  change,
}: {
  path: string;
  folders: string[];
  actions: Folders;
  recursive: boolean;
  change: (v: boolean) => void;
}) {
  const [expanded, toggle] = useState(false);
  const children = folders.filter((f) => parent(f) === path);
  const pieces = path ? path.split(slash) : [];
  if (!path && !children.length) return null;
  return (
    <div className="dir-browser">
      <div className="dir-breadcrumb">
        {path ? (
          <>
            <div>
              <button
                title="我的文献"
                onClick={() => actions.open("")}
                {...actions.drop("", true)}
              >
                <House size={15} />
              </button>
              {pieces.map((part, i) => {
                const p = pieces.slice(0, i + 1).join(slash);
                return (
                  <span key={p}>
                    <ChevronRight size={13} />
                    <button
                      title={p}
                      aria-current={p === path ? "location" : undefined}
                      onClick={() => actions.open(p)}
                      {...actions.drop(p)}
                    >
                      {part}
                    </button>
                  </span>
                );
              })}
              <button
                onClick={(e) => actions.menu(e, path)}
                title="文件夹操作"
                aria-label="文件夹操作"
              >
                <Ellipsis size={16} />
              </button>
            </div>
            {children.length > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={recursive}
                  onChange={(e) => change(e.target.checked)}
                />
                包含子文件夹
              </label>
            )}
          </>
        ) : (
          <button onClick={() => toggle(!expanded)} aria-expanded={expanded}>
            <ChevronRight size={14} />
            {expanded ? "收起文件夹" : "显示文件夹"} · {children.length}
          </button>
        )}
      </div>
      {!!children.length && (path || expanded) && (
        <div className="dir-grid">
          {children.map((dir) => (
            <button
              key={dir}
              onClick={() => actions.open(dir)}
              onContextMenu={(e) => actions.menu(e, dir)}
              title={dir}
              {...actions.drag({ folder: dir })}
              {...actions.drop(dir)}
            >
              <Folder />
              <span>{leaf(dir)}</span>
              <small>{actions.counts.get(dir) || 0}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function FileDialog({
  request,
  folders,
  all,
  close,
  apply,
  protectedFolder,
}: {
  request: Request;
  folders: string[];
  all: Paper[];
  close: () => void;
  apply: (change: Filing, open?: string) => void;
  protectedFolder: boolean;
}) {
  const { action, path, papers = [] } = request;
  const [name, setName] = useState(action === "rename" ? leaf(path) : "");
  const [selected, choose] = useState(
    action === "transfer" || action === "rename" ? parent(path) : path,
  );
  const [search, query] = useState(""),
    [error, fail] = useState("");
  const move = action === "move",
    transfer = action === "transfer",
    deleting = action === "delete",
    creating = action === "create";
  const titles = {
    move: "移动文献",
    create: path ? "新建子文件夹" : "新建文件夹",
    rename: "重命名文件夹",
    transfer: "移动文件夹",
    delete: "删除文件夹",
  };
  const options = ["", ...folders].filter(
    (f) =>
      !(transfer && within(f, path)) &&
      (f || (move ? "未分类" : "顶层目录"))
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  const dest = transfer
    ? join(selected, leaf(path))
    : name.trim()
      ? join(selected, name.trim())
      : selected;
  const n = deleting ? all.filter((p) => within(p.folder, path)).length : 0;
  const reason =
    deleting && protectedFolder
      ? "此目录或其子目录绑定了研究路线图。请先在路线图中解除绑定，再删除文件夹。"
      : "";
  return (
    <Modal title={titles[action]} onClose={close}>
      <form
        className="dialog-body filing-dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (reason) return;
          if (
            (creating || action === "rename" || (move && name.trim())) &&
            !validName(name)
          ) {
            fail("请输入有效名称，不能包含斜杠或控制字符。");
            return;
          }
          if (!deleting && (!move || name.trim()) && folders.includes(dest)) {
            fail("目标位置已有同名文件夹。");
            return;
          }
          try {
            if (move || creating) {
              const edits = move ? relocate(papers, dest) : [];
              if (move && !edits.length) {
                fail("文献已在这个位置。");
                return;
              }
              apply(
                placement(edits, folders, [dest]),
                creating ? dest : undefined,
              );
            } else
              apply(
                restructure(path, deleting ? null : dest, folders, all),
                deleting ? parent(path) : dest,
              );
          } catch (e) {
            fail((e as Error).message);
          }
        }}
      >
        {deleting ? (
          <>
            <strong>删除「{path}」及其子文件夹？</strong>
            <p>
              {n} 篇文献将移至「{parent(path) || "未分类"}
              」。PDF、批注和阅读记录都会保留。
            </p>
          </>
        ) : (
          <>
            {(move || transfer) && (
              <>
                <div className="dest-summary">
                  {move
                    ? papers.length === 1
                      ? papers[0].title
                      : papers.length + " 篇文献"
                    : path}
                  <ArrowRight size={15} />
                  <strong>{dest || (move ? "未分类" : "顶层目录")}</strong>
                </div>
                <label className="dest-search">
                  <Search size={15} />
                  <input
                    autoFocus
                    placeholder="搜索文件夹"
                    aria-label="搜索文件夹"
                    value={search}
                    onChange={(e) => {
                      query(e.target.value);
                      fail("");
                    }}
                  />
                </label>
                <div className="dest-list">
                  {options.map((f) => (
                    <button
                      key={f}
                      type="button"
                      title={f || (move ? "未分类" : "顶层目录")}
                      aria-pressed={selected === f}
                      onClick={() => {
                        choose(f);
                        fail("");
                      }}
                    >
                      {f ? (
                        selected === f ? (
                          <FolderOpen />
                        ) : (
                          <Folder />
                        )
                      ) : (
                        <Inbox />
                      )}
                      <span>{f || (move ? "未分类" : "顶层目录")}</span>
                      {selected === f && <Check />}
                    </button>
                  ))}
                  {!options.length && <p>找不到匹配的文件夹</p>}
                </div>
              </>
            )}
            {!transfer && (
              <label>
                {move
                  ? "在所选位置新建文件夹（可选）"
                  : selected
                    ? "上级目录 · " + selected
                    : "文件夹名称"}
                <input
                  autoFocus={!move}
                  maxLength={80}
                  required={!move}
                  placeholder={move ? "留空则直接移入所选位置" : "输入名称"}
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    fail("");
                  }}
                />
              </label>
            )}
          </>
        )}
        {(reason || error) && (
          <p role="alert" className="error">
            {reason || error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="quiet-btn" onClick={close}>
            取消
          </button>
          <button
            disabled={!!reason}
            className={deleting ? "remove-btn" : "primary"}
          >
            {deleting
              ? "删除文件夹"
              : creating
                ? "创建"
                : action === "rename"
                  ? "保存"
                  : "移动"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
