import Image from "next/image";
import { memo } from "react";
import type { ExcerptRun } from "./selection";

export default memo(function OriginalExcerpt({
  runs,
  text,
  size,
}: {
  runs: ExcerptRun[];
  text: string;
  size: number;
}) {
  return (
    <blockquote className="original-excerpt" style={{ fontSize: size }}>
      {runs.length
        ? runs.map((run, i) =>
            run.image ? (
              <span className="excerpt-equation" key={i}>
                <Image
                  unoptimized
                  width={run.image.width}
                  height={run.image.height}
                  alt=""
                  src={run.image.src}
                  style={{ width: run.image.widthEm + "em" }}
                />
                <span className="equation-text">{run.text}</span>
              </span>
            ) : (
              <span
                key={i}
                style={{
                  fontFamily: "ExcerptSpace, " + run.font,
                  fontSize: run.scale + "em",
                  verticalAlign:
                    run.script === "_"
                      ? "sub"
                      : run.script === "^"
                        ? "super"
                        : undefined,
                }}
              >
                {run.text}
              </span>
            ),
          )
        : text || "等待选择原文…"}
    </blockquote>
  );
});
