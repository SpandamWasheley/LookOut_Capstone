import { useState, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { createPortal } from "react-dom";
import {
  Search, User, ChevronLeft, Loader2, AlertTriangle, GitMerge, Calendar, FileText,
  X, Filter, ChevronDown, Users, Repeat, Award, MapPin, Trash2, RotateCcw, CheckCircle, Phone, History, Paperclip, Eye, Wallet, Leaf, ClipboardList,
} from "lucide-react";
import { getViolators, getCitations, searchViolators, mergeViolators, deleteCitation, attachReport, removeReport } from "./api";
import { ConfirmDialog, NoticeDialog } from "./ConfirmDialog";
import { SettleDialog, ReopenDialog, ProofThumb } from "./SettlementDialogs";
import { fileSize, peso } from "./settlementFormat";
import { ReportPreview } from "./ReportPreview";
import {
  VIOLATION_TYPES, UNKNOWN_VIOLATION_TYPE, resolveViolationType, loadViolationTypeIndex, violationChipStyle,
} from "./constants/violationTypes.js";
import { TypeFilterDropdown } from "./TypeFilterDropdown";
import { DateFilterDropdown } from "./DateFilterDropdown";
import { DispatcherFilterDropdown } from "./DispatcherFilterDropdown";
import { NotificationBell } from "./NotificationBell";

function fmtDate(ts) {
  return new Date(ts).toLocaleDateString("en-PH", { month: "short", day: "numeric", year: "numeric" });
}

function fmtDateTime(ts) {
  return new Date(ts).toLocaleString("en-PH", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
}

// ── Merge picker ──────────────────────────────────────────────────────────────
function MergeModal({ violator, suggestions, onMerge, onClose }) {
  const [search, setSearch] = useState("");
  const [fuzzyResults, setFuzzyResults] = useState(null);
  const [searching, setSearching] = useState(false);
  const [merging, setMerging] = useState(false);

  useEffect(() => {
    if (!search.trim()) return;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const found = await searchViolators(search.trim());
        setFuzzyResults((found ?? []).filter((v) => v.id !== violator.id));
      } catch {
        setFuzzyResults([]);
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [search, violator.id]);

  const results = search.trim() ? (fuzzyResults ?? []) : suggestions;

  const confirmMerge = async (loser) => {
    setMerging(true);
    try {
      await onMerge(loser);
    } finally {
      setMerging(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.72)", backdropFilter: "blur(6px)" }}
      onClick={(e) => { if (e.target === e.currentTarget && !merging) onClose(); }}>
      <div className="w-full max-w-md rounded-2xl overflow-hidden shadow-2xl flex flex-col"
        style={{ background: "var(--card)", border: "1px solid var(--border)", maxHeight: "85vh" }}>
        <div className="px-5 py-4 flex-shrink-0" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>Merge into {violator.full_name}</div>
          <div className="text-[13px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>
            Pick the duplicate record — its records move here, and it's deleted.
          </div>
        </div>
        <div className="px-5 py-3 flex-shrink-0">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2" style={{ color: "var(--muted-foreground)" }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search other violators…"
              className="w-full pl-9 pr-3 py-2.5 rounded-xl text-sm outline-none"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 pb-4 space-y-1.5" style={{ minHeight: 0 }}>
          {searching ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm" style={{ color: "var(--muted-foreground)" }}>
              <Loader2 size={16} className="animate-spin" /> Searching…
            </div>
          ) : results.length === 0 ? (
            <div className="py-8 text-center text-sm" style={{ color: "var(--muted-foreground)" }}>
              {search.trim() ? "No matches found" : "No likely duplicates found automatically — search by name above."}
            </div>
          ) : results.map((r) => (
            <div key={r.id} className="flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)" }}>
              <div className="min-w-0">
                <div className="text-[15px] font-medium truncate" style={{ color: "var(--foreground)" }}>{r.full_name}</div>
                <div className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>
                  {r.citation_count} record{r.citation_count !== 1 ? "s" : ""}
                </div>
              </div>
              <button
                disabled={merging}
                onClick={() => confirmMerge(r)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] font-medium flex-shrink-0"
                style={{ background: "#f59e0b", color: "#0c0f16", cursor: merging ? "not-allowed" : "pointer", opacity: merging ? 0.6 : 1 }}>
                <GitMerge size={11} /> Merge
              </button>
            </div>
          ))}
        </div>
        <div className="px-5 py-4 flex-shrink-0" style={{ borderTop: "1px solid var(--border)" }}>
          <button onClick={onClose} disabled={merging} className="w-full px-4 py-2 rounded-xl text-sm font-medium"
            style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Detail view helpers ──────────────────────────────────────────────────────
const DETAIL_SORT_OPTIONS = [
  { key: "latest", label: "Latest first" },
  { key: "oldest", label: "Oldest first" },
];

// A citation's resolved, deduped violation types — unknown/unmapped
// violations (e.g. a stray curfew row) are dropped from display here, same
// as the list page's icon cluster: safe fallback means "don't crash or
// mislabel," not "show a mystery chip."
// 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st.
function ordinal(n) {
  const r = n % 100;
  if (r >= 11 && r <= 13) return `${n}th`;
  return `${n}${{ 1: "st", 2: "nd", 3: "rd" }[n % 10] ?? "th"}`;
}

// How many times THIS person has been cited for each violation type, counted
// oldest first across ALL their records (settled ones too: settling a record
// does not make the offense un-happen). Map(citation id -> Map(type code -> n)).
function offenseNumbers(citations) {
  const seen = new Map();
  const out = new Map();
  [...citations]
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at) || a.id - b.id)
    .forEach((c) => {
      const mine = new Map();
      resolveCitationTypes(c).forEach((t) => {
        const n = (seen.get(t.code) ?? 0) + 1;
        seen.set(t.code, n);
        mine.set(t.code, n);
      });
      out.set(c.id, mine);
    });
  return out;
}

function resolveCitationTypes(c) {
  const labels = c.violation_labels ?? [];
  const seen = new Map();
  (c.violations ?? []).forEach((typeId, i) => {
    const resolved = resolveViolationType({ id: typeId, label: labels[i] });
    if (resolved !== UNKNOWN_VIOLATION_TYPE && !seen.has(resolved.code)) seen.set(resolved.code, resolved);
  });
  return [...seen.values()];
}

function primaryType(c) {
  return resolveCitationTypes(c)[0] ?? UNKNOWN_VIOLATION_TYPE;
}

function aliasDiffers(citation, violator) {
  const entered = (citation.violator_name || "").trim().toLowerCase();
  const canonical = (violator.full_name || "").trim().toLowerCase();
  return Boolean(entered) && entered !== canonical;
}

function monthLabel(ts) {
  return new Date(ts).toLocaleDateString("en-PH", { month: "long", year: "numeric" });
}

function groupByMonth(list) {
  const groups = new Map();
  for (const c of list) {
    const label = monthLabel(c.created_at);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(c);
  }
  return [...groups.entries()];
}

function DetailSkeletonEntry() {
  return (
    <div className="relative pl-6 pb-4" aria-hidden="true">
      <div className="absolute left-[3px] top-1.5 w-2.5 h-2.5 rounded-full" style={{ background: "var(--secondary)" }} />
      <div className="rounded-xl px-4 py-3 animate-pulse space-y-2.5" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
        <div className="h-3 w-1/3 rounded" style={{ background: "var(--secondary)" }} />
        <div className="h-5 w-2/3 rounded-full" style={{ background: "var(--secondary)" }} />
      </div>
    </div>
  );
}

// ── Detail view ───────────────────────────────────────────────────────────────
// "+639788563636" -> "0978 856 3636", the way it is written and dialled locally.
function formatPhone(p) {
  const m = /^\+63(\d{3})(\d{3})(\d{4})$/.exec(p || "");
  return m ? `0${m[1]} ${m[2]} ${m[3]}` : p || "";
}

// Every distinct number given across a violator's citations, newest first. The
// current number is the one on their latest citation that has one; a citation
// with no number does not erase it. Only administrators receive the field at
// all, so for anyone else this is simply empty.
function phoneHistory(citations) {
  const byNumber = new Map();
  [...citations]
    .filter((c) => c.violator_phone)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .forEach((c) => {
      const seen = byNumber.get(c.violator_phone);
      if (!seen) byNumber.set(c.violator_phone, { number: c.violator_phone, lastUsed: c.created_at, firstUsed: c.created_at });
      else seen.firstUsed = c.created_at;
    });
  return [...byNumber.values()];
}

function PhoneTile({ numbers }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  const [current, ...previous] = numbers;
  return (
    <div className="flex-1 min-w-[170px] px-4 py-3 relative" style={{ borderLeft: "1px solid var(--border)" }} ref={ref}>
      <div className="text-[12px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted-foreground)" }}>Phone number</div>
      <div className="flex items-center gap-1.5 mt-1">
        {current ? (
          <>
            <Phone size={13} style={{ color: "var(--muted-foreground)" }} />
            <div className="text-[15px] font-semibold tabular-nums" style={{ color: "var(--foreground)" }}>{formatPhone(current.number)}</div>
          </>
        ) : (
          <div className="text-lg font-bold" style={{ color: "var(--muted-foreground)" }}>—</div>
        )}
        {current && previous.length > 0 && (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-label="Phone number history" aria-expanded={open}
            title="Previous numbers" className="ml-auto p-1 rounded-md"
            style={{ color: "var(--muted-foreground)", background: open ? "var(--secondary)" : "transparent" }}>
            <History size={15} />
          </button>
        )}
      </div>
      {open && (
        <div role="dialog" aria-label="Phone number history"
          className="absolute right-2 top-full mt-1 z-20 w-[260px] rounded-xl p-3 shadow-lg"
          style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
          <div className="text-[12px] uppercase tracking-wide font-semibold mb-2" style={{ color: "var(--muted-foreground)" }}>Number history</div>
          <ul className="space-y-2">
            <li className="text-[14px]" style={{ color: "var(--foreground)" }}>
              <span className="font-semibold tabular-nums">{formatPhone(current.number)}</span>
              <span className="ml-1.5 text-[12px]" style={{ color: "var(--muted-foreground)" }}>current · since {fmtDate(current.firstUsed)}</span>
            </li>
            {previous.map((p) => (
              <li key={p.number} className="text-[14px]" style={{ color: "var(--foreground)" }}>
                <span className="font-semibold tabular-nums">{formatPhone(p.number)}</span>
                <span className="block text-[12px]" style={{ color: "var(--muted-foreground)" }}>
                  {fmtDate(p.firstUsed)}{p.firstUsed === p.lastUsed ? "" : ` – ${fmtDate(p.lastUsed)}`}
                </span>
              </li>
            ))}
          </ul>
          {previous.length === 0 && (
            <div className="text-[13px] mt-2" style={{ color: "var(--muted-foreground)" }}>No previous numbers on file.</div>
          )}
        </div>
      )}
    </div>
  );
}

