"use client";
import { useMemo, useState } from "react";
import { readLocal, saveLocal } from "./data";
import {
  ChevronRight,
  Compass,
  Folder,
  Ellipsis,
  FolderOpen,
} from "lucide-react";

import type { Folders } from "./FileManager";
type Branch = { name: string; path: string; children: Map<string, Branch> };
export default function FolderTree({
  ready,
  folders,
  active,
  roadmapFolders,
  actions,
}: {
  ready: boolean;
  folders: string[];
  active: string;
  roadmapFolders?: Set<string>;
  actions: Folders;
}) {
  const initial = folders.filter((f) => !f.includes(" / "));
  const saved = () =>
    new Set(ready ? readLocal("expandedFolders", initial) : initial);
  const [expanded, setExpanded] = useState(saved);
  const [lastView, setLastView] = useState("");
  if (lastView !== active) {
    setLastView(active);
    if (active.startsWith("folder:")) {
      const names = active.slice(7).split(" / "),
        next = new Set(expanded);
      for (let i = 1; i < names.length; i++)
        next.add(names.slice(0, i).join(" / "));
      setExpanded(next);
    }
  }
  const roots = useMemo(() => {
    const root = new Map<string, Branch>();
    for (const folder of folders) {
      let nodes = root,
        path = "";
      for (const name of folder.split(" / ")) {
        path = path ? path + " / " + name : name;
        if (!nodes.has(name))
          nodes.set(name, { name, path, children: new Map() });
        nodes = nodes.get(name)!.children;
      }
    }
    return root;
  }, [folders]);
  function toggle(path: string) {
    setExpanded((old) => {
      const next = new Set(old);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      saveLocal("expandedFolders", [...next]);
      return next;
    });
  }
  function rows(nodes: Map<string, Branch>, depth: number): React.ReactNode {
    return Array.from(nodes.values(), (node) => (
      <div key={node.path}>
        <div
          className="folder-branch"
          onContextMenu={(e) => actions.menu(e, node.path)}
          {...actions.drop(node.path)}
          {...actions.drag({ folder: node.path })}
          style={{ paddingLeft: Math.min(depth, 3) * 8 }}
        >
          {node.children.size > 0 && (
            <button
              className="folder-expand"
              aria-label={
                (expanded.has(node.path) ? "收起" : "展开") + node.name
              }
              aria-expanded={expanded.has(node.path)}
              title={expanded.has(node.path) ? "收起文件夹" : "展开文件夹"}
              onClick={() => toggle(node.path)}
            >
              <ChevronRight size={13} />
            </button>
          )}
          <button
            className={
              "nav-item " + (active === "folder:" + node.path ? "active" : "")
            }
            title={node.path}
            onClick={() => {
              actions.open(node.path);
              if (node.children.size && !expanded.has(node.path))
                toggle(node.path);
            }}
          >
            {active === "folder:" + node.path ? <FolderOpen /> : <Folder />}
            <span>{node.name}</span>
            {roadmapFolders?.has(node.path) && (
              <Compass
                className="folder-roadmap-indicator"
                size={13}
                aria-label="已绑定研究路线图"
              />
            )}
          </button>
          <button
            title={node.path + " · 文件夹操作"}
            aria-label={node.path + " · 文件夹操作"}
            className="folder-more"
            onClick={(e) => actions.menu(e, node.path)}
          >
            <small>{actions.counts.get(node.path) || 0}</small>
            <Ellipsis size={15} />
          </button>
        </div>
        {expanded.has(node.path) && rows(node.children, depth + 1)}
      </div>
    ));
  }
  return <div className="folder-tree">{rows(roots, 0)}</div>;
}
