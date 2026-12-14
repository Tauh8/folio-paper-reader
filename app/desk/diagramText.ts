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

function inlineMath(text: string) {
  return text
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, v) => "$" + v + "$")
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, v) => "\n$$\n" + v + "\n$$\n")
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
