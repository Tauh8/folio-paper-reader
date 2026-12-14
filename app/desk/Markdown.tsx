"use client";
import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { diagramInCode, prepareMarkdown } from "./diagramText";
import Diagram from "./Diagram";

const OpenFence = createContext<number | undefined>(undefined);
const CodeBlock: Components["pre"] = ({ node, children }) => {
  const openLine = useContext(OpenFence);
  const code = node?.children[0];
  if (code?.type === "element" && code.tagName === "code") {
    const classes = code.properties.className;
    const language = Array.isArray(classes)
      ? classes.find((c) => String(c).startsWith("language-"))
      : "";
    const text = code.children[0];
    const source = text?.type === "text" ? text.value.trimEnd() : "";
    if (
      diagramInCode(String(language || "").replace(/^language-/, ""), source)
    ) {
      const incomplete =
        openLine !== undefined && node?.position?.start.line === openLine;
      return <Diagram source={incomplete ? null : source} />;
    }
  }
  return <pre>{children}</pre>;
};
type Jump = (page: number, quote?: string) => void;
const PageJump = createContext<Jump | undefined>(undefined);
const Citation: Components["a"] = ({ href, children, title }) => {
  const go = useContext(PageJump);
  return href && /^#page-\d+$/.test(href) && go ? (
    <button
      className="citation"
      title={title || "跳到对应页"}
      onClick={() => go(Number(href.slice(6)), title || undefined)}
    >
      {children}
    </button>
  ) : (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
};
export default memo(function Markdown({
  text,
  pending = false,
  go,
}: {
  text: string;
  pending?: boolean;
  go?: Jump;
}) {
  const { markdown, openLine } = prepareMarkdown(text);
  return (
    <div className="paper-markdown">
      <PageJump.Provider value={go}>
        <OpenFence.Provider value={pending ? openLine : undefined}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[
              [
                rehypeKatex,
                { trust: false, strict: "ignore", throwOnError: false },
              ],
            ]}
            components={{
              pre: CodeBlock,
              // Do not load tracking pixels or URLs suggested by document text.
              img: ({ alt }) => (alt ? <span>{alt}</span> : null),
              a: Citation,
            }}
          >
            {markdown}
          </ReactMarkdown>
        </OpenFence.Provider>
      </PageJump.Provider>
    </div>
  );
});
