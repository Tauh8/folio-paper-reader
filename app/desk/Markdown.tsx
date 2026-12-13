"use client";
import { createContext, memo, useContext } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import { diagramInCode, prepareMarkdown } from "./diagramText";
import Diagram from "./Diagram";

const Streaming = createContext(false);
const CodeBlock: Components["pre"] = ({ node, children }) => {
  const pending = useContext(Streaming);
  const code = node?.children[0];
  if (code?.type === "element" && code.tagName === "code") {
    const classes = code.properties.className;
    const language = Array.isArray(classes)
      ? classes.find((c) => String(c).startsWith("language-"))
      : "";
    const text = code.children[0];
    if (
      text?.type === "text" &&
      diagramInCode(
        String(language || "").replace(/^language-/, ""),
        text.value,
      )
    ) {
      return <Diagram source={text.value.trimEnd()} pending={pending} />;
    }
  }
  return <pre>{children}</pre>;
};
export default memo(function Markdown({
  text,
  pending = false,
  go,
}: {
  text: string;
  pending?: boolean;
  go?: (page: number, quote?: string) => void;
}) {
  return (
    <div className="paper-markdown">
      <Streaming.Provider value={pending}>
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
            a: ({ href, children, title }) =>
              href && /^#page-\d+$/.test(href) && go ? (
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
              ),
          }}
        >
          {prepareMarkdown(text)}
        </ReactMarkdown>
      </Streaming.Provider>
    </div>
  );
});
