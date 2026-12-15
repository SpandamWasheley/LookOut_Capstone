import { useEffect, useRef, useState } from "react";
import { ChevronDown, UserCog } from "lucide-react";

// Admin-only: filter Records to what one dispatcher/admin touched (assigned,
// resolved, or dismissed). Single-select, unlike the others here — "which
// one person" isn't a set of up-to-2 like Status/Type/Outcome are.
// `dispatchers` is the raw /api/dispatchers/ list; `selected` is a user id
// or null for "All dispatchers".
// `placeholder` is the button's wording while nobody is picked and `allLabel` the menu's
// "everyone" row: both default to the dispatcher wording, and the person page says "Filed By".
export function DispatcherFilterDropdown({ dispatchers, selected, onSelect, placeholder = "All Dispatchers", allLabel = "All Dispatchers" }) {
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

  const selectedUser = dispatchers.find((d) => d.id === selected);
  const label = selectedUser ? (selectedUser.display_name || selectedUser.username) : placeholder;

  return (
    <div className="relative flex-shrink-0" ref={rootRef}>
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium transition-all whitespace-nowrap"
        style={{
          background: selected ? "var(--primary)" : "var(--secondary)",
          color: selected ? "var(--primary-foreground)" : "var(--muted-foreground)",
          border: `1px solid ${selected ? "var(--primary)" : "var(--border)"}`,
        }}
      >
        <UserCog size={11} /> {label}
        <ChevronDown size={11} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s" }} />
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-full mt-2 w-56 max-h-72 overflow-y-auto rounded-xl shadow-2xl z-50 py-1"
            style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
            <button
              onClick={() => { onSelect(null); setOpen(false); }}
              className="w-full text-left px-3.5 py-1.5 text-[14px] font-medium transition-colors"
              style={{ color: !selected ? "var(--primary)" : "var(--foreground)", background: !selected ? "var(--secondary)" : "transparent" }}
            >
              {allLabel}
            </button>
            {dispatchers.map((d) => {
              const isSelected = d.id === selected;
              return (
                <button
                  key={d.id}
                  onClick={() => { onSelect(d.id); setOpen(false); }}
                  className="w-full text-left px-3.5 py-1.5 text-[14px] font-medium transition-colors truncate"
                  style={{ color: isSelected ? "var(--primary)" : "var(--foreground)", background: isSelected ? "var(--secondary)" : "transparent" }}
                >
                  {d.display_name || d.username}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
