import { useRef, useLayoutEffect } from "react";

function fitQuestion(area: HTMLTextAreaElement) {
  if (!area.clientWidth) return;
  area.style.height = "auto";
  area.style.height = area.scrollHeight + "px";
}

export function useQuestionInput(draft: string) {
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (input.current) fitQuestion(input.current);
  }, [draft]);
  useLayoutEffect(() => {
    const area = input.current;
    if (!area) return;
    let width = area.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (width === area.clientWidth) return;
      width = area.clientWidth;
      // A height write here would resize the observed composer and chat
      // log during the same WebKit delivery, especially on first reveal.
      cancelAnimationFrame(frame);
      if (width) frame = requestAnimationFrame(() => fitQuestion(area));
    });
    observer.observe(area.parentElement!);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return input;
}
