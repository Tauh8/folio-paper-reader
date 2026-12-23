import { useEffect, useId, useRef, useState, type ReactNode } from "react";

// The panel follows the trigger in keyboard order. A click outside should
// keep focus on its target (especially the PDF), Escape restores the trigger.
export default function Popover({
  label,
  caption,
  trigger,
  triggerClass = "icon-btn",
  className = "",
  children,
  inline = false,
}: {
  label: string;
  caption?: string;
  trigger: ReactNode;
  triggerClass?: string;
  className?: string;
  children: ReactNode;
  /** Keep toolbar actions inline wherever there is enough room. */
  inline?: boolean;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (
        e.type === "focusin" &&
        (e.target === document.body || e.target === document.documentElement)
      ) {
        return;
      }
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      setOpen(false);
      button.current?.focus({ preventScroll: true });
    }
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div ref={root} className={"desk-popover " + className} data-open={open}>
      <button
        ref={button}
        type="button"
        className={triggerClass}
        title={label}
        data-caption={caption}
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        {trigger}
      </button>
      {(open || inline) && (
        <div
          id={id}
          className="popover-content"
          role="group"
          aria-label={label}
          onClick={(e) => {
            const target = (e.target as Element).closest("button, a[href]");
            if (!open || !target) return;
            if (target.hasAttribute("data-keep-open")) return;
            setOpen(false);
            if (e.detail === 0) button.current?.focus({ preventScroll: true });
          }}
          onKeyDown={(e) => {
            if (
              !open ||
              !(e.target instanceof HTMLElement) ||
              !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
            )
              return;
            const items = [
              ...e.currentTarget.querySelectorAll<HTMLElement>(
                "button:not(:disabled), a[href], summary",
              ),
            ].filter(
              (item) =>
                !item.matches("details:not([open]) :not(summary)") &&
                item.getClientRects().length,
            );
            const i = items.indexOf(e.target);
            if (i < 0) return;
            e.preventDefault();
            const next =
              e.key === "Home"
                ? 0
                : e.key === "End"
                  ? items.length - 1
                  : (i + (e.key === "ArrowUp" ? -1 : 1) + items.length) %
                    items.length;
            items[next]?.focus();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
