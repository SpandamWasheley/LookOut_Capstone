import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

const STATUS_OPTIONS = [
  { key: "active", label: "Unassigned", color: "#ef4444" },
  { key: "dispatched", label: "Assigned", color: "#3b82f6" },
  { key: "needs_reassignment", label: "Needs Reassignment", color: "#f97316" },
];

// Selecting all three is identical to "All" (no filter) — a redundant,
// confusing state when "All" already sits right next to this dropdown — so
// the last one is disabled with a tooltip explaining why. Same rule
// TypeFilterDropdown applies to violation types.
const MAX_SELECTABLE = STATUS_OPTIONS.length - 1;

// The Violations tab's status filter. `selected` is a Set of "active" |
// "dispatched" | "needs_reassignment"; empty means "All" (no filter).
export function StatusFilterDropdown({ selected, onToggle, onClear }) {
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

  const label = selected.size === 0
    ? "All"
    : STATUS_OPTIONS.filter((o) => selected.has(o.key)).map((o) => o.label).join(" + ");

  return (
    <div className="relative flex-shrink-0" ref={rootRef}>
      {/* Exactly TypeFilterDropdown's button classes/sizing — the two sit
          side by side and read as one family of control. */}
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium transition-all whitespace-nowrap"
        style={{
          background: selected.size > 0 ? "var(--primary)" : "var(--secondary)",
          color: selected.size > 0 ? "var(--primary-foreground)" : "var(--muted-foreground)",
          border: `1px solid ${selected.size > 0 ? "var(--primary)" : "var(--border)"}`,
        }}
      >
        {label}
        <ChevronDown size={11} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full mt-2 w-fit rounded-xl overflow-hidden shadow-2xl z-50 py-1"
            style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
            {STATUS_OPTIONS.map((o) => {
              const checked = selected.has(o.key);
              const disabled = !checked && selected.size >= MAX_SELECTABLE;
              return (
                <label
                  key={o.key}
                  className="flex items-center gap-2.5 px-3.5 py-1 transition-colors"
                  style={{ cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.4 : 1 }}
                  title={disabled
                    ? `Selecting all ${STATUS_OPTIONS.length} statuses is the same as "All" — leave at least one unselected.`
                    : undefined}
                  onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = "var(--secondary)"; }}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={() => onToggle(o.key)}
                    className="w-3.5 h-3.5 rounded"
                    style={{ accentColor: o.color }}
                  />
                  <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: o.color }} />
                  <span className="text-[15px] font-medium whitespace-nowrap" style={{ color: "var(--foreground)" }}>
                    {o.label}
                  </span>
                </label>
              );
            })}
            <button
              onClick={onClear}
              disabled={selected.size === 0}
              className="w-full text-left px-3.5 py-1 text-[14px] font-medium transition-colors disabled:opacity-40 disabled:cursor-default"
              style={{ color: "var(--primary)", borderTop: "1px solid var(--border)" }}
            >
              Clear all
            </button>
          </div>
        </>
      )}
    </div>
  );
}
