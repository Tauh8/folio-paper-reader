// Only infer diagrams for text blocks with an unambiguous Mermaid declaration.
const declaration =
  /^(?:(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)\b|(?:sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|mindmap|timeline|gantt|pie|journey|gitGraph|quadrantChart|xychart(?:-beta)?|block-beta)\b)/;
export function diagramInCode(language: string, source: string) {
  const hint = language.toLowerCase();
  return (
    hint === "mermaid" ||
    (["", "text", "plaintext", "txt"].includes(hint) &&
      declaration.test(source.trimStart()))
  );
}

export function diagramSource(raw: string) {
  if (raw.length > 16000) throw Error("图表超出本地渲染长度限制。");
  // Keep the app's renderer settings. Ignore model-supplied themes, links and overrides.
  const source = raw
    .trim()
    .replace(/^---[^\S\n]*\n[\s\S]*?\n---[^\S\n]*(?:\n|$)/, "")
    .replace(/^[ \t]*%%\{[\s\S]*?\}%%[ \t]*(?:\n|$)/gm, "")
    .replace(/^[ \t]*(?:click|linkStyle)\s+[^\n]*$/gim, "")
    .trim();
  if (source.includes("%%{") || /^\s*---/m.test(source))
    throw Error("图表配置不完整。");
  return source;
}

// Try Mermaid's original syntax first. On a parse error, quote plain flowchart
// labels containing punctuation, keeping IDs, edges, subgraphs and shapes intact.
export function quoteFlowLabels(source: string) {
  if (!/^(?:flowchart|graph)\b/.test(source)) return source;
  return source.replace(
    /(\b[\w-]+)(\[([^\[\]"\n]+)\]|\{([^{}"\n]+)\})/g,
    (all, id, group, box, decision) => {
      const label: string = box ?? decision;
      if (/^(?:\(.*\)|\/.*[/\\]|\\.*[/\\]|\{.*\})$/.test(label)) return all;
      return id + group[0] + '"' + label + '"' + group.at(-1);
    },
  );
}

function isMarkdownTableLine(line: string) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  if (trimmed.startsWith("|") || trimmed.endsWith("|")) return true;
  return /[^\\]\|.*[^\\]\|/.test(trimmed);
}

function promoteDisplayMath(text: string) {
  const lines = text.split("\n");
  const out: string[] = [];
  let inBlockMath = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:>[ \t]*)*\$\$[ \t]*$/.test(trimmed)) {
      inBlockMath = !inBlockMath;
      out.push(line);
      continue;
    }
    if (inBlockMath || !line.includes("$$") || isMarkdownTableLine(line)) {
      out.push(line);
      continue;
    }
    const standalone = line.match(
      /^([ \t]*(?:>[ \t]*)*)\$\$([^\n]+?)\$\$[ \t]*$/,
    );
    if (standalone) {
      const [, prefix, expr] = standalone;
      const inner = expr.trim();
      if (inner && !inner.includes("$$")) {
        out.push(`${prefix}$$`, `${prefix}${inner}`, `${prefix}$$`);
        continue;
      }
    }
    // Promote single-line $$...$$ embedded in non-table prose while leaving
    // inline backtick code untouched.
    const prefixMatch = line.match(/^([ \t]*(?:>[ \t]*)*)/);
    const prefix = prefixMatch ? prefixMatch[1] : "";
    const parts = line.split(/(\x60[^\x60\n]+\x60)/g);
    let changed = false;
    const rewritten = parts
      .map((part, idx) => {
        if (idx % 2) return part;
        return part.replace(/\$\$([^\n$]+?)\$\$/g, (all, expr: string) => {
          const inner = expr.trim();
          if (!inner) return all;
          changed = true;
          return `\n${prefix}$$\n${prefix}${inner}\n${prefix}$$\n`;
        });
      })
      .join("");
    if (changed) {
      for (const piece of rewritten.split("\n")) {
        if (piece.trim() || piece === prefix) out.push(piece);
      }
    } else {
      out.push(line);
    }
  }
  return out.join("\n");
}

function inlineMath(text: string) {
  const withDelimiters = text
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, v) => "$" + v + "$")
    .replace(/\\\[([\s\S]*?)\\\]/g, (all, v: string, offset: number) => {
      const lineStart = text.lastIndexOf("\n", offset) + 1;
      const lineEnd = text.indexOf("\n", offset + all.length);
      const fullLine = text.slice(
        lineStart,
        lineEnd === -1 ? text.length : lineEnd,
      );
      if (isMarkdownTableLine(fullLine)) return "$" + v.trim() + "$";
      return "\n$$\n" + v + "\n$$\n";
    });
  return promoteDisplayMath(withDelimiters)
    .replace(/\[第\s*(\d+)\s*页\](?!\()/g, "[第 $1 页](#page-$1)")
    .split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$|\x60[^\x60\n]+\x60)/g)
    .map((s, i) =>
      i % 2
        ? s
        : s.replace(
            /([A-Za-z\u{1D400}-\u{1D7FF}]+(?:[_^]\{[^{}\n]{1,64}\})+)/gu,
            (v) => "$" + v.normalize("NFKC") + "$",
          ),
    )
    .join("");
}

export function prepareMarkdown(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [],
    prose: string[] = [];
  let openLine: number | undefined;
  function lineAt(start: number) {
    return start ? out.slice(0, start).join("\n").split("\n").length + 1 : 1;
  }
  function flush() {
    if (prose.length) out.push(inlineMath(prose.splice(0).join("\n")));
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const marker = line.match(/^(?:[ \t]*>[ \t]?)*[ \t]*(\x60{3,}|~{3,})/);
    if (marker) {
      flush();
      const start = out.length;
      out.push(line);
      const closing = new RegExp(
        "^(?:[ \\t]*>[ \\t]?)*[ \\t]*" +
          marker[1][0] +
          "{" +
          marker[1].length +
          ",}[ \\t]*$",
      );
      while (++i < lines.length) {
        out.push(lines[i]);
        if (closing.test(lines[i])) break;
      }
      // Use the normalized line number, since math can introduce newlines.
      if (i === lines.length) openLine = lineAt(start);
    } else if (
      declaration.test(line.trim()) &&
      (i === 0 || !lines[i - 1].trim()) &&
      /^(?:(?:flowchart|graph)\s+(?:TD|TB|LR|RL|BT)|sequenceDiagram)\s*;?\s*$/.test(
        line.trim(),
      ) &&
      lines[i + 1]?.trim()
    ) {
      flush();
      const start = out.length;
      out.push("~~~mermaid", line);
      while (i + 1 < lines.length && lines[i + 1].trim()) out.push(lines[++i]);
      // A synthetic closing marker is not evidence of a finished diagram.
      if (i === lines.length - 1 || (i === lines.length - 2 && !lines[i + 1]))
        openLine = lineAt(start);
      out.push("~~~");
    } else prose.push(line);
  }
  flush();
  return { markdown: out.join("\n"), openLine };
}
