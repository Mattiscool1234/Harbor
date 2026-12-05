export function PlatformIcon({ id }: { id: string }) {
  const common = { width: 16, height: 16, viewBox: "0 0 24 24", "aria-hidden": true as const };
  if (id === "youtube") {
    return (
      <svg {...common} className="brand youtube">
        <rect x="2" y="6" width="20" height="12" rx="3" fill="currentColor" />
        <path d="M10 9.5v5l5-2.5z" fill="#111" />
      </svg>
    );
  }
  if (id === "rumble") {
    return (
      <svg {...common} className="brand rumble">
        <circle cx="12" cy="12" r="9" fill="currentColor" />
        <path d="M9 8.5h2.2l2.8 3.2V8.5H16V15.5h-2.2L11 12.3v3.2H9z" fill="#111" />
      </svg>
    );
  }
  if (id === "twitch") {
    return (
      <svg {...common} className="brand twitch">
        <path d="M5 4h12l2 3v9h-4l-2 2h-2l-2-2H5z" fill="currentColor" />
        <path d="M10 8h1.4v4H10zm4 0H15.4v4H14z" fill="#111" />
      </svg>
    );
  }
  if (id === "kick") {
    return (
      <svg {...common} className="brand kick">
        <path d="M4 4h6l2 4 2-4h6v16h-6l-2-4-2 4H4z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg {...common} className="brand peertube">
      <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M10 8.5v7l6-3.5z" fill="currentColor" />
    </svg>
  );
}

export function Glyph({ name }: { name: "bell" | "download" | "upload" | "refresh" | "search" | "settings" }) {
  const common = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, "aria-hidden": true as const };
  if (name === "bell") return <svg {...common}><path d="M6 16V10a6 6 0 1 1 12 0v6l1.5 2h-15zM10 19a2 2 0 0 0 4 0" /></svg>;
  if (name === "download") return <svg {...common}><path d="M12 4v10M8 10l4 4 4-4M5 19h14" /></svg>;
  if (name === "upload") return <svg {...common}><path d="M12 16V6M8 10l4-4 4 4M5 19h14" /></svg>;
  if (name === "refresh") return <svg {...common} className="spin-icon"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" /></svg>;
  if (name === "search") return <svg {...common}><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>;
  return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" /></svg>;
}
