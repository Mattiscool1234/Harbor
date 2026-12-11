import { useEffect, useId, useRef, useState, type ReactNode } from "react";

type MenuItem = { id: string; label: string } & ({ href: string; onSelect?: never } | { href?: never; onSelect: () => void });

export function MoreMenu({ label = "More", iconOnly = false, items }: { label?: string; iconOnly?: boolean; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const choices = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') || []);
    choices()[0]?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
        return;
      }
      if (!menuRef.current?.contains(document.activeElement)) return;
      const links = choices();
      if (!links.length) return;
      const current = links.findIndex((element) => element === document.activeElement);
      let next: number;
      if (event.key === "ArrowDown") next = (current + 1) % links.length;
      else if (event.key === "ArrowUp") next = (current < 0 ? links.length - 1 : (current - 1 + links.length) % links.length);
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = links.length - 1;
      else return;
      event.preventDefault();
      links[next]?.focus();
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
      <button ref={buttonRef} className={iconOnly ? "card-more" : "ghost"} type="button" aria-label={iconOnly ? label : undefined} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? titleId : undefined} onClick={() => setOpen(true)}>
        {iconOnly ? <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="12" cy="19" r="1.6" /></svg> : `⋯ ${label}`}
      </button>
      {open && (
        <div className="sheet-backdrop" onClick={() => close()}>
          <div ref={menuRef} className="sheet stack" role="menu" id={titleId} aria-label={label} onClick={(event) => event.stopPropagation()}>
            {items.map((item) => item.href ? (
              <a key={item.id} className="ghost menu-item" role="menuitem" href={item.href} target="_blank" rel="noopener noreferrer" onClick={() => close()}>{item.label}</a>
            ) : (
              <button
                key={item.id}
                className="ghost menu-item"
                type="button"
                role="menuitem"
                onClick={() => {
                  close();
                  item.onSelect?.();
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
