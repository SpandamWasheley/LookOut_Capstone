import { useEffect, useRef, useState } from "react";
import { CalendarRange, ChevronDown } from "lucide-react";

function formatShort(iso) {
  // "YYYY-MM-DD" -> "Nov 29" — parsed as local calendar date, not UTC
  // midnight, so a date typed for "today" never reads back as yesterday.
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// The Violations tab's date-range filter. `from`/`to` are "YYYY-MM-DD"
// strings (or "" for no bound) — the same shape <input type="date"> both
// reads and writes, so there's nothing to convert at the edges.
export function DateFilterDropdown({ from, to, onChange, onClear }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e) => {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const active = !!(from || to);
  const label = !active
    ? "Date"
    : from && to
      ? `${formatShort(from)} – ${formatShort(to)}`
      : from
        ? `From ${formatShort(from)}`
        : `Until ${formatShort(to)}`;

  return (
    <div className="relative flex-shrink-0" ref={rootRef}>
      {/* Same button classes as Type/Status — one family of control. */}
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium transition-all whitespace-nowrap"
        style={{
          background: active ? "var(--primary)" : "var(--secondary)",
          color: active ? "var(--primary-foreground)" : "var(--muted-foreground)",
          border: `1px solid ${active ? "var(--primary)" : "var(--border)"}`,
        }}
      >
        <CalendarRange size={11} /> {label}
        <ChevronDown size={11} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full mt-2 w-56 rounded-xl overflow-hidden shadow-2xl z-50 p-3"
            style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
            <label className="block text-[12px] font-medium mb-1" style={{ color: "var(--muted-foreground)" }}>From</label>
            <input
              type="date"
              value={from}
              max={to || undefined}
              onChange={(e) => onChange(e.target.value, to)}
              className="w-full px-2 py-1.5 rounded-lg text-[13px] outline-none mb-2.5"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            />
            <label className="block text-[12px] font-medium mb-1" style={{ color: "var(--muted-foreground)" }}>To</label>
            <input
              type="date"
              value={to}
              min={from || undefined}
              onChange={(e) => onChange(from, e.target.value)}
              className="w-full px-2 py-1.5 rounded-lg text-[13px] outline-none"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            />
            <button
              onClick={onClear}
              disabled={!active}
              className="w-full text-left mt-3 pt-2 text-[14px] font-medium transition-colors disabled:opacity-40 disabled:cursor-default"
              style={{ color: "var(--primary)", borderTop: "1px solid var(--border)" }}
            >
              Clear
            </button>
          </div>
        </>
      )}
    </div>
  );
}
