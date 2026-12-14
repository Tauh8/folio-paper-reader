import { useLayoutEffect, useRef, useState } from "react";
import { followTail } from "./answerScroll";

export function useAnswerScroll(turn: string | undefined) {
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const control = useRef<ReturnType<typeof followTail> | null>(null);
  const [away, setAway] = useState(false);
  function bottom() {
    control.current?.bottom();
  }
  useLayoutEffect(() => {
    const tail = followTail(viewport.current!, content.current!, setAway);
    control.current = tail;
    return () => {
      tail.disconnect();
      control.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    control.current?.newTurn();
  }, [turn]);
  return { viewport, content, away, bottom };
}
