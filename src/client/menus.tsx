import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export function MoreMenu({ label = "More", items }: { label?: string; items: { id: string; label: string; onSelect: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const firstRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    firstRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  function close(restore = true) {
    setOpen(false);
    if (restore) buttonRef.current?.focus();
  }
  return (
    <>
      <button ref={buttonRef} className="ghost" type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? titleId : undefined} onClick={() => setOpen(true)}>
        ⋯ {label}
      </button>
      {open && (
        <div className="sheet-backdrop" onClick={() => close()}>
          <div className="sheet stack" role="menu" id={titleId} aria-label={label} onClick={(event) => event.stopPropagation()}>
            {items.map((item, index) => (
              <button
                key={item.id}
                ref={index === 0 ? firstRef : undefined}
                className="ghost menu-item"
                type="button"
                role="menuitem"
                onClick={() => {
                  close(false);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            ))}
            <button className="text-btn" type="button" onClick={() => close()}>Cancel</button>
          </div>
        </div>
      )}
    </>
  );
}

export function ChecklistSheet({
  title,
  summary,
  children,
}: {
  title: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLElement>("input, select, button")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  return (
    <>
      <button ref={buttonRef} className="summary-row" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <span>{title}</span>
        <span className="subline">{summary}</span>
      </button>
      {open && (
        <div className="sheet-backdrop" onClick={() => { setOpen(false); buttonRef.current?.focus(); }}>
          <div ref={panelRef} className="sheet stack" role="dialog" aria-label={title} onClick={(event) => event.stopPropagation()}>
            <div className="spread">
              <strong>{title}</strong>
              <button className="text-btn" type="button" onClick={() => { setOpen(false); buttonRef.current?.focus(); }}>Done</button>
            </div>
            {children}
          </div>
        </div>
      )}
    </>
  );
}
