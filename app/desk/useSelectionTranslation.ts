import { useEffect, useRef, useState } from "react";
import type { Source } from "./data";
import { streamAI } from "./translationStream";

export function useSelectionTranslation(
  active: boolean,
  source: Source,
  lang: string,
  academic: boolean,
  picked: string,
  retry: number,
) {
  const cache = useRef(new Map<string, string>());
  const sourceId = source.kind + "|" + source.base + "|" + source.model;
  const [result, setResult] = useState<{
    key: string;
    text: string;
    error: string;
    pending: boolean;
  } | null>(null);
  const translationKey = [sourceId, lang, academic, picked].join("\u0000");
  const current = result?.key === translationKey ? result : null;
  const translation = current?.text || "",
    transErr = current?.error || "",
    transBusy = !!picked && (current?.pending ?? true);
  useEffect(() => {
    if (!active || !picked) return;
    const ctrl = new AbortController();
    const key = translationKey;
    async function translate() {
      let text = cache.current.get(key) || "";
      const publish = (pending: boolean, error = "") => {
        if (!ctrl.signal.aborted) setResult({ key, text, pending, error });
      };
      if (text) {
        publish(false);
        return;
      }
      try {
        text = await streamAI(
          "translate",
          { text: picked, language: lang, academic },
          ctrl.signal,
          (chunk) => {
            text = chunk;
            publish(true);
          },
        );
        if (ctrl.signal.aborted) return;
        if (cache.current.size > 90) cache.current.clear();
        cache.current.set(key, text);
        publish(false);
      } catch (e) {
        publish(false, (e as Error).message);
      }
    }
    const timer = setTimeout(translate, 80);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [active, picked, translationKey, lang, academic, retry]);
  return { translationKey, translation, transErr, transBusy };
}