// ---- One chip that opens a small popover under itself ---------------------------
// Used for "Reopened" (amber) on a record and "Also Known" (accent) on a profile,
// so the two look and behave the same. The popover is drawn in a portal at the
// chip's screen position: a record card clips its contents (overflow-hidden), and
// a popover inside it would be cut off at the card's edge. `children` may be a
// function that receives { close }.
const TONES = {
  warning: { color: "#b45309", base: "#f59e0b" },
  accent: { color: "var(--primary)", base: "var(--primary)" },
};

function ChipPopover({ label, count, tone = "accent", ariaLabel, width = 260, children }) {
  const t = TONES[tone] || TONES.accent;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const [hover, setHover] = useState(false);
  const btnRef = useRef(null);
  const popRef = useRef(null);

  // Place it once it exists and has a height: under the chip, flush left; flush
  // right if that would pass the window's edge; above if there is no room below.
  useLayoutEffect(() => {
    if (!open) return;
    const r = btnRef.current?.getBoundingClientRect();
    const ph = popRef.current?.offsetHeight ?? 0;
    if (!r) return;
    let left = r.left;
    if (left + width > window.innerWidth - 8) left = r.right - width;
    left = Math.max(8, left);
    let top = r.bottom + 6;
    if (top + ph > window.innerHeight - 8 && r.top - 6 - ph > 8) top = r.top - 6 - ph;
    setPos({ left, top });
  }, [open, width]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (btnRef.current?.contains(e.target) || popRef.current?.contains(e.target) || e.target.closest?.("[data-keep-popover]")) return;
      setOpen(false);
    };
    const onKey = (e) => { if (e.key === "Escape") setOpen(false); };
    const close = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  const strong = open || hover;
  return (
    <>
      <button ref={btnRef} type="button" onClick={() => { setPos(null); setOpen((v) => !v); }} aria-expanded={open} aria-haspopup="dialog"
        onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
        className="inline-flex items-center gap-1 text-[12px] font-medium rounded-full leading-none cursor-pointer"
        style={{
          padding: "2px 10px",
          color: t.color,
          background: `color-mix(in srgb, ${t.base} 14%, transparent)`,
          border: `1px solid color-mix(in srgb, ${t.base} ${strong ? 75 : 38}%, transparent)`,
        }}>
        {label}{count > 1 ? ` ${count}` : ""}
        <ChevronDown size={12} style={{ transition: "transform 150ms", transform: open ? "rotate(180deg)" : "none" }} />
      </button>
      {open && createPortal(
        <div ref={popRef} role="dialog" aria-label={ariaLabel || label} className="shadow-xl"
          style={{
            position: "fixed", left: pos?.left ?? 0, top: pos?.top ?? 0, width, zIndex: 90, borderRadius: 12,
            background: "var(--card)", border: "1px solid var(--border)", visibility: pos ? "visible" : "hidden",
          }}>
          {typeof children === "function" ? children({ close: () => setOpen(false) }) : children}
        </div>,
        document.body,
      )}
    </>
  );
}

function PopHeading({ children }) {
  return (
    <div className="px-3 pt-2.5 pb-1 text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--muted-foreground)" }}>
      {children}
    </div>
  );
}

// A reason, always cut to 2 lines. Where it is cut, "...more" (blue) takes the
// place of the rest, inline, and opens the whole text in its own modal; the text
// itself never grows, so a popover or list around it never changes height. The
// cut is found by measuring a hidden copy: the longest start of the text that
// still fits in two lines together with "...more".
const REASON_LINES = 2;

function ClampedText({ text, fullText, title, meta }) {
  const ref = useRef(null);
  const meas = useRef(null);
  const [shown, setShown] = useState(null); // null: it all fits
  const [fullOpen, setFullOpen] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    const m = meas.current;
    if (!el || !m) return;
    m.style.width = `${el.clientWidth}px`;
    m.textContent = "x";
    const limit = m.scrollHeight * REASON_LINES + 1;
    m.textContent = text;
    if (m.scrollHeight <= limit) { setShown(null); return; }
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      m.textContent = `${text.slice(0, mid).trimEnd()}...more`;
      if (m.scrollHeight <= limit) lo = mid; else hi = mid - 1;
    }
    setShown(text.slice(0, lo).trimEnd());
  }, [text]);

  const box = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };
  return (
    <div style={{ position: "relative" }}>
      <div ref={ref} style={box}>
        {shown === null ? text : shown}
        {shown !== null && (
          <button type="button" onClick={() => setFullOpen(true)} className="font-medium"
            style={{ color: "#2563eb" }}>...more</button>
        )}
      </div>
      <div ref={meas} aria-hidden="true" style={{ ...box, position: "absolute", left: 0, top: 0, visibility: "hidden", pointerEvents: "none" }} />
      {fullOpen && <FullReasonModal title={title} meta={meta} text={fullText ?? text} onClose={() => setFullOpen(false)} />}
    </div>
  );
}

// The whole reason, on top of whatever opened it. Escape closes THIS first: the
// listener is on the window's capture phase and stops the key reaching the
// popover or history modal underneath. data-keep-popover stops a click in here
// from counting as a click outside the chip popover that is still open below.
function FullReasonModal({ title, meta, text, onClose }) {
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal(
    <div data-keep-popover className="fixed inset-0 z-[100] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.6)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label={title || "Reason"} className="w-full flex flex-col shadow-2xl"
        style={{ maxWidth: 420, borderRadius: 16, background: "var(--card)", border: "1px solid var(--border)", maxHeight: "90vh" }}>
        <div className="flex items-start justify-between gap-3 px-5 py-4" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="min-w-0">
            <h2 className="text-base font-bold" style={{ color: "var(--foreground)" }}>{title || "Reason"}</h2>
            {meta && <p className="text-[12px] mt-0.5" style={{ color: "var(--muted-foreground)" }}>{meta}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg flex-shrink-0"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}><X size={14} /></button>
        </div>
        <div className="px-5 py-4 overflow-y-auto text-[14px]"
          style={{ maxHeight: 300, lineHeight: 1.6, whiteSpace: "pre-wrap", overflowWrap: "anywhere", color: "var(--foreground)" }}>{text}</div>
        <div className="px-5 py-3 flex justify-end" style={{ borderTop: "1px solid var(--border)" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-[14px] font-medium"
            style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>Close</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// A record's reopenings: { last, count, events }, or null when it never was. Only
// an admin is sent the event log; a record the alert says was reopened still
// gets its chip without it.
function reopenInfo(c) {
  const events = (c.settlement?.events || []).filter((e) => e.action === "reopened");
  if (events.length) return { last: events[events.length - 1], count: events.length };
  return c.alert_reopened ? { last: { at: null, by_name: "", reason: "" }, count: 1 } : null;
}

function ReopenedInfo({ info, onViewAll, close }) {
  const e = info.last;
  return (
    <>
      <PopHeading>Latest reopen</PopHeading>
      <div className="px-3 pb-3 text-[13px]" style={{ color: "var(--foreground)" }}>
        {e.at && <div className="font-medium">{fmtDateTime(e.at)}</div>}
        {e.by_name && <div style={{ color: "var(--muted-foreground)" }}>by {e.by_name}</div>}
        <div className="mt-2 pt-2" style={{ borderTop: "1px solid var(--border)", ...(e.reason ? {} : { color: "var(--muted-foreground)" }) }}>
          {e.reason
            ? <ClampedText text={`“${e.reason}”`} fullText={e.reason} title="Reopened"
                meta={[e.at ? fmtDateTime(e.at) : "", e.by_name ? `by ${e.by_name}` : ""].filter(Boolean).join(" \u00b7 ")} />
            : "No reason given"}
        </div>
      </div>
      {info.count > 1 && onViewAll && (
        <div className="px-3 pb-3 pt-3" style={{ borderTop: "1px solid var(--border)" }}>
          <button type="button" onClick={() => { close(); onViewAll(); }}
            className="w-full flex items-center justify-center text-[13px] font-medium cursor-pointer outline-none hover:bg-[color-mix(in_srgb,var(--primary)_10%,transparent)] focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
            style={{ height: 36, borderRadius: 8, border: "0.5px solid var(--primary)", color: "var(--primary)", background: "transparent" }}>
            View All
          </button>
        </div>
      )}
    </>
  );
}

// The whole story of a record, newest first: each reopening with its reason, each
// settlement, and who filed it.
function ReopenHistoryModal({ c, types, offenses, onClose }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const t = types[0] ?? UNKNOWN_VIOLATION_TYPE;
  const off = offenses?.get(t.code);
  const sub = [c.ticket_id ? `Ticket No. ${c.ticket_id}` : "No ticket yet", t.label, off ? `${ordinal(off)} offense` : ""].filter(Boolean).join(" · ");

  const ordered = (c.settlement?.events || []).slice().sort((a, b) => new Date(a.at) - new Date(b.at));
  const rows = ordered.map((e, idx) => {
    if (e.action === "reopened") { const n = ordered.slice(0, idx + 1).filter((x) => x.action === "reopened").length; return { key: e.id, kind: "reopened", title: `Reopened (${ordinal(n)})`, at: e.at, by: e.by_name, reason: e.reason }; }
    return { key: e.id, kind: "settled", title: "Settled", at: e.at, by: e.by_name };
  }).reverse();
  rows.push({ key: "filed", kind: "filed", title: "Record filed", at: c.created_at, by: c.officer_name || `Officer #${c.officer}` });
  const dot = { reopened: "#f59e0b", settled: "#10b981", filed: "#9ca3af" };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.55)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Reopen history" className="w-full flex flex-col shadow-2xl"
        style={{ maxWidth: 480, borderRadius: 16, background: "var(--card)", border: "1px solid var(--border)", maxHeight: "90vh" }}>
        <div className="flex items-start justify-between gap-3 px-5 py-4" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="min-w-0">
            <h2 className="text-base font-bold" style={{ color: "var(--foreground)" }}>Reopen history</h2>
            <p className="text-[12px] mt-0.5 truncate" style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace" }}>{sub}</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg flex-shrink-0"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}><X size={14} /></button>
        </div>
        <div className="px-5 py-4 overflow-y-auto" style={{ maxHeight: 400 }}>
          <ol>
            {rows.map((r, i) => (
              <li key={r.key} className="relative pl-6 pb-4 last:pb-0">
                {i < rows.length - 1 && <span className="absolute left-[4px] top-3 bottom-0 w-px" style={{ background: "var(--border)" }} />}
                <span className="absolute left-0 top-1.5 w-[9px] h-[9px] rounded-full" style={{ background: dot[r.kind] }} />
                <div className="text-[14px] font-semibold" style={{ color: "var(--foreground)" }}>{r.title}</div>
                <div className="text-[12px]" style={{ color: "var(--muted-foreground)" }}>
                  {[r.at ? fmtDateTime(r.at) : "", r.by ? `by ${r.by}` : ""].filter(Boolean).join(" · ")}
                </div>
                {r.kind === "reopened" && (
                  <div className="mt-1.5 px-3 py-2 rounded-lg text-[13px]"
                    style={{ background: "var(--secondary)", color: r.reason ? "var(--foreground)" : "var(--muted-foreground)" }}>
                    {r.reason
                      ? <ClampedText text={r.reason} title={r.title}
                          meta={[r.at ? fmtDateTime(r.at) : "", r.by ? `by ${r.by}` : ""].filter(Boolean).join(" \u00b7 ")} />
                      : "No reason given"}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </div>
        <div className="px-5 py-3 flex justify-end" style={{ borderTop: "1px solid var(--border)" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-[14px] font-medium"
            style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>Close</button>
        </div>
      </div>
    </div>
  );
}

// A settled record's full details, opened from History's [View details]. The
// record, the payment, the community service and the closing remarks each get
// a card; an image sits to the right of its list (under it on a narrow screen).
function DetailRow({ label, children, mono }) {
  const empty = children == null || children === "";
  return (
    <div className="grid gap-3 py-1" style={{ gridTemplateColumns: "130px 1fr" }}>
      <dt className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>{label}</dt>
      <dd className="text-[13px] min-w-0 break-words"
        style={{ color: empty ? "var(--muted-foreground)" : "var(--foreground)", fontFamily: mono && !empty ? "'DM Mono', monospace" : undefined }}>
        {empty ? "Not provided" : children}
      </dd>
    </div>
  );
}

function DetailSection({ icon: Icon, title, image, children }) {
  return (
    <section className="rounded-xl p-3" style={{ border: "1px solid var(--border)" }}>
      <h3 className="flex items-center gap-1.5 text-[13px] font-bold uppercase tracking-wide mb-1.5" style={{ color: "var(--foreground)" }}>
        <Icon size={13} style={{ color: "var(--muted-foreground)" }} /> {title}
      </h3>
      {image ? (
        <div className="detail-split">
          <dl className="min-w-0">{children}</dl>
          <div style={{ width: 92 }}>{image}</div>
        </div>
      ) : (
        <dl>{children}</dl>
      )}
    </section>
  );
}

function SettledDetailsModal({ c, types, offenses, isAdmin, onClose, onReopen, onPreviewReport }) {
  const t = types[0] ?? UNKNOWN_VIOLATION_TYPE;
  const TypeIcon = t.icon;
  const s = c.settlement ?? {};
  const reopened = reopenInfo(c)?.last;
  const filedBy = c.officer_name || `Officer #${c.officer}`;
  const location = c.barangay_of_violation ? c.barangay_of_violation.charAt(0) + c.barangay_of_violation.slice(1).toLowerCase() : "";
  const title = types.map((x) => `${x.label}${offenses?.get(x.code) ? ` · ${ordinal(offenses.get(x.code))} offense` : ""}`).join(", ");
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  const thumb = (kind, caption, on) => (on ? <ProofThumb citationId={c.id} kind={kind} size={92} caption={caption} label={caption} /> : null);
  const green = "#10b981";
  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.55)" }}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Record details" className="w-full rounded-2xl shadow-2xl flex flex-col"
        style={{ maxWidth: 540, maxHeight: "92vh", background: "var(--card)", border: "1px solid var(--border)" }}>
        <div className="flex items-start gap-3 px-5 py-4" style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0" style={violationChipStyle(t)}><TypeIcon size={18} /></div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold" style={{ color: "var(--foreground)" }}>{title}</h2>
            <div className="text-[13px] mt-0.5" style={{ fontFamily: "'DM Mono', monospace", color: c.ticket_id ? "var(--foreground)" : "var(--muted-foreground)" }}>
              {c.ticket_id ? `Ticket No. ${c.ticket_id}` : "No ticket yet"}
            </div>
          </div>
          <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[13px] font-semibold flex-shrink-0"
            style={{ color: green, background: "rgba(16,185,129,0.14)", border: "1px solid rgba(16,185,129,0.4)" }}>
            <CheckCircle size={10} /> Settled
          </span>
          <button onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg flex-shrink-0"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}><X size={14} /></button>
        </div>

        <div className="px-5 py-4 overflow-y-auto space-y-3">
          <DetailSection icon={FileText} title="Record" image={isAdmin ? thumb("ticket", "Ticket photo", c.attachments?.ticket_photo) : null}>
            <DetailRow label="Date">{fmtDateTime(c.created_at)}</DetailRow>
            <DetailRow label="Location">{location}</DetailRow>
            <DetailRow label="Filed by">{filedBy}</DetailRow>
            <DetailRow label="Violator's barangay">{c.violator_barangay}</DetailRow>
            <DetailRow label="Ticket no." mono>{c.ticket_id}</DetailRow>
            {isAdmin && (
              <DetailRow label="Report">
                {c.attachments?.report && (
                  <button type="button" onClick={onPreviewReport} className="underline" style={{ color: "var(--foreground)" }}>
                    {c.attachments.report.name}
                  </button>
                )}
              </DetailRow>
            )}
          </DetailSection>

          {isAdmin && (
            <>
              <DetailSection icon={Wallet} title="Payment" image={thumb("proof", "Proof of payment", s.has_proof)}>
                <DetailRow label="Amount paid">{s.amount != null ? peso(s.amount) : ""}</DetailRow>
                <DetailRow label="Receipt no." mono>{s.or_number}</DetailRow>
              </DetailSection>

              <DetailSection icon={Leaf} title="Community service" image={thumb("evidence", "Evidence", s.has_evidence)}>
                <DetailRow label="Area cleaned">{s.area_cleaned}</DetailRow>
                <DetailRow label="Hours">{s.hours != null ? String(s.hours) : ""}</DetailRow>
              </DetailSection>

              <DetailSection icon={ClipboardList} title="Remarks and settlement">
                <DetailRow label="Remarks">{s.remarks}</DetailRow>
                <DetailRow label="Settled">{s.settled_at ? fmtDateTime(s.settled_at) : ""}</DetailRow>
                <DetailRow label="Settled by">{s.settled_by_name}</DetailRow>
                {reopened && (
                  <DetailRow label="Reopened">
                    {[reopened.at ? fmtDateTime(reopened.at) : "", reopened.by_name ? `by ${reopened.by_name}` : "",
                      reopened.reason ? `\u201c${reopened.reason}\u201d` : "No reason given"].filter(Boolean).join(" \u00b7 ")}
                  </DetailRow>
                )}
              </DetailSection>
            </>
          )}
        </div>

        <div className="px-5 py-3 flex items-center justify-end gap-2" style={{ borderTop: "1px solid var(--border)" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-lg text-[14px] font-medium"
            style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>Close</button>
          {isAdmin && (
            <button onClick={() => { onClose(); onReopen(); }} className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-[14px] font-semibold"
              style={{ background: "#f59e0b", color: "#0c0f16" }}>
              <RotateCcw size={13} /> Reopen
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// One violation record on a person's page: header (date, ticket, chips, who), an
// attachment row while open, details on demand, and a footer carrying the
// actions. Closing a record dims the card and turns its footer green.
function RecordCard({ c, violator, offenses, isLast, isAdmin, canDelete, onSettle, onReopen, onDelete, onUpdate }) {
  const dot = primaryType(c);
  const types = resolveCitationTypes(c);
  const settled = c.settlement_status === "settled";
  const report = c.attachments?.report ?? null;
  const reopenSummary = reopenInfo(c);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fileError, setFileError] = useState("");
  const fileRef = useRef(null);
  // Who FILED the record (the officer), not who it is about: the person it
  // concerns is already the page's heading.
  const filedBy = c.officer_name || `Officer #${c.officer}`;
  const filedInitials = filedBy.split(/[\s,]+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  const TypeIcon = (types[0] ?? UNKNOWN_VIOLATION_TYPE).icon;
  const location = c.barangay_of_violation ? c.barangay_of_violation.charAt(0) + c.barangay_of_violation.slice(1).toLowerCase() : "";

  const pickReport = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setFileError("");
    try {
      onUpdate(await attachReport(c.id, file));
    } catch (err) {
      setFileError(err.message || "Could not attach that file.");
    } finally {
      setBusy(false);
    }
  };
  const dropReport = async () => {
    setBusy(true);
    setFileError("");
    try {
      onUpdate(await removeReport(c.id));
    } catch (err) {
      setFileError(err.message || "Could not remove the report.");
    } finally {
      setBusy(false);
    }
  };

  // On a settled card the footer is green-tinted, so the usual faint outline
  // button disappears into it: give those a solid fill and a firmer edge.
  const ghostBtn = settled
    ? { color: "var(--foreground)", border: "1px solid rgba(16,185,129,0.55)", background: "var(--card)", fontWeight: 600 }
    : { color: "var(--muted-foreground)", border: "1px solid var(--border)", background: "transparent" };
  const green = "#10b981";

  return (
    <div className="relative pl-6 pb-4">
      {!isLast && <div className="absolute left-[3px] top-3 bottom-0 w-px" style={{ background: "var(--border)" }} />}
      <div className="absolute left-0 top-1.5 w-2.5 h-2.5 rounded-full" style={{ background: `var(--violation-${dot.code}-dot)` }} />

      <div className="rounded-xl overflow-hidden"
        style={{ background: "var(--card)", border: `1px solid ${settled ? "rgba(16,185,129,0.35)" : "var(--border)"}` }}>
        <div className="px-4 py-3 flex items-start gap-3" style={{ opacity: settled ? 0.82 : 1 }}>
          <div className="w-9 h-9 rounded-lg flex items-center justify-center flex-shrink-0" style={violationChipStyle(types[0] ?? UNKNOWN_VIOLATION_TYPE)}>
            <TypeIcon size={16} />
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center flex-wrap gap-1.5 text-[14px] font-medium" style={{ color: "var(--foreground)" }}>
              <Calendar size={11} style={{ color: "var(--muted-foreground)" }} />
              {fmtDateTime(c.created_at)}
              <span className="text-[13px] font-normal" style={{ color: "var(--muted-foreground)" }}>· {relativeTime(c.created_at)}</span>
            </div>
            <div className="text-[13px] mt-0.5" style={{ fontFamily: "'DM Mono', monospace", color: c.ticket_id ? "var(--foreground)" : "var(--muted-foreground)" }}>
              {c.ticket_id ? `Ticket No. ${c.ticket_id}` : "No ticket yet"}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 mt-2">
              {types.map((t) => {
                const Icon = t.icon;
                return (
                  <span key={t.code} className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[13px] font-medium border" style={violationChipStyle(t)}>
                    <Icon size={10} /> {t.short}{offenses?.get(t.code) ? ` · ${ordinal(offenses.get(t.code))} offense` : ""}
                  </span>
                );
              })}
              {location && (
                <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[13px]"
                  style={{ color: "var(--muted-foreground)", border: "1px dashed var(--border)" }}>
                  <MapPin size={10} /> {location}
                </span>
              )}
              {settled && (
                <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-[13px] font-semibold"
                  style={{ color: green, background: "rgba(16,185,129,0.14)", border: "1px solid rgba(16,185,129,0.4)" }}>
                  <CheckCircle size={10} /> Settled
                </span>
              )}
              {reopenSummary && (
                <ChipPopover label="Reopened" count={reopenSummary.count} tone="warning" ariaLabel="Latest reopen" width={270}>
                  {({ close }) => <ReopenedInfo info={reopenSummary} close={close} onViewAll={() => setHistoryOpen(true)} />}
                </ChipPopover>
              )}
            </div>

            {aliasDiffers(c, violator) && (
              <div className="flex items-center gap-1.5 mt-2 px-2.5 py-1.5 rounded-lg text-[13px]"
                style={{ background: "rgba(245,158,11,0.1)", color: "#f59e0b", border: "1px dashed rgba(245,158,11,0.3)" }}>
                <GitMerge size={11} /> Entered as: <span className="font-medium">{c.violator_name}</span>
              </div>
            )}
            {c.notes && <div className="text-[13px] mt-2 italic" style={{ color: "var(--muted-foreground)" }}>{c.notes}</div>}
          </div>

          <div className="flex items-center gap-2 flex-shrink-0 max-w-[40%]">
            <div className="min-w-0 text-right">
              <div className="text-[11px] uppercase tracking-wide" style={{ color: "var(--muted-foreground)" }}>Filed by</div>
              <div className="text-[14px] font-semibold truncate" style={{ color: "var(--foreground)" }} title={filedBy}>{filedBy}</div>
            </div>
            <div className="w-8 h-8 rounded-full flex items-center justify-center text-[12px] font-bold flex-shrink-0" style={avatarStyle(filedBy)}>{filedInitials}</div>
          </div>
        </div>

        {isAdmin && !settled && (
          <div className="mx-4 mb-3">
            {report ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg" style={{ background: "var(--secondary)", border: "1px solid var(--border)" }}>
                <Paperclip size={14} style={{ color: "var(--muted-foreground)" }} className="flex-shrink-0" />
                <button type="button" onClick={() => setPreviewOpen(true)} title="Preview report" className="min-w-0 flex-1 text-left truncate text-[13px] font-medium" style={{ color: "var(--foreground)" }}>
                  {report.name} <span className="font-normal" style={{ color: "var(--muted-foreground)" }}>· {fileSize(report.size)}</span>
                </button>
                <button type="button" onClick={dropReport} disabled={busy} className="text-[12px] font-semibold px-2 py-1 rounded-md" style={{ color: "#ef4444", border: "1px solid rgba(239,68,68,0.3)" }}>Remove</button>
              </div>
            ) : (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg" style={{ border: "1px dashed var(--border)" }}>
                <Paperclip size={14} style={{ color: "var(--muted-foreground)" }} className="flex-shrink-0" />
                <span className="flex-1 text-[13px]" style={{ color: "var(--muted-foreground)" }}>No report attached yet</span>
                <button type="button" onClick={() => fileRef.current?.click()} disabled={busy}
                  className="text-[12px] font-semibold px-2.5 py-1 rounded-md flex items-center gap-1" style={ghostBtn}>
                  {busy && <Loader2 size={11} className="animate-spin" />} Attach report
                </button>
              </div>
            )}
            <input ref={fileRef} type="file" accept=".pdf,.docx,.jpg,.jpeg,.png,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png" className="hidden" onChange={pickReport} />
            {fileError && <div className="text-[12px] mt-1" style={{ color: "#ef4444" }}>{fileError}</div>}
          </div>
        )}

        {expanded && !settled && (
          <div className="mx-4 mb-3 px-3 py-2 rounded-lg text-[13px] space-y-0.5" style={{ background: "var(--secondary)", color: "var(--foreground)" }}>
                        <div><span style={{ color: "var(--muted-foreground)" }}>Violator&apos;s barangay:</span> {c.violator_barangay || "—"}</div>
            {isAdmin && c.violator_phone && <div><span style={{ color: "var(--muted-foreground)" }}>Phone:</span> {formatPhone(c.violator_phone)}</div>}
            {isAdmin && c.attachments?.ticket_photo && (
              <div className="flex items-center gap-2 pt-1"><span style={{ color: "var(--muted-foreground)" }}>Ticket photo:</span><ProofThumb citationId={c.id} kind="ticket" label="Photo of ticket" /></div>
            )}
            {isAdmin && c.settlement?.events?.some((e) => e.action === "reopened") && (
              <ul className="pt-1 space-y-1 pl-4 list-disc" style={{ color: "var(--muted-foreground)" }}>
                {c.settlement.events.map((e) => (
                  <li key={e.id}>
                    {e.action === "settled" ? "Settled" : "Reopened"} {fmtDateTime(e.at)}{e.by_name ? ` by ${e.by_name}` : ""}
                    {e.reason ? ` — "${e.reason}"` : ""}
                    {e.has_evidence && <span className="inline-block align-middle ml-2"><ProofThumb citationId={c.id} kind="evidence" eventId={e.id} label="Community service evidence" /></span>}
                    {e.has_proof && <span className="inline-block align-middle ml-2"><ProofThumb citationId={c.id} kind="proof" eventId={e.id} label="Proof of payment" /></span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="flex items-center gap-2 px-4 py-2"
          style={settled
            ? { background: "rgba(16,185,129,0.1)", borderTop: "1px solid rgba(16,185,129,0.3)" }
            : { background: "var(--secondary)", borderTop: "1px solid var(--border)" }}>
          <div className="flex-1 min-w-0 text-[13px] truncate" style={{ color: settled ? green : "var(--muted-foreground)" }}>
            {settled
              ? `Settled${c.settlement?.settled_at ? ` ${fmtDateTime(c.settlement.settled_at)}` : ""}${c.settlement?.settled_by_name ? ` by ${c.settlement.settled_by_name}` : ""}`
              : isAdmin ? (report ? "Report attached" : "Attach a report before settling is recommended") : ""}
          </div>
          {canDelete && c.alert_reopened && (
            <button onClick={onDelete} title="Delete this record" aria-label="Delete this record" className="p-1.5 rounded-lg"
              style={{ color: "#ef4444", background: "rgba(239,68,68,0.1)", border: "1px solid rgba(239,68,68,0.3)" }}>
              <Trash2 size={13} />
            </button>
          )}
          {isAdmin && settled && !report && (
            <>
              <button onClick={() => fileRef.current?.click()} disabled={busy} title={fileError || "Attach the report"}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[13px] font-medium" style={fileError ? { ...ghostBtn, color: "#ef4444" } : ghostBtn}>
                {busy ? <Loader2 size={11} className="animate-spin" /> : <Paperclip size={11} />} {fileError ? "Retry attach" : "Attach report"}
              </button>
              <input ref={fileRef} type="file" accept=".pdf,.docx,.jpg,.jpeg,.png,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/jpeg,image/png" className="hidden" onChange={pickReport} />
            </>
          )}
          {isAdmin && settled && report && (
            <button onClick={() => setPreviewOpen(true)} title={report.name}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[13px] font-medium" style={ghostBtn}>
              <Eye size={12} /> View report
            </button>
          )}
          {settled ? (
            <button onClick={() => setDetailsOpen(true)} className="px-2.5 py-1 rounded-lg text-[13px] font-medium" style={ghostBtn}>
              View details
            </button>
          ) : (
            <button onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}
              className="px-2.5 py-1 rounded-lg text-[13px] font-medium" style={ghostBtn}>
              {expanded ? "Hide details" : "View details"}
            </button>
          )}
          {isAdmin && !settled && (
            <button onClick={onSettle} className="flex items-center gap-1 px-3 py-1 rounded-lg text-[13px] font-semibold"
              style={{ color: "#fff", background: green, border: `1.5px solid ${green}` }}>
              <CheckCircle size={12} /> Settle
            </button>
          )}
          {isAdmin && settled && (
            <button onClick={onReopen} className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[13px] font-medium" style={ghostBtn}>
              <RotateCcw size={11} /> Reopen
            </button>
          )}
        </div>
      </div>
      {historyOpen && <ReopenHistoryModal c={c} types={types} offenses={offenses} onClose={() => setHistoryOpen(false)} />}
      {previewOpen && c.attachments?.report && <ReportPreview citationId={c.id} name={c.attachments.report.name} onClose={() => setPreviewOpen(false)} />}
      {settled && detailsOpen && (
        <SettledDetailsModal c={c} types={types} offenses={offenses} isAdmin={isAdmin}
          onClose={() => setDetailsOpen(false)} onReopen={onReopen} onPreviewReport={() => setPreviewOpen(true)} />
      )}
    </div>
  );
}

function settleSummary(c, violator) {
  const t = primaryType(c);
  return {
    name: c.violator_name || violator.full_name,
    Icon: t.icon,
    color: `var(--violation-${t.code}-dot)`,
    typeLabel: t.label,
    location: c.barangay_of_violation ? c.barangay_of_violation.charAt(0) + c.barangay_of_violation.slice(1).toLowerCase() : "",
    date: fmtDate(c.created_at),
  };
}

// "Also Known": the names a person was entered under before their records were
// merged. Text only, in a small popover rather than a banner above the stats.
function AliasPopover({ aliases }) {
  return (
    <ChipPopover label="Also Known" tone="accent" ariaLabel="Also known as" width={240}>
      <PopHeading>Also known as</PopHeading>
      <ul>
        {aliases.map((a, i) => (
          <li key={i} className="px-3 py-2 text-[13px]"
            style={{ color: "var(--foreground)", borderTop: i === 0 ? "none" : "1px solid var(--border)" }}>{a}</li>
        ))}
      </ul>
    </ChipPopover>
  );
}

function ViolatorDetail({ violator, onBack, onMerged, canDelete = false, isAdmin = false }) {
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [toast, setToast] = useState(null);
  const [deleteError, setDeleteError] = useState("");
  const [citations, setCitations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [showMerge, setShowMerge] = useState(false);
  // Open records vs. settled ones (the person's History). Closing a record never deletes it.
  const [recordView, setRecordView] = useState("open");
  // This person's records can also be narrowed by date, by who filed them, and by a
  // ticket number or Alert ID typed in the search box.
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [filedBy, setFiledBy] = useState(null);
  const [recordSearch, setRecordSearch] = useState("");
  const [settleTarget, setSettleTarget] = useState(null);
  const [reopenTarget, setReopenTarget] = useState(null);
  const [dupeSuggestions, setDupeSuggestions] = useState([]);
  const [searchParams, setSearchParams] = useSearchParams();

  const sortParam = searchParams.get("csort") === "oldest" ? "oldest" : "latest";
  const typeFilter = useMemo(
    () => new Set((searchParams.get("ctype") || "").split(",").filter(Boolean)),
    [searchParams]
  );

  const refresh = async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [, citRes, dupeRes] = await Promise.all([
        loadViolationTypeIndex().catch(() => {}),
        getCitations({ violator: violator.id }),
        searchViolators(violator.full_name.replace(",", "")),
      ]);
      setCitations(citRes.results ?? citRes);
      setDupeSuggestions((dupeRes ?? []).filter((v) => v.id !== violator.id));
    } catch (err) {
      setLoadError(err.message || "Failed to load record history.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    (async () => { await refresh(); })();
  }, [violator.id]);

  const handleMerge = async (loser) => {
    await mergeViolators(violator.id, loser.id);
    setShowMerge(false);
    await refresh();
    onMerged?.();
  };

  const handleDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      const res = await deleteCitation(target.id);
      setToast("1 record deleted");
      setTimeout(() => setToast(null), 3000);
      if (res?.violator_deleted) { setTimeout(() => onBack(), 900); return; }
      await refresh();
      onMerged?.();
    } catch (err) {
      setDeleteError(err.message || "Could not delete the record.");
    }
  };

  const toggleTypeFilter = (code) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      const codes = new Set((next.get("ctype") || "").split(",").filter(Boolean));
      if (codes.has(code)) codes.delete(code); else codes.add(code);
      if (codes.size) next.set("ctype", [...codes].join(",")); else next.delete("ctype");
      return next;
    }, { replace: true });
  };

  const setSort = (key) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key === "latest") next.delete("csort"); else next.set("csort", key);
      return next;
    }, { replace: true });
  };

  const clearFilters = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("ctype");
      return next;
    }, { replace: true });
  };

  // Summary figures, derived from the citations already fetched above.
  const totalCitations = citations.length;
  const typeTallies = new Map();
  citations.forEach((c) => {
    resolveCitationTypes(c).forEach((t) => {
      const entry = typeTallies.get(t.code) ?? { type: t, count: 0 };
      entry.count += 1;
      typeTallies.set(t.code, entry);
    });
  });
  const mostCommon = [...typeTallies.values()].reduce((best, e) => (!best || e.count > best.count ? e : best), null);
  const now = new Date();
  const thisMonthCount = citations.filter((c) => {
    const d = new Date(c.created_at);
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  }).length;

  const offenseByCitation = useMemo(() => offenseNumbers(citations), [citations]);
  const isSettled = (c) => c.settlement_status === "settled";
  const openCount = citations.filter((c) => !isSettled(c)).length;
  const onSettlementChanged = (updated, message) => {
    setCitations((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
    setSettleTarget(null);
    setReopenTarget(null);
    setToast(message);
    setTimeout(() => setToast(null), 3000);
  };

  // "alt 0042", "alt-0042" and "ALT_0042" are the same ID; same for ticket numbers.
  const squash = (v) => String(v ?? "").toLowerCase().replace(/[-_\s]+/g, "");
  const needle = squash(recordSearch);
  const filers = [...new Map(citations.map((c) => [c.officer, { id: c.officer, display_name: c.officer_name || `Officer #${c.officer}` }])).values()];
  const filteredCitations = citations.filter((c) => {
    if (recordView === "open" ? isSettled(c) : !isSettled(c)) return false;
    if (filedBy != null && c.officer !== filedBy) return false;
    if (dateFrom || dateTo) {
      const t = new Date(c.created_at);
      if (dateFrom && t < new Date(`${dateFrom}T00:00:00`)) return false;
      if (dateTo && t > new Date(`${dateTo}T23:59:59.999`)) return false;
    }
    if (needle && !squash(c.ticket_id).includes(needle) && !squash(c.alert_code).includes(needle)) return false;
    if (typeFilter.size === 0) return true;
    const codes = resolveCitationTypes(c).map((t) => t.code);
    return codes.some((code) => typeFilter.has(code));
  });
  const sortedCitations = [...filteredCitations].sort((a, b) => {
    const diff = new Date(a.created_at) - new Date(b.created_at);
    return sortParam === "oldest" ? diff : -diff;
  });
  const groups = groupByMonth(sortedCitations);
  const hasActiveFilters = typeFilter.size > 0 || !!dateFrom || !!dateTo || filedBy != null || !!needle;
  const clearAllFilters = () => {
    clearFilters();
    setDateFrom("");
    setDateTo("");
    setFiledBy(null);
    setRecordSearch("");
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex items-center gap-3 px-6 py-4 flex-shrink-0 flex-wrap" style={{ borderBottom: "1px solid var(--border)" }}>
        <button onClick={onBack}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium flex-shrink-0"
          style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}>
          <ChevronLeft size={14} /> Back to log
        </button>
        <div className="w-11 h-11 rounded-xl flex items-center justify-center text-sm font-bold flex-shrink-0" style={avatarStyle(violator.full_name)}>
          {violator.first_name[0]}{violator.last_name[0]}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-base font-bold truncate" style={{ color: "var(--foreground)" }}>{violator.full_name}</div>
          {(violator.last_seen || violator.aliases?.length > 0) && (
            <div className="flex items-center flex-wrap gap-x-1.5 text-[13px]" style={{ color: "var(--muted-foreground)" }}>
              {violator.last_seen && (
                <span title={fmtDate(violator.last_seen)}>Last seen {relativeTime(violator.last_seen)}</span>
              )}
              {violator.last_seen && violator.aliases?.length > 0 && <span aria-hidden="true">·</span>}
              {violator.aliases?.length > 0 && <AliasPopover aliases={violator.aliases} />}
            </div>
          )}
        </div>
        <div className="text-right flex-shrink-0">
          <div className="text-lg font-bold tabular-nums leading-none" style={{ color: "var(--foreground)" }}>{violator.citation_count}</div>
          <div className="text-[12px] uppercase tracking-wide font-semibold mt-0.5" style={{ color: "var(--muted-foreground)" }}>
            Record{violator.citation_count !== 1 ? "s" : ""}
          </div>
        </div>
        {!loading && totalCitations > 0 && (
          <span className="text-[13px] font-semibold px-2.5 py-1 rounded-full flex-shrink-0 tabular-nums"
            style={openCount > 0
              ? { background: "rgba(239,68,68,0.12)", color: "#ef4444" }
              : { background: "rgba(16,185,129,0.12)", color: "#10b981" }}>
            {openCount > 0 ? `${openCount} open` : "All settled"}
          </span>
        )}
        <button onClick={() => setShowMerge(true)} aria-label="Merge duplicate record"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] font-medium flex-shrink-0"
          style={{ background: "transparent", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>
          <GitMerge size={11} /> Merge duplicate
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {!loading && !loadError && totalCitations > 0 && (
          <div className="flex flex-wrap rounded-xl overflow-hidden" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
            <div className="flex-1 min-w-[160px] px-4 py-3" style={{ borderRight: "1px solid var(--border)" }}>
              <div className="text-[12px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted-foreground)" }}>Most common violation</div>
              {mostCommon ? (
                <div className="flex items-center gap-1.5 mt-1">
                  <mostCommon.type.icon size={13} style={{ color: `var(--violation-${mostCommon.type.code}-dot)` }} />
                  <div className="text-[15px] font-semibold truncate" style={{ color: "var(--foreground)" }}>{mostCommon.type.label}</div>
                </div>
              ) : (
                <div className="text-lg font-bold mt-1" style={{ color: "var(--muted-foreground)" }}>—</div>
              )}
            </div>
            <div className="flex-1 min-w-[100px] px-4 py-3">
              <div className="text-[12px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted-foreground)" }}>This month</div>
              <div className="text-lg font-bold tabular-nums mt-1" style={{ color: "var(--foreground)" }}>{thisMonthCount}</div>
            </div>
            {isAdmin && <PhoneTile numbers={phoneHistory(citations)} />}
          </div>
        )}

        {!loading && !loadError && totalCitations > 0 && (
          <div className="flex items-center gap-2 flex-wrap">
            <div className="relative flex-shrink-0">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "var(--muted-foreground)" }} />
              <input value={recordSearch} onChange={(e) => setRecordSearch(e.target.value)}
                placeholder="Search" aria-label="Search this person's records by ticket number or Alert ID"
                className="pl-8 pr-3 py-1.5 rounded-lg text-[14px] outline-none"
                style={{ width: 250, background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }} />
            </div>
            <TypeFilterDropdown selected={typeFilter} onToggle={toggleTypeFilter} onClear={clearFilters} />
            <DateFilterDropdown from={dateFrom} to={dateTo}
              onChange={(f, t) => { setDateFrom(f); setDateTo(t); }}
              onClear={() => { setDateFrom(""); setDateTo(""); }} />
            <DispatcherFilterDropdown dispatchers={filers} selected={filedBy} onSelect={setFiledBy}
              placeholder="Filed By" allLabel="Everyone" />

            <div className="flex items-center rounded-lg overflow-hidden flex-shrink-0 ml-auto" style={{ border: "1px solid var(--border)" }}>
              {[{ key: "open", label: `Open (${openCount})` }, { key: "history", label: `History (${totalCitations - openCount})` }].map((opt) => (
                <button key={opt.key} onClick={() => setRecordView(opt.key)} aria-pressed={recordView === opt.key}
                  className="px-3 py-1.5 text-[14px] font-medium"
                  style={{
                    background: recordView === opt.key ? "var(--primary)" : "var(--secondary)",
                    color: recordView === opt.key ? "var(--primary-foreground)" : "var(--muted-foreground)",
                  }}>{opt.label}</button>
              ))}
            </div>
            <div className="flex items-center rounded-lg overflow-hidden flex-shrink-0" style={{ border: "1px solid var(--border)" }}>
              {DETAIL_SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  onClick={() => setSort(opt.key)}
                  aria-pressed={sortParam === opt.key}
                  className="px-3 py-1.5 text-[14px] font-medium"
                  style={{
                    background: sortParam === opt.key ? "var(--primary)" : "var(--secondary)",
                    color: sortParam === opt.key ? "var(--primary-foreground)" : "var(--muted-foreground)",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="text-[12px] font-semibold uppercase tracking-wide" style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace" }}>
          {recordView === "open" ? "Open records" : "History (settled)"} · {sortedCitations.length}
        </div>

        {loading ? (
          <div aria-busy="true" aria-label="Loading record history">
            {Array.from({ length: 4 }).map((_, i) => <DetailSkeletonEntry key={i} />)}
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16">
            <AlertTriangle size={22} style={{ color: "#ef4444" }} />
            <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>{loadError}</div>
          </div>
        ) : citations.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-16">
            <FileText size={22} style={{ color: "var(--muted-foreground)" }} />
            <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>No records yet.</div>
          </div>
        ) : sortedCitations.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-16">
            <Filter size={22} style={{ color: "var(--muted-foreground)" }} />
            <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>
              {hasActiveFilters ? "No records match the filters."
                : recordView === "open" ? "No open records — everything is settled." : "Nothing settled yet."}
            </div>
            {hasActiveFilters && (
              <button onClick={clearAllFilters} className="text-[14px] font-medium px-3 py-1.5 rounded-lg"
                style={{ background: "var(--secondary)", color: "var(--primary)", border: "1px solid var(--border)" }}>
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div>
            {groups.map(([label, group], groupIdx) => (
              <div key={label}>
                <div className="text-[12px] font-semibold uppercase tracking-wide mb-2" style={{ color: "var(--muted-foreground)" }}>
                  {label}
                </div>
                <div>
                  {group.map((c, idx) => {
                    const isLast = groupIdx === groups.length - 1 && idx === group.length - 1;
                    return (
                      <RecordCard key={c.id} c={c} violator={violator} offenses={offenseByCitation.get(c.id)} isLast={isLast}
                        isAdmin={isAdmin} canDelete={canDelete}
                        onSettle={() => setSettleTarget(c)} onReopen={() => setReopenTarget(c)}
                        onDelete={() => setDeleteTarget(c)}
                        onUpdate={(u) => setCitations((prev) => prev.map((x) => (x.id === u.id ? u : x)))} />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {toast && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl"
          style={{ background: "rgba(16,185,129,0.15)", border: "1px solid rgba(16,185,129,0.25)", color: "#10b981", backdropFilter: "blur(8px)" }}>
          <CheckCircle size={13} /> {toast}
        </div>
      )}
      <ConfirmDialog
        open={!!deleteTarget}
        title="Delete this record?"
        body={citations.length <= 1
          ? "This is the violator's only record, so they will be removed from the Logs too. This cannot be undone."
          : "The violator stays in the Logs with their other records. This cannot be undone."}
        confirmLabel="Yes, delete"
        tone="#ef4444"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
      <NoticeDialog open={!!deleteError} title="Could not delete" body={deleteError} onClose={() => setDeleteError("")} />

      {settleTarget && (
        <SettleDialog citation={settleTarget} summary={settleSummary(settleTarget, violator)} onClose={() => setSettleTarget(null)}
          onDone={(u) => onSettlementChanged(u, "Record settled — moved to History")} />
      )}
      {reopenTarget && (
        <ReopenDialog citation={reopenTarget} onClose={() => setReopenTarget(null)}
          onDone={(u) => onSettlementChanged(u, "Record reopened")} />
      )}

      {showMerge && (
        <MergeModal violator={violator} suggestions={dupeSuggestions} onMerge={handleMerge} onClose={() => setShowMerge(false)} />
      )}
    </div>
  );
}

// ── List page helpers ────────────────────────────────────────────────────────
function useDebouncedValue(value, delay) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function relativeTime(ts) {
  if (!ts) return "";
  const sec = Math.max(0, Math.floor((Date.now() - new Date(ts).getTime()) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} minute${min !== 1 ? "s" : ""} ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr !== 1 ? "s" : ""} ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day} day${day !== 1 ? "s" : ""} ago`;
  const week = Math.floor(day / 7);
  if (week < 5) return `${week} week${week !== 1 ? "s" : ""} ago`;
  const month = Math.floor(day / 30);
  if (month < 12) return `${month} month${month !== 1 ? "s" : ""} ago`;
  const year = Math.floor(day / 365);
  return `${year} year${year !== 1 ? "s" : ""} ago`;
}

// Deterministic avatar tint from the violator's name — same name always
// lands on the same slot, so near-identical names ("Angeles, Martin Tuble"
// vs "Angeles, Mathew Tuble") are still visually distinct at a glance.
function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash);
}
const AVATAR_SLOTS = 12;
function avatarStyle(name) {
  const slot = hashString(name || "") % AVATAR_SLOTS;
  return { background: `var(--avatar-${slot}-bg)`, color: `var(--avatar-${slot}-text)` };
}

function citationTier(count) {
  if (count >= 4) return "high";
  if (count >= 2) return "mid";
  return "low";
}
const TIER_STYLE = {
  low: { background: "var(--secondary)", color: "var(--muted-foreground)" },
  mid: { background: "rgba(245,158,11,0.12)", color: "#f59e0b" },
  high: { background: "rgba(239,68,68,0.1)", color: "#ef4444" },
};

const SORT_OPTIONS = [
  { key: "citations", label: "Most records" },
  { key: "recent", label: "Most recent" },
  { key: "name", label: "Name A–Z" },
  { key: "repeat", label: "Repeat offenders" },
  { key: "open", label: "With open records" },
];
const FILTERABLE_TYPES = Object.values(VIOLATION_TYPES);

// Pages through GET /citations/ once (it's paginated, 50/page) to build a
// violator id -> Set<violation type code> map. /violators/ has no per-row
// breakdown of violation types, so this is the only way to show "what has
// this person been cited for" without a backend change — fine at barangay
// scale, but the cost grows with total citation volume, not list size.
async function fetchAllCitations() {
  let page = 1;
  let all = [];
  while (true) {
    const res = await getCitations({ page: String(page) });
    const results = res?.results ?? res ?? [];
    all = all.concat(results);
    if (!res?.next || results.length === 0) break;
    page += 1;
  }
  return all;
}

// Every ticket number on file for each person, lower-cased with spaces collapsed,
// so the Individuals search finds a person from the number on their paper ticket.
function buildTicketsByViolator(citations) {
  const map = new Map();
  for (const c of citations) {
    if (c.violator == null || !c.ticket_id) continue;
    const list = map.get(c.violator) ?? [];
    list.push(c.ticket_id.toLowerCase().replace(/\s+/g, " "));
    map.set(c.violator, list);
  }
  return map;
}

function buildViolationsByViolator(citations) {
  const map = new Map();
  for (const c of citations) {
    if (c.violator == null) continue;
    const codes = map.get(c.violator) ?? new Set();
    const labels = c.violation_labels ?? [];
    (c.violations ?? []).forEach((typeId, i) => {
      const resolved = resolveViolationType({ id: typeId, label: labels[i] });
      if (resolved !== UNKNOWN_VIOLATION_TYPE) codes.add(resolved.code);
    });
    map.set(c.violator, codes);
  }
  return map;
}

function ViolationIconCluster({ codes }) {
  const types = FILTERABLE_TYPES.filter((t) => codes?.has(t.code));
  if (types.length === 0) return null;
  return (
    <div className="flex items-center gap-1 flex-shrink-0" aria-label={`Cited for: ${types.map((t) => t.label).join(", ")}`}>
      {types.map((t) => {
        const Icon = t.icon;
        return (
          <span key={t.code} title={t.label} className="w-5 h-5 rounded-md flex items-center justify-center" style={violationChipStyle(t)}>
            <Icon size={11} />
          </span>
        );
      })}
    </div>
  );
}

function SkeletonRow() {
  return (
    <div className="w-full flex items-center gap-3 px-4 py-3 rounded-xl animate-pulse" aria-hidden="true"
      style={{ background: "var(--card)", border: "1px solid var(--border)", borderLeft: "3px solid transparent" }}>
      <div className="w-9 h-9 rounded-lg flex-shrink-0" style={{ background: "var(--secondary)" }} />
      <div className="flex-1 min-w-0 space-y-2">
        <div className="h-3 w-2/5 rounded" style={{ background: "var(--secondary)" }} />
        <div className="h-2.5 w-1/4 rounded" style={{ background: "var(--secondary)" }} />
      </div>
      <div className="h-5 w-20 rounded-full flex-shrink-0" style={{ background: "var(--secondary)" }} />
    </div>
  );
}

// ── Main page ─────────────────────────────────────────────────────────────────
// `alerts` and `onOpenAlerts` feed the header's notification bell. They are
// passed in rather than fetched here: the dashboard already polls /alerts/ for
// every page, and a second poll on this one would only be a second answer.
export function ResidentLog({ alerts = [], onOpenAlerts = () => {}, role }) {
  const [violators, setViolators] = useState([]);
  const [violationsByViolator, setViolationsByViolator] = useState(new Map());
  const [ticketsByViolator, setTicketsByViolator] = useState(new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState(null);
  const [searchInput, setSearchInput] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const searchRef = useRef(null);

  const debouncedSearch = useDebouncedValue(searchInput, 250);
  // The list is a beat behind the box; dim it while it catches up.
  const searchPending = debouncedSearch !== searchInput;
  const sortKey = searchParams.get("sort") || "citations";
  const typeFilter = useMemo(
    () => new Set((searchParams.get("type") || "").split(",").filter(Boolean)),
    [searchParams]
  );

  const refresh = async () => {
    const violatorsPromise = getViolators();
    const citationsPromise = loadViolationTypeIndex().then(() => fetchAllCitations()).catch(() => []);
    const [violatorsData, citations] = await Promise.all([violatorsPromise, citationsPromise]);
    setViolators(violatorsData.results ?? violatorsData);
    setViolationsByViolator(buildViolationsByViolator(citations));
    setTicketsByViolator(buildTicketsByViolator(citations));
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError("");
      try {
        await refresh();
      } catch (err) {
        if (!cancelled) setLoadError(err.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // "/" focuses search, unless focus is already in a text field.
  useEffect(() => {
    function handleKeydown(e) {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }, []);

  const toggleTypeFilter = (code) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      const codes = new Set((next.get("type") || "").split(",").filter(Boolean));
      if (codes.has(code)) codes.delete(code); else codes.add(code);
      if (codes.size) next.set("type", [...codes].join(",")); else next.delete("type");
      return next;
    }, { replace: true });
  };

  const setSortKey = (key) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      if (key === "citations") next.delete("sort"); else next.set("sort", key);
      return next;
    }, { replace: true });
  };

  const clearFilters = () => {
    setSearchInput("");
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("type");
      return next;
    }, { replace: true });
  };

  // Type-only clear for the filter dropdown's own "Clear all" — clearFilters
  // above also wipes the search box, which is right for its own "no matches"
  // empty-state button but wrong for a control scoped to just the type list.
  const clearTypeFilter = () => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("type");
      return next;
    }, { replace: true });
  };

  if (selected) {
    return (
      <ViolatorDetail
        violator={selected}
        onBack={() => { setSelected(null); refresh().catch(() => {}); }}
        onMerged={refresh}
        canDelete={role === "admin"}
        isAdmin={role === "admin"}
      />
    );
  }

  const totalViolators = violators.length;
  const repeatOffenders = violators.filter((v) => v.citation_count >= 2).length;
  const mostCited = violators.reduce((best, v) => (!best || v.citation_count > best.citation_count ? v : best), null);

  const filtered = violators.filter((v) => {
    if (debouncedSearch) {
      const q = debouncedSearch.toLowerCase();
      const qt = q.replace(/\s+/g, " ").trim();
      const byName = v.full_name.toLowerCase().includes(q);
      const byTicket = (ticketsByViolator.get(v.id) ?? []).some((t) => t.includes(qt));
      if (!byName && !byTicket) return false;
    }
    if (sortKey === "repeat" && v.citation_count < 2) return false;
    if (sortKey === "open" && !(v.open_count > 0)) return false;
    if (typeFilter.size > 0) {
      const codes = violationsByViolator.get(v.id);
      if (!codes || ![...typeFilter].some((code) => codes.has(code))) return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    if (sortKey === "name") return a.full_name.localeCompare(b.full_name);
    if (sortKey === "recent") return new Date(b.last_seen ?? 0) - new Date(a.last_seen ?? 0);
    return b.citation_count - a.citation_count;
  });

  const hasActiveFilters = Boolean(debouncedSearch) || typeFilter.size > 0;
  // Citations behind the people currently listed (a person with 3 citations adds 3).
  const recordCount = filtered.reduce((sum, v) => sum + v.citation_count, 0);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-6 h-14 flex-shrink-0" style={{ borderBottom: "1px solid var(--border)" }}>
        <h1 className="text-xl font-bold" style={{ color: "var(--foreground)" }}>Individuals</h1>
        {/* The "on record" tally that used to sit here is the "Total Individuals"
            figure in the summary row immediately below, so this is the bell
            instead: what is still waiting to be reviewed. */}
        <NotificationBell alerts={alerts} onOpenAlerts={onOpenAlerts} />
      </div>

      <div className="flex-1 overflow-hidden flex flex-col px-6 py-4 gap-4">
        {/* Summary figures */}
        <div className="flex flex-wrap flex-shrink-0 rounded-xl overflow-hidden" style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
          <div className="flex-1 min-w-[140px] px-4 py-3" style={{ borderTop: "2px solid var(--avatar-0-text)", borderRight: "1px solid var(--border)" }}>
            <div className="flex items-center gap-1.5 text-[12px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted-foreground)" }}>
              <Users size={11} style={{ color: "var(--avatar-0-text)" }} /> Total Individuals
            </div>
            <div className="text-lg font-bold tabular-nums mt-1" style={{ color: "var(--foreground)" }}>{totalViolators}</div>
          </div>
          <div className="flex-1 min-w-[140px] px-4 py-3" style={{ borderTop: "2px solid var(--avatar-10-text)", borderRight: "1px solid var(--border)" }}>
            <div className="flex items-center gap-1.5 text-[12px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted-foreground)" }}>
              <Repeat size={11} style={{ color: "var(--avatar-10-text)" }} /> Repeat offenders
            </div>
            <div className="text-lg font-bold tabular-nums mt-1" style={{ color: "var(--foreground)" }}>
              {repeatOffenders}
            </div>
          </div>
          <div className="flex-1 min-w-[180px] px-4 py-3" style={{ borderTop: "2px solid var(--avatar-2-text)" }}>
            <div className="flex items-center gap-1.5 text-[12px] uppercase tracking-wide font-semibold" style={{ color: "var(--muted-foreground)" }}>
              <Award size={11} style={{ color: "var(--avatar-2-text)" }} /> Most cited
            </div>
            {mostCited ? (
              <div className="mt-1">
                <div className="text-[15px] font-semibold truncate" style={{ color: "var(--foreground)" }}>{mostCited.full_name}</div>
                <div className="text-[13px] tabular-nums" style={{ color: "var(--muted-foreground)" }}>
                  {mostCited.citation_count} record{mostCited.citation_count !== 1 ? "s" : ""}
                </div>
              </div>
            ) : (
              <div className="text-lg font-bold mt-1" style={{ color: "var(--muted-foreground)" }}>—</div>
            )}
          </div>
        </div>

        {/* Search + sort */}
        <div className="flex items-center gap-2 flex-shrink-0 flex-wrap">
          <div className="relative flex-1 min-w-[180px] max-w-md">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "var(--muted-foreground)" }} />
            <input
              ref={searchRef}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by name or ticket no.…"
              aria-label="Search violators by name"
              className="w-full pl-9 pr-8 py-2 rounded-lg text-sm outline-none"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            />
            {searchInput && (
              <button
                onClick={() => setSearchInput("")}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md"
                style={{ color: "var(--muted-foreground)" }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <div className="relative flex-shrink-0">
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value)}
              aria-label="Sort violators"
              className="appearance-none pl-3 pr-8 py-2 rounded-lg text-sm outline-none"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            >
              {SORT_OPTIONS.map((opt) => <option key={opt.key} value={opt.key}>{opt.label}</option>)}
            </select>
            <ChevronDown size={13} className="absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: "var(--muted-foreground)" }} />
          </div>

          {/* Type filter — shared with the Violations tab's, so the two
              can't drift into different rules/looks again. */}
          <div className="flex-shrink-0">
            <TypeFilterDropdown selected={typeFilter} onToggle={toggleTypeFilter} onClear={clearTypeFilter} />
          </div>

          <span className="ml-auto text-sm tabular-nums flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>
            {recordCount} record{recordCount !== 1 ? "s" : ""}
          </span>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto pr-3" style={{ scrollbarGutter: "stable" }}>
          {loading ? (
            <div className="space-y-2" aria-busy="true" aria-label="Loading violator log">
              {Array.from({ length: 6 }).map((_, i) => <SkeletonRow key={i} />)}
            </div>
          ) : loadError ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16">
              <AlertTriangle size={22} style={{ color: "#ef4444" }} />
              <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>{loadError}</div>
            </div>
          ) : violators.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-16">
              <User size={22} style={{ color: "var(--muted-foreground)" }} />
              <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>No violators on record yet.</div>
            </div>
          ) : sorted.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 py-16">
              <Search size={22} style={{ color: "var(--muted-foreground)" }} />
              <div className="text-sm" style={{ color: "var(--muted-foreground)" }}>No matches for your search or filters.</div>
              {hasActiveFilters && (
                <button onClick={clearFilters} className="text-[14px] font-medium px-3 py-1.5 rounded-lg"
                  style={{ background: "var(--secondary)", color: "var(--primary)", border: "1px solid var(--border)" }}>
                  Clear filters
                </button>
              )}
            </div>
          ) : (
            <div className="space-y-2 lk-results" data-pending={searchPending || undefined}>
              {sorted.map((v) => {
                const tier = citationTier(v.citation_count);
                return (
                  <button
                    key={v.id}
                    onClick={() => setSelected(v)}
                    className="violator-row lk-row-in w-full flex items-center gap-3 px-4 py-3 rounded-xl text-left outline-none"
                    style={{
                      background: "var(--card)",
                      border: "1px solid var(--border)",
                      borderLeft: `3px solid ${avatarStyle(v.full_name).color}`,
                    }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = "var(--secondary)"; }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = "var(--card)"; }}
                  >
                    <div className="w-9 h-9 rounded-lg flex items-center justify-center text-xs font-bold flex-shrink-0"
                      style={avatarStyle(v.full_name)}>
                      {v.first_name[0]}{v.last_name[0]}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-[15px] font-medium truncate" style={{ color: "var(--foreground)" }}>{v.full_name}</div>
                      {v.last_seen && (
                        <div className="text-[13px]" style={{ color: "var(--muted-foreground)" }} title={fmtDate(v.last_seen)}>
                          Last seen {relativeTime(v.last_seen)}
                        </div>
                      )}
                    </div>
                    <ViolationIconCluster codes={violationsByViolator.get(v.id)} />
                    <span className="text-[13px] font-semibold px-2.5 py-1 rounded-full flex-shrink-0 tabular-nums" style={TIER_STYLE[tier]}>
                      {v.citation_count} record{v.citation_count !== 1 ? "s" : ""}
                      {v.open_count != null && v.open_count !== v.citation_count && ` · ${v.open_count} open`}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
