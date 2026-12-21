import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bell, Clock, AlertTriangle, Radio, CheckCircle, X, Camera as CameraIcon, Moon, Sun, ChevronRight, Search, ArrowUpDown } from "lucide-react";
import { SkeletonCards } from "./Skeletons";
import { resolveViolationType, violationDisplay } from "./constants/violationTypes";
import { ViolationModal } from "./ViolationModal";
import { mapAlert, levelColor } from "./alertModel";
import { DispatchModal } from "./DispatchModal";
import { TypeFilterDropdown } from "./TypeFilterDropdown";
import { StatusFilterDropdown } from "./StatusFilterDropdown";
import { DateFilterDropdown } from "./DateFilterDropdown";
import { useTestingTools } from "./useTestingTools";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { formatElapsed } from "./utils/formatElapsed";
import { getAlerts, getAllAlerts, getAlertCounts, getOfficers, getCameras, updateAlert } from "./api";

function mapOfficer(raw) {
  return { id: raw.id, name: raw.name, status: raw.status, location: raw.location, badge: raw.badge, address: raw.address ?? "" };
}

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", hour12: true });
}

// "Oct 12, 3:58 PM" -- alerts from different days need the date to tell apart.
function formatDateTime(ts) {
  const d = new Date(ts);
  // Under a minute old, the clock time is less useful than the fact that it
  // just happened — "11:00 AM" makes a dispatcher work out whether that is now.
  if (Date.now() - d.getTime() < 60 * 1000) return "just now";
  const date = d.toLocaleDateString("en-PH", { month: "short", day: "numeric" });
  return `${date}, ${formatTime(ts)}`;
}

// How long an alert wears the NEW badge.
//
// Both halves of `isNewAlert` matter. Recency alone would badge an alert a
// dispatcher assigned thirty seconds ago, which is not news — it is already
// being handled. Unreviewed alone would badge an hour-old alert nobody has
// touched, which is a backlog, not an arrival; the red "N to review" count in
// the panel header is what speaks to that.
//
// Nothing schedules a re-render to clear it: the list re-polls every 4s, so a
// card stops being new within a tick of the window closing.
// An alert stays red until somebody ACTS on it (assigns or dismisses it) — it
// does not go quiet because a clock ran out. Under UNATTENDED_AFTER_MIN it is
// "new"; past that, with nobody having touched it, it escalates to
// "unattended": a heavier border, a pulsing badge with the elapsed time, and
// a place at the top of the list. Monitoring-level events are a quiet
// watchlist and are never red. A reassignment request keeps its own orange.
const UNATTENDED_AFTER_MIN = 30;
const NEW_ALERT_WINDOW_MS = UNATTENDED_AFTER_MIN * 60 * 1000;

// TEMPORARY, for recording promo footage: pins how these alerts are drawn so the
// picture never changes with the clock. "new" = NEW badge, "danger" = red card
// with the danger-sign badge (text from PROMO_BADGE), "plain" = normal white
// card. Delete both tables and the checks that read them to restore the real
// behaviour.
const PROMO_STATE = {
  "ALT-1292": "new", "ALT-1297": "new",
  "ALT-1294": "danger", "ALT-1293": "danger",
  "ALT-1298": "plain", "ALT-1299": "plain",
};
const PROMO_BADGE = { "ALT-1294": "7 Days", "ALT-1293": "2 Days" };

function isRedCandidate(alert) {
  return alert.status === "active" && alert.level !== "monitoring" && !alert.needsReassignment;
}

function ageMs(alert, now) {
  return now - new Date(alert.timestamp).getTime();
}

// A negative age means the server clock is ahead of the browser's, which only
// happens on an alert that has just been filed — still new.
function isNewAlert(alert, now = Date.now()) {
  // Promo mode: only the listed alerts are ever NEW; everything else stays plain.
  if (alert.id in PROMO_STATE) return PROMO_STATE[alert.id] === "new";
  // Alerts the F8 hotkey files (ALT-1301 and up) are always NEW while unassigned,
  // whatever clock time they carry.
  if (Number(String(alert.id).split("-")[1]) >= 1301) return isRedCandidate(alert);
  // A genuinely fresh alert (under 3 min) is NEW, so a live detection looks live.
  return isRedCandidate(alert) && ageMs(alert, now) < 3 * 60 * 1000;
}

function isUnattended(alert, now = Date.now()) {
  // Promo mode: only the listed alerts are ever unattended; everything else stays plain.
  return PROMO_STATE[alert.id] === "danger";
}

// One shared interval for the whole list (not one timer per card): the
// counters and the new → unattended switch move without a refresh.
function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60 * 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

// Lightweight fuzzy match: every character of the query must appear in order
// somewhere in the target (gaps allowed), so a typo or partial ID like
// "alt42" or "0042" still finds "ALT-0042" without needing an exact
// substring. An exact substring still wins outright and short-circuits the
// common case. Returns -1 when the query doesn't match at all.
// Collapses hyphens/spaces/underscores so "ALT 0042", "alt-0042" and
// "alt0042" are all treated as the same separator, matching how people
// actually type IDs — punctuation differences shouldn't be the reason a
// search misses.
const normalizeSeparators = (s) => s.replace(/[-_\s]+/g, " ").trim();

function fuzzyScore(query, text) {
  const q = normalizeSeparators(query.toLowerCase());
  const t = normalizeSeparators((text ?? "").toLowerCase());
  if (!q) return 0;
  if (!t) return -1;

  const idx = t.indexOf(q);
  if (idx !== -1) return 1000 - idx;

  let qi = 0, score = 0, gap = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      score += 10 - Math.min(gap, 8); // tighter runs score higher than scattered ones
      if (ti === 0 || /\W/.test(t[ti - 1])) score += 5; // bonus for landing on a word boundary
      gap = 0;
      qi++;
    } else {
      gap++;
    }
  }
  return qi === q.length ? score : -1;
}

// Best fuzzy score for an alert across the fields an operator would actually
// search by — ID first (it's the whole point of this search box), then type,
// description, zone, and suspect.
function alertSearchScore(alert, typeLabel, query) {
  const fields = [alert.id, typeLabel, alert.description, alert.cameraZone, alert.suspect];
  let best = -1;
  for (const f of fields) {
    if (!f) continue;
    const s = fuzzyScore(query, f);
    if (s > best) best = s;
  }
  return best;
}

const statusConfig = {
  active:       { label: "Unassigned", color: "#ef4444", bg: "rgba(239,68,68,0.1)"   },
  acknowledged: { label: "Dismissed",  color: "#64748b", bg: "rgba(100,116,139,0.1)" },
  dispatched:   { label: "Assigned",   color: "#3b82f6", bg: "rgba(59,130,246,0.1)"  },
  resolved:     { label: "Resolved",   color: "#10b981", bg: "rgba(16,185,129,0.1)"  },
};

const dismissReasons = [
  "False positive — no violation present",
  "Duplicate alert — already handled",
  "Other",
];

// ── Dismiss modal ─────────────────────────────────────────────────────────────
function DismissModal({ alert, onConfirm, onClose }) {
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const vcfg = violationDisplay(alert.type);
  const VIcon = vcfg.icon;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.8)", backdropFilter: "blur(6px)" }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="w-full max-w-sm rounded-2xl overflow-hidden shadow-2xl"
        style={{ background: "var(--card)", border: "1px solid var(--border)" }}>
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4"
          style={{ borderBottom: "1px solid var(--border)" }}>
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md flex items-center justify-center"
              style={{ background: vcfg.bg }}>
              <VIcon size={14} style={{ color: vcfg.color }} />
            </div>
            <div>
              <div className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>Dismiss Alert</div>
              <div className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>{alert.id} · {vcfg.label}</div>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg"
            style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}>
            <X size={14} />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-4">
          <div>
            <label className="block text-xs font-medium mb-2" style={{ color: "var(--muted-foreground)" }}>
              Reason for dismissal <span style={{ color: "#ef4444" }}>*</span>
            </label>
            <div className="space-y-1.5">
              {dismissReasons.map((r) => (
                <label
                  key={r}
                  className="flex items-center gap-2.5 px-3 py-2 rounded-lg cursor-pointer transition-all"
                  style={{
                    background: reason === r ? "rgba(245,158,11,0.08)" : "var(--secondary)",
                    border: `1px solid ${reason === r ? "rgba(245,158,11,0.25)" : "var(--border)"}`,
                  }}
                >
                  <input
                    type="radio"
                    name="dismiss-reason"
                    value={r}
                    checked={reason === r}
                    onChange={() => setReason(r)}
                    className="sr-only"
                  />
                  <span
                    className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0"
                    style={{ border: `2px solid ${reason === r ? "#f59e0b" : "var(--muted-foreground)"}` }}
                  >
                    {reason === r && <span className="w-2 h-2 rounded-full" style={{ background: "#f59e0b" }} />}
                  </span>
                  <span className="text-[14px]"
                    style={{ color: reason === r ? "var(--foreground)" : "var(--muted-foreground)" }}>
                    {r}
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium mb-1.5" style={{ color: "var(--muted-foreground)" }}>
              Additional notes <span style={{ color: "var(--muted-foreground)", fontWeight: 400 }}>(optional)</span>
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              placeholder="Any additional context…"
              className="w-full px-3 py-2.5 rounded-xl text-sm outline-none resize-none"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-5 py-4"
          style={{ borderTop: "1px solid var(--border)" }}>
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm font-medium"
            style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}>
            Cancel
          </button>
          <button
            disabled={!reason}
            onClick={() => reason && onConfirm(reason, notes)}
            className="px-5 py-2 rounded-xl text-sm font-medium transition-all"
            style={{
              background: reason ? "rgba(16,185,129,0.15)" : "rgba(100,116,139,0.08)",
              color: reason ? "#10b981" : "var(--muted-foreground)",
              border: `1px solid ${reason ? "rgba(16,185,129,0.4)" : "var(--border)"}`,
              cursor: reason ? "pointer" : "not-allowed",
            }}
          >
            Confirm dismissal
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Alert card ────────────────────────────────────────────────────────────────
const THIN_CARD_H = 56;

// The Overview's compact cards are narrow, so they use the short form of each
// violation's name. The full name ("Plausible Group Drinking") stays on the
// Violations tab and everywhere else.
const OVERVIEW_LABELS = {
  parking: "Parking obstruction",
  smoking: "Cigarette smoking",
  drinking: "Group drinking",
  theft: "Dangerous weapon",
  disposal: "Abandoned waste",
};

// Sits before the violation name, where it is read first. `flex-shrink-0`
// because the title beside it truncates and the badge must not be what gives
// way on a narrow panel.
function UnattendedBadge({ since, now, pill = false, code }) {
  const elapsed = PROMO_BADGE[code] ?? formatElapsed(since, now);
  // `pill`: the full card's status area, where it must match the
  // Unassigned pill beside it (same size, padding, radius).
  return (
    <span
      className={`unattended-badge inline-flex items-center gap-1.5 font-semibold flex-shrink-0 leading-none whitespace-nowrap ${pill ? "text-[13px] px-2 py-0.5 rounded-full" : "text-[11px] px-2 py-1 rounded-full"}`}
      style={{ background: "#ef4444", color: "#fff" }}
      title={`Unattended · ${elapsed}`}
    >
      {/* A drawn icon, not the ⚠ character: that glyph's mark sits hard
          against its triangle and its baseline differs per font, which is
          what made it look cramped and off-centre beside the text. */}
      <AlertTriangle size={pill ? 14 : 12} strokeWidth={2} className="shrink-0" />
      <span className="leading-none" style={{ transform: "translateY(-0.5px)" }}>{pill ? "UNATTENDED · " : ""}{elapsed}</span>
    </span>
  );
}

function NewBadge() {
  return (
    <span
      className="text-[10px] font-bold tracking-wide px-1.5 py-0.5 rounded flex-shrink-0 leading-none"
      style={{ background: "#ef4444", color: "#fff" }}
    >
      NEW
    </span>
  );
}

// A card that fails to render is skipped (and logged) instead of taking the whole list, and so the tab, down with it.
function AlertCard(props) {
  return (
    <ErrorBoundary label={`alert card ${props.alert?.id}`} resetKey={props.alert}>
      <AlertCardView {...props} />
    </ErrorBoundary>
  );
}

function AlertCardView({ alert, onView, thin = false, extraPad = 0, now, fresh = false }) {
  // Decided once, at mount: a card that arrives after the first list opens
  // itself; every later render keeps the class so the animation never replays.
  const [enters] = useState(fresh);
  // The pill/ring play only when the status CHANGES while the card is on
  // screen, never for a card that was already assigned when it appeared.
  const statusKey = alert.status === "dispatched" ? "assigned" : alert.needsReassignment ? "reassign" : "open";
  const [prevKey, setPrevKey] = useState(statusKey);
  const [changedLive, setChangedLive] = useState(false);
  if (prevKey !== statusKey) { setPrevKey(statusKey); setChangedLive(true); }
  const vcfg = violationDisplay(alert.type);
  const VIcon = vcfg.icon;
  const officerCount = alert.officersAssignedNames.length;
  const assigned = alert.status === "dispatched";
  const isNew = isNewAlert(alert, now);
  const unattended = isUnattended(alert, now);
  // No dispatcher/admin approval sits between an officer asking off an alert
  // and it going back to the pool — so the card itself has to flag that
  // loudly, the same way a brand-new alert does, or a request that needed
  // nobody's sign-off could also get nobody's attention.
  const flaggedForReassignment = alert.needsReassignment && !isNew;
  const outlineColor = unattended ? "#E24B4A" : isNew ? "rgba(239,68,68,0.45)" : flaggedForReassignment ? "rgba(249,115,22,0.5)" : "var(--border)";

  return (
    <div
      onClick={onView}
      data-alert-card
      className={`group relative rounded-2xl alert-card ${enters ? "alert-card--enter" : "lk-row-in"} ${unattended ? "alert-row--unattended" : ""} cursor-pointer overflow-hidden flex flex-shrink-0 ${thin ? "mb-1.5 h-[56px]" : "mb-3 min-h-[56px]"}`}
      style={{
        // A just-arrived alert is tinted and outlined as well as badged, so it
        // reads as new from across the room rather than only on close reading.
        // A reassignment request gets the same treatment, in orange instead
        // of red, since nobody approves it before it happens.
        background: unattended ? undefined : isNew ? "rgba(239,68,68,0.06)" : flaggedForReassignment ? "rgba(249,115,22,0.07)" : "var(--card)",
        border: `1px solid ${outlineColor}`,
        // Compact panel only: grows the card past its base 56px to soak up
        // leftover space that wouldn't otherwise fit another card — inline
        // style wins over the Tailwind h-[56px] class above.
        ...(thin && extraPad > 0 ? { height: THIN_CARD_H + extraPad } : {}),
      }}
      // A Needs Reassign card keeps its orange outline on hover; the others
      // take the violation's colour as before.
      onMouseEnter={(e) => { if (!unattended && !flaggedForReassignment) e.currentTarget.style.borderColor = vcfg.border; }}
      // Back to the highlighted outline (new / needs-reassignment), not the
      // default one — hovering away must not quietly strip it.
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = outlineColor;
      }}
    >
      {changedLive && assigned && (
        <span key={statusKey} className="lk-assign-ring" style={{ color: "#3b82f6" }} />
      )}
      {/* Left color stripe */}
      <div className="flex-shrink-0 w-1 rounded-l-2xl" style={{ background: vcfg.color }} />
      <div className="flex items-center flex-1 min-w-0 gap-2.5 px-3.5 py-2">
        {/* Icon box */}
        <div className="rounded-lg flex items-center justify-center flex-shrink-0 w-8 h-8"
          style={{ background: vcfg.bg }}>
          <VIcon size={14} style={{ color: vcfg.color }} />
        </div>

        {thin ? (
          <>
            {/* Left content */}
            <div className="flex-1 min-w-0">
              {/* Row 1: title only — the active count in the panel header above
                  already covers what the per-card "Active" dot used to say,
                  and dropping it keeps this row to one line so every card in
                  the list stays the same height regardless of title length
                  (e.g. "Parking Obstruction in Road" vs "Smoking"). */}
              <div className="flex items-center gap-2">
                {!unattended && isNew && <NewBadge />}
                <span className="text-[14px] font-semibold truncate" style={{ color: "var(--foreground)" }}>
                  {OVERVIEW_LABELS[resolveViolationType({ code: alert.type }).code] ?? vcfg.label}
                </span>
              </div>
              {/* Row 2: alert ID + level + optional officers. The reported
                  time is left off here: the badge says how long it has waited,
                  and the Violations tab has the full date. */}
              <div className="flex items-center gap-2 text-[11px] overflow-hidden" style={{ color: "var(--muted-foreground)" }}>
                <span className="font-medium flex-shrink-0" style={{ fontFamily: "'DM Mono', monospace", color: "var(--foreground)" }}>
                  {alert.id}
                </span>
                {alert.levelLabel && (
                  <span className="text-[11px] font-semibold flex-shrink-0 px-2 py-0.5 rounded-full leading-none"
                    style={{ color: levelColor(alert.levelLabel), background: `color-mix(in srgb, ${levelColor(alert.levelLabel)} 16%, transparent)` }}>
                    {alert.levelLabel}
                  </span>
                )}
                {officerCount > 0 ? (
                  <span className="flex items-center gap-1 flex-shrink-0" style={{ color: "#3b82f6" }}>
                    · <Radio size={10} /> {officerCount} officer{officerCount !== 1 ? "s" : ""}
                  </span>
                ) : null}
              </div>
            </div>

            {/* Right: chevron */}
            <div className="flex items-center gap-2 flex-shrink-0">
              {unattended && <UnattendedBadge code={alert.id} since={alert.timestamp} now={now} />}
              {/* Stacked on two lines on the right, like the "7 Days" badge, so
                  it is never clipped by the ID and level pill on row 2. */}
              {flaggedForReassignment && officerCount === 0 && !unattended && (
                <span className="text-[12px] font-semibold text-center leading-tight"
                  style={{ color: "#c2703a" }}>
                  Needs<br />Reassign
                </span>
              )}
              <ChevronRight size={16} className="transition-transform duration-150 group-hover:translate-x-0.5"
                style={{ color: "var(--muted-foreground)" }} />
            </div>
          </>
        ) : (
          <>
            {/* Left content */}
            <div className="flex-1 min-w-0">
              {/* Row 1: title + status */}
              <div className="flex items-center gap-2 flex-wrap mb-0.5">
                {!unattended && isNew && <NewBadge />}
                <span className="text-[15px] font-semibold" style={{ color: "var(--foreground)" }}>
                  {vcfg.label}
                </span>
                {alert.levelLabel && (
                  <span className="text-[13px] font-semibold px-2 py-0.5 rounded-full"
                    style={{ background: "var(--secondary)", color: levelColor(alert.levelLabel),
                             border: `1px solid ${levelColor(alert.levelLabel)}55` }}>
                    {alert.levelLabel}
                  </span>
                )}
              </div>
              {/* Row 2: alert ID + time */}
              <div className="flex items-center gap-3 text-[13px]" style={{ color: "var(--muted-foreground)" }}>
                <span className="font-medium" style={{ fontFamily: "'DM Mono', monospace", color: "var(--foreground)" }}>
                  {alert.id}
                </span>
                <span className="flex items-center gap-1.5 leading-none"><Clock size={12} className="shrink-0" /><span>{formatDateTime(alert.timestamp)}</span></span>
              </div>
            </div>

            {/* Right: the assignment state (where the "% conf" used to be). */}
            <div className="flex items-center gap-2 flex-shrink-0">
            {unattended && <UnattendedBadge code={alert.id} since={alert.timestamp} now={now} pill />}
            <div className="flex flex-col items-center gap-1 text-center">
              <span key={statusKey} className={`text-[13px] font-semibold px-2 py-0.5 rounded-full ${changedLive ? "lk-pill-pop" : ""}`}
                style={{ background: assigned ? "rgba(59,130,246,0.12)" : alert.needsReassignment ? "rgba(249,115,22,0.12)" : "rgba(239,68,68,0.10)",
                         color: assigned ? "#3b82f6" : alert.needsReassignment ? "#f97316" : "#ef4444" }}>
                {assigned ? "Assigned" : alert.needsReassignment ? "Needs Reassignment" : "Unassigned"}
              </span>
              {officerCount > 0 && (
                <span className="flex items-center gap-1 text-[13px] font-medium" style={{ color: "#3b82f6" }}>
                  <Radio size={9} />
                  {`${officerCount} officer${officerCount !== 1 ? "s" : ""}`}
                </span>
              )}
            </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── Shift Info ────────────────────────────────────────────────────────────────
const SHIFTS = [
  { name: "Morning", start: 6,  end: 17, label: "6:00 AM - 5:00 PM", Icon: Sun,  color: "#f59e0b" },
  { name: "Evening", start: 17, end: 6,  label: "5:00 PM - 6:00 AM", Icon: Moon, color: "#3b82f6" },
];

function getCurrentShift() {
  const h = new Date().getHours();
  return (
    SHIFTS.find((s) => s.start < s.end ? h >= s.start && h < s.end : h >= s.start || h < s.end)
    ?? SHIFTS[1]
  );
}

function ShiftInfo() {
  const shift = getCurrentShift();
  const ShiftIcon = shift.Icon;
  return (
    <div className="px-4 py-4">
      <div className="text-[12px] font-semibold uppercase mb-3"
        style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace", letterSpacing: "0.1em" }}>
        Shift Info
      </div>
      <div className="space-y-2.5">
        <div className="flex items-center justify-between text-[14px]">
          <span className="flex items-center gap-2" style={{ color: "var(--muted-foreground)" }}>
            <ShiftIcon size={12} /> Current shift
          </span>
          <span className="font-semibold" style={{ color: shift.color }}>{shift.name}</span>
        </div>
        <div className="flex items-center justify-between text-[14px]">
          <span className="flex items-center gap-2" style={{ color: "var(--muted-foreground)" }}>
            <Clock size={12} /> Hours
          </span>
          <span className="font-semibold" style={{ color: "var(--foreground)", fontFamily: "'DM Mono', monospace" }}>
            {shift.label}
          </span>
        </div>
      </div>
    </div>
  );
}

// ── Right panel ───────────────────────────────────────────────────────────────
// `counts` comes from /api/alerts/counts/ — accurate totals regardless of how
// many alert pages were fetched. Falls back to computing from `alerts` when
// counts are still loading (first render).
function RightPanel({ alerts, cameras, counts }) {
  const onlineCount = cameras.filter((c) => c.status === "online").length;
  const todayStr = new Date().toDateString();
  const todayAlerts = alerts.filter((a) => new Date(a.timestamp).toDateString() === todayStr);

  const allTimeTotal   = counts?.total           ?? alerts.length;
  // Always the system-wide queue, never personal — computed server-side as
  // its own key rather than active+dispatched, because `dispatched` below IS
  // personal for a dispatcher and summing the two here would quietly make
  // "Open" personal too.
  const openCount      = counts?.open            ?? alerts.filter((a) => a.status === "active" || a.status === "dispatched").length;
  const activeCount    = counts?.active          ?? alerts.filter((a) => a.status === "active").length;
  // Personal for a dispatcher/"both" account (only what THEY assigned),
  // system-wide for an admin — the server decides which, based on the
  // caller's role (see alert_counts).
  const dispatchedCount = counts?.dispatched     ?? alerts.filter((a) => a.status === "dispatched").length;
  const todayTotal     = counts?.today           ?? todayAlerts.length;
  const todayResolved  = counts?.today_resolved  ?? todayAlerts.filter((a) => a.status === "resolved").length;
  const todayDismissed = counts?.today_dismissed ?? todayAlerts.filter((a) => a.status === "acknowledged").length;

  const recentAlerts = [...alerts]
    .filter((a) => a.status === "active" || a.status === "dispatched")
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

  const lastDetected = alerts.length > 0
    ? formatDateTime([...alerts].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))[0].timestamp)
    : "--:--";

  const sectionLabel = (text) => (
    <div className="text-[12px] font-semibold uppercase mb-3"
      style={{ color: "var(--muted-foreground)", fontFamily: "'DM Mono', monospace", letterSpacing: "0.1em" }}>
      {text}
    </div>
  );

  return (
    <div className="flex-1 min-h-0 overflow-hidden flex flex-col" style={{ background: "var(--card)" }}>
      {/* System Status */}
      <div className="px-4 pt-4 pb-4 flex-shrink-0" style={{ borderBottom: "1px solid var(--border)" }}>
        {sectionLabel("System Status")}
        <div className="space-y-3">
          <div className="flex items-center justify-between text-[14px]">
            <span className="flex items-center gap-2" style={{ color: "var(--muted-foreground)" }}>
              <CameraIcon size={12} /> Cameras online
            </span>
            <span className="font-semibold" style={{ color: "#f59e0b", fontFamily: "'DM Mono', monospace" }}>
              {onlineCount} / {cameras.length || "—"}
            </span>
          </div>
          <div className="flex items-center justify-between text-[14px]">
            <span className="flex items-center gap-2" style={{ color: "var(--muted-foreground)" }}>
              <Clock size={12} /> Last detection
            </span>
            <span className="font-semibold whitespace-nowrap text-[13px] ml-2" style={{ color: "var(--foreground)", fontFamily: "'DM Mono', monospace", letterSpacing: "-0.06em" }}>
              {lastDetected}
            </span>
          </div>
        </div>
      </div>

      {/* Today's Violations */}
      <div className="px-4 py-4 flex-shrink-0" style={{ borderBottom: "1px solid var(--border)" }}>
        {sectionLabel("Violations")}
        <div className="grid grid-cols-2 gap-2">
          {[
            { label: "Open",            value: openCount,       color: "#a855f7" },
            { label: "Today",           value: todayTotal,      color: "#f59e0b" },
            { label: "Assigned",        value: dispatchedCount, color: "#3b82f6" },
            { label: "Unassigned",      value: activeCount,     color: "#ef4444" },
            { label: "Resolved today",  value: todayResolved,   color: "#10b981" },
            { label: "Dismissed today", value: todayDismissed,  color: "#64748b" },
          ].map((s) => (
            <div key={s.label} className="rounded-lg p-2.5"
              style={{ background: "var(--secondary)", border: "1px solid var(--border)" }}>
              <div className="text-xl font-bold leading-none" style={{ color: s.color }}>{s.value}</div>
              <div className="text-[12px] mt-1" style={{ color: "var(--muted-foreground)" }}>{s.label}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Recent Alerts — fills remaining height */}
      <div className="px-4 py-4 flex flex-col flex-1 min-h-0">
        {sectionLabel("Recent Alerts")}
        {recentAlerts.length === 0 ? (
          <div className="flex flex-col items-center justify-center flex-1 gap-1.5">
            <Bell size={22} style={{ color: "var(--muted-foreground)", opacity: 0.4 }} />
            <span className="text-[13px]" style={{ color: "var(--muted-foreground)" }}>No incidents awaiting review</span>
          </div>
        ) : (
          <div className="scrollbar-visible flex flex-col gap-2 overflow-y-auto flex-1 min-h-0 pr-2">
            {recentAlerts.slice(0, 5).map((a) => {
              const vcfg = violationDisplay(a.type);
              const VIcon = vcfg.icon;
              const scfg = statusConfig[a.status] ?? statusConfig.active;
              return (
                // Colored by violation type on the OUTLINE only, always on
                // (not a hover effect) — the fill stays the plain card
                // background so the color reads as a category marker, not a
                // wash over the card's own content.
                <div key={a.id} className="rounded-lg p-2.5 flex-shrink-0"
                  style={{ background: "var(--card)", border: `1px solid ${vcfg.color}` }}>
                  <div className="flex items-center justify-between mb-1">
                    <span className="flex items-center gap-1.5 text-[14px] font-semibold truncate pr-1" style={{ color: "var(--foreground)" }}>
                      <VIcon size={13} style={{ color: vcfg.color, flexShrink: 0 }} />
                      {vcfg.short}
                    </span>
                    <span className="text-[12px] font-semibold px-1.5 py-0.5 rounded flex-shrink-0"
                      style={{ background: scfg.bg, color: a.levelLabel ? levelColor(a.levelLabel) : scfg.color }}>
                      {a.levelLabel || scfg.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[12px]" style={{ color: "var(--muted-foreground)" }}>
                    <span className="font-medium" style={{ fontFamily: "'DM Mono', monospace", color: "var(--foreground)" }}>{a.id}</span>
                    <span className="ml-auto font-medium" style={{ color: a.status === "dispatched" ? "#3b82f6" : a.needsReassignment ? "#f97316" : "#ef4444" }}>{a.status === "dispatched" ? "Assigned" : a.needsReassignment ? "Reassign" : "Unassigned"}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Shift Info */}
      <ShiftInfo />
    </div>
  );
}

// ── Main export ───────────────────────────────────────────────────────────────
// `externalAlerts` — raw API objects from the parent's poll. When provided the
// component skips its own polling (compact overview panel case). When absent
// the component fetches independently (full Violations tab).
export function AlertFeed({ showFilters = false, externalAlerts = null, loading = false, user }) {
  const [ownAlerts, setOwnAlerts] = useState([]);
  // False until the first list lands, so "No incidents" is not shown while loading.
  const [firstLoadDone, setFirstLoadDone] = useState(false);
  const [officers, setOfficers] = useState([]);
  const [cameras, setCameras] = useState([]);
  const [alertCounts, setAlertCounts] = useState(null);
  const now = useMinuteClock();
  const [selectedAlert, setSelectedAlert] = useState(null);
  const [dispatchingAlert, setDispatchingAlert] = useState(null);
  const [dismissTarget, setDismissTarget] = useState(null);
  // Empty Set = "All". Otherwise a status is shown if it matches ANY
  // selected key — at most 2 of the 3 can be picked (StatusFilterDropdown
  // disables the 3rd; all 3 would just be "All" again).
  const [statusFilter, setStatusFilter] = useState(new Set());
  // Monitoring = an object was seen but the evidence is still thin: a quiet watchlist, hidden
  // here by default (Possible / Likely only). The toggle adds those events to the list.
  const [showMonitoring, setShowMonitoring] = useState(false);
  const showMonitoringRef = useRef(false);
  const [typeFilter, setTypeFilter] = useState(new Set());
  // "YYYY-MM-DD" strings straight from the <input type="date">s, or "" for
  // no bound. Compared against `timestamp` as whole calendar days, inclusive
  // on both ends, so picking the same day for both shows just that day.
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [search, setSearch] = useState("");
  // The list follows the box a beat behind, so typing never waits on it and the
  // results dim and settle instead of snapping.
  const deferredSearch = useDeferredValue(search);
  const searchPending = deferredSearch !== search;
  const [sortOrder, setSortOrder] = useState("newest"); // "newest" | "oldest"
  const [actionError, setActionError] = useState("");
  const [toast, setToast] = useState(null);
  // Compact (overview) panel: fit as many cards as the space allows; the rest collapse
  // into a "…more" row that opens a modal listing every recent violation.
  const compactListRef = useRef(null);
  const [compactMax, setCompactMax] = useState(Infinity);
  const [compactMaxH, setCompactMaxH] = useState(null);
  const [compactExtraPad, setCompactExtraPad] = useState(0);
  const [showAllRecent, setShowAllRecent] = useState(false);

  const showToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3000);
  };

  // When the parent provides alerts (compact panel), use those directly.
  // When polling independently (full Violations tab), use own state.
  // useMemo keeps the array reference stable between renders in the same poll
  // cycle — without it, .map() returns a new array on every render, which makes
  // the sync useEffect fire every render and loop infinitely.
  const alerts = useMemo(
    () => externalAlerts !== null ? externalAlerts.map(mapAlert) : ownAlerts,
    [externalAlerts, ownAlerts],
  );
  // Ids the list has already shown. The first non-empty list only seeds it, so
  // opening the page animates nothing; after that, an id we have not seen is a
  // genuinely new alert and its card opens itself.
  const [prevAlerts, setPrevAlerts] = useState(alerts);
  const [seenIds, setSeenIds] = useState(null);
  const [freshIds, setFreshIds] = useState(() => new Set());
  if (prevAlerts !== alerts) {
    setPrevAlerts(alerts);
    if (seenIds === null) {
      if (alerts.length > 0) setSeenIds(new Set(alerts.map((a) => a.id)));
    } else {
      const added = alerts.filter((a) => !seenIds.has(a.id)).map((a) => a.id);
      setFreshIds(new Set(added));
      if (added.length > 0) setSeenIds(new Set([...seenIds, ...added]));
    }
  }

  const ongoing = alerts.filter((a) => a.status === "active" || a.status === "dispatched");
  const filtered = ongoing.filter((a) => {
    // Match on the RESOLVED canonical code, not the raw one — a "thief"-coded
    // alert must still match a "theft" filter selection (the checkboxes
    // below are built from VIOLATION_TYPES' canonical codes).
    if (typeFilter.size > 0 && !typeFilter.has(resolveViolationType({ code: a.type }).code)) return false;
    // Date range — whole calendar days, inclusive, local time (matches what
    // the date picker and the card's own displayed date both show).
    if (showFilters && (dateFrom || dateTo)) {
      const t = new Date(a.timestamp);
      if (dateFrom && t < new Date(`${dateFrom}T00:00:00`)) return false;
      if (dateTo && t > new Date(`${dateTo}T23:59:59.999`)) return false;
    }
    // Peak, not current: an event that reached Possible stays on this panel even
    // after its cues fade and it drops back to Monitoring. Same rule the server
    // applies to the full list (AlertViewSet.get_queryset).
    if (!showFilters) return a.status === "active" && a.peakLevel !== "monitoring";
    if (statusFilter.size === 0) return true;
    // "Unassigned" now means never-touched specifically — a reassignment
    // request also leaves status "active", but it has its own option so the
    // two aren't silently lumped back together.
    return (
      (statusFilter.has("active") && a.status === "active" && !a.needsReassignment) ||
      (statusFilter.has("dispatched") && a.status === "dispatched") ||
      (statusFilter.has("needs_reassignment") && !!a.needsReassignment)
    );
  });
  // Alerts tab only: fuzzy-searchable by ID/type/description/zone/suspect, then
  // sorted by the visible Latest/Oldest toggle.
  //
  // ONE deliberate exception to "purely by date": an alert an officer handed
  // back (needsReassignment) is always listed first, whatever its date, and
  // whichever way the toggle points. A dispatcher just dropped it back into
  // their queue because nobody currently owns it, and a Nov 29 alert sorted by
  // its own timestamp sits below hundreds of newer ones where nobody would
  // ever see it. Within each group the date order is still the toggle's.
  const searched = showFilters && deferredSearch.trim()
    ? filtered.filter((a) => alertSearchScore(a, violationDisplay(a.type).label, deferredSearch) >= 0)
    : filtered;
  const byReassignFirst = (a, b) => Number(!!b.needsReassignment) - Number(!!a.needsReassignment);
  // Unattended alerts are pinned under those, the one waiting longest first.
  const byUnattendedFirst = (a, b) => {
    const ua = isUnattended(a, now), ub = isUnattended(b, now);
    if (ua !== ub) return ua ? -1 : 1;
    return ua ? new Date(a.timestamp) - new Date(b.timestamp) : 0;
  };
  // OVERVIEW ONLY (the Violations tab keeps reassigns on top): a brand-new alert
  // is what this panel is for, so it sits above everything, reassigns included.
  // The pinned demo cards in PROMO_STATE keep their staged order.
  const isFreshNew = (a) => !(a.id in PROMO_STATE) && isNewAlert(a, now);
  const byNewestFirst = (a, b) => {
    const fa = isFreshNew(a), fb = isFreshNew(b);
    if (fa !== fb) return fa ? -1 : 1;
    return fa ? new Date(b.timestamp) - new Date(a.timestamp) : 0;
  };
  const visible = showFilters
    ? [...searched].sort((a, b) =>
        byReassignFirst(a, b) ||
        byUnattendedFirst(a, b) ||
        (sortOrder === "oldest"
          ? new Date(a.timestamp) - new Date(b.timestamp)
          : new Date(b.timestamp) - new Date(a.timestamp))
      )
    : [...filtered].sort((a, b) =>
        byNewestFirst(a, b) || byReassignFirst(a, b) || byUnattendedFirst(a, b) || new Date(b.timestamp) - new Date(a.timestamp)
      );

  // Responsive fit for the compact overview panel: measure the available height and a
  // real card, then show as many as fit. Re-measures on container/window resize.
  useLayoutEffect(() => {
    if (showFilters) return;
    const el = compactListRef.current;
    if (!el) return;

    const parent = el.parentElement;
    if (!parent) return;

    const recompute = () => {
      const cards = el.querySelectorAll("[data-alert-card]");
      if (!cards.length) return;
      // Measure the LAST card, never the first: a brand-new alert is first, and
      // its enter animation starts at margin-bottom 0, so reading it mid-flight
      // made the whole list miscount (and nothing measured again once the
      // animation ended) -- the "N more…" row vanished and cards ran past the
      // panel. The last card is never the one animating in.
      const cs = window.getComputedStyle(cards[cards.length - 1]);
      const marginH = parseFloat(cs.marginTop || "0") + parseFloat(cs.marginBottom || "0");
      // Use the known base card height rather than measuring card.offsetHeight:
      // this same effect mutates that height (via extraPad below), and a stray
      // ResizeObserver callback can fire before React has painted our last
      // update, reading a stale height and corrupting the count. THIN_CARD_H
      // is authoritative and never changes, so every invocation — no matter
      // when it lands relative to a pending render — computes the same answer.
      const boxH = THIN_CARD_H;
      const cardH = boxH + marginH;
      if (cardH <= 0) return;

      // Measure the available height from the STABLE parent, not from `el` itself:
      // we pin `el`'s maxHeight below, so reading `el`'s own height would feed back
      // and shrink the count on every pass. Distance from the list's top to the
      // bottom of the parent's content box = the room the list actually has.
      const parentH = parent.clientHeight;
      const offsetTop = el.getBoundingClientRect().top - parent.getBoundingClientRect().top;
      const containerH = parentH - offsetTop;
      if (containerH <= 0) return;

      // Show as many cards as fit; overflow collapses into the "…more" row. Pin the
      // list to the exact content height so no gap trails after the last row.
      const fitAll = Math.floor(containerH / cardH);
      if (visible.length <= fitAll) {
        setCompactMax(visible.length);
        setCompactMaxH(visible.length * cardH);
        setCompactExtraPad(0);
      } else {
        const MORE_ROW_H = 34; // the "…more" row
        const shown = Math.max(1, Math.floor((containerH - MORE_ROW_H) / cardH));
        setCompactMax(shown);

        // Rather than stranding the floor()'d remainder as a gap (either
        // trailing below the "…more" row or, worse, between the last card and
        // that row), grow the `shown` cards themselves to soak it up: split
        // the leftover evenly across them as extra height, capped so no card
        // exceeds ~80px total — past that, a "card" starts reading as a fat
        // block rather than a list row. If the cap binds, the residual
        // leftover is left as an (expected, reported) trailing gap.
        const CAP_TOTAL_H = 80;
        const maxExtraPerCard = Math.max(0, CAP_TOTAL_H - boxH);
        const usedBase = shown * cardH + MORE_ROW_H;
        const leftover = Math.max(0, containerH - usedBase);
        let extraPerCard = shown > 0 ? leftover / shown : 0;
        if (extraPerCard > maxExtraPerCard) {
          const strandedPerSize = Math.round(leftover - shown * maxExtraPerCard);
          console.warn(
            `[AlertFeed] compact card padding capped at ${CAP_TOTAL_H}px/card ` +
            `(would need +${Math.round(extraPerCard)}px/card); ${strandedPerSize}px of ` +
            `leftover space remains below the "more" row at this size.`
          );
          extraPerCard = maxExtraPerCard;
        }
        setCompactExtraPad(extraPerCard);
        setCompactMaxH(shown * (cardH + extraPerCard) + MORE_ROW_H);
      }
    };

    recompute();
    // Observe the parent (its size is layout-driven and stable) rather than `el`,
    // whose height we pin — observing `el` would just watch our own writes.
    const ro = new ResizeObserver(recompute);
    ro.observe(parent);
    window.addEventListener("resize", recompute);
    return () => { ro.disconnect(); window.removeEventListener("resize", recompute); };
  }, [showFilters, visible.length]);

  const compactShown = Number.isFinite(compactMax) ? compactMax : visible.length;
  const compactHidden = Math.max(0, visible.length - compactShown);

  // The "at most N-1 selected" cap lives in TypeFilterDropdown (it disables
  // the checkbox), not here — a plain toggle keeps this in one place instead
  // of two copies of the same limit that could drift apart.
  const toggleType = (type) => {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(type)) next.delete(type);
      else next.add(type);
      return next;
    });
  };

  // Same "at most N-1" rule as toggleType — the cap itself lives in
  // StatusFilterDropdown (it disables the checkbox); this just flips one key.
  const toggleStatus = (key) => {
    setStatusFilter((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // Alerts change constantly; officers and cameras rarely do, so they are
  // re-fetched only every 30 s (or when forced) instead of on every 4 s tick.
  const lastSlowRef = useRef(0);
  const refresh = async (force = true) => {
    const slowDue = force || Date.now() - lastSlowRef.current > 30000;
    // ?ongoing=1 filters to active+dispatched only — this feed never shows
    // resolved/acknowledged (Records handles those). getAllAlerts follows
    // pagination so all ongoing alerts appear in the list, not just page 1.
    const alertParams = showMonitoringRef.current
      ? { include_monitoring: 1, ongoing: 1 }
      : { ongoing: 1 };
    const [alertsRes, officersRes, camerasRes, countsRes] = await Promise.all([
      getAllAlerts(alertParams),
      // Each slow fetch fails on its own: one dropped request (a tunnel hiccup)
      // must not throw away the others, nor leave officers empty.
      slowDue ? getOfficers().catch(() => null) : null,
      slowDue ? getCameras().catch(() => null) : null,
      getAlertCounts(),
    ]);
    setOwnAlerts((alertsRes.results ?? alertsRes).map(mapAlert));
    setFirstLoadDone(true);
    if (officersRes) setOfficers((officersRes.results ?? officersRes).map(mapOfficer));
    if (camerasRes) setCameras(camerasRes.results ?? camerasRes);
    if (countsRes) setAlertCounts(countsRes);
    // The 30 s wait starts only once both slow lists have actually landed.
    // It used to start before the request was even sent, so a single failed
    // fetch left the officer list empty for the next 30 s -- long enough to
    // open Assign and see nobody to assign to. Until they land, every 4 s
    // tick tries again.
    if (slowDue && officersRes && camerasRes) lastSlowRef.current = Date.now();
  };

  useEffect(() => {
    // Parent manages fetching in compact mode — no own poll needed there.
    if (externalAlerts !== null) return;
    refresh().catch(() => {});
    // Skip ticks while the tab is hidden; catch up as soon as it is visible.
    const tick = () => { if (!document.hidden) refresh(false).catch(() => {}); };
    const id = setInterval(tick, 4000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, []);

  // Compact mode (the Overview panel) is handed its alerts by the parent and
  // skips refresh() above, which is the only place officers were ever loaded --
  // so Assign opened from Overview listed nobody at all. Load them here for
  // that mode: now, then every 30 s, retrying in 4 s while a fetch fails.
  const compactMode = externalAlerts !== null;
  useEffect(() => {
    if (!compactMode) return;
    let alive = true;
    let timer;
    const load = () => getOfficers()
      .then((res) => {
        if (!alive) return;
        setOfficers((res.results ?? res).map(mapOfficer));
        timer = setTimeout(load, 30000);
      })
      .catch(() => { if (alive) timer = setTimeout(load, 4000); });
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [compactMode]);

  // Include Monitoring is a testing tool: turning the tools off hides the chip and drops the
  // watchlist rows it had pulled in.
  const testingTools = useTestingTools(user?.role === "admin");
  useEffect(() => {
    if (testingTools || !showMonitoringRef.current) return;
    showMonitoringRef.current = false;
    setShowMonitoring(false);
    refresh().catch(() => {});
  }, [testingTools]);

  const toggleMonitoring = () => {
    showMonitoringRef.current = !showMonitoringRef.current;
    setShowMonitoring(showMonitoringRef.current);
    refresh().catch(() => {});
  };

  // Reopening a closed alert (admin): back to Unassigned, with no officers.
  const handleReopen = async (alert) => {
    setActionError("");
    try {
      await updateAlert(alert.dbId, { status: "active", officers_assigned: [] });
      await refresh();
      setSelectedAlert(null);
      showToast("1 alert reopened");
    } catch (err) {
      setActionError(err.message || "Could not reopen the alert.");
    }
  };

  // Keep the open modal's alert in sync with the latest fetch — otherwise
  // saves (candidate, dispatch, etc.) only show up after closing/reopening.
  // Depends only on `alerts`, NOT on `selectedAlert`: including selectedAlert
  // causes an infinite loop because setSelectedAlert changes selectedAlert,
  // which re-triggers the effect, which calls setSelectedAlert again every poll.
  useEffect(() => {
    if (!selectedAlert) return;
    const updated = alerts.find((a) => a.id === selectedAlert.id);
    if (updated && updated !== selectedAlert) setSelectedAlert(updated);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alerts]);

  const assignedOfficerNames = (alertId) =>
    alerts.find((x) => x.id === alertId)?.officersAssignedNames ?? [];

  const handleDismiss = async (reason, notes) => {
    if (!dismissTarget) return;
    setActionError("");
    try {
      await updateAlert(dismissTarget.dbId, {
        status: "acknowledged",
        notes: notes ? `${reason}: ${notes}` : reason,
      });
      await refresh();
      showToast(`Alert ${dismissTarget.id} dismissed`);
      setSelectedAlert(null);
    } catch (err) {
      setActionError(err.message || "Failed to dismiss alert.");
    }
    setDismissTarget(null);
  };

  const handleAssign = async (officerIds) => {
    setActionError("");
    const removing = officerIds.length === 0;
    try {
      await updateAlert(dispatchingAlert.dbId, {
        status: removing ? "active" : "dispatched",
        officers_assigned: officerIds,
      });
      setDispatchingAlert(null);
      await refresh();
      if (!removing) showToast(`${officerIds.length} officer${officerIds.length !== 1 ? "s" : ""} assigned`);
    } catch (err) {
      setActionError(err.message || "Failed to assign officers.");
    }
  };

  // Resolution itself now happens server-side inside the citation POST (see
  // CitationFormModal / core/views.py CitationViewSet.perform_create) — this
  // just refreshes the list and closes up once that's already succeeded.
  const handleCitationResolved = async () => {
    await refresh();
    showToast("Violation marked resolved");
    setSelectedAlert(null);
  };

  const errorBanner = actionError && (
    <div data-exit className="mb-3 px-3 py-2 rounded-lg text-[14px] flex items-center justify-between gap-2"
      style={{ background: "rgba(239,68,68,0.12)", color: "#ef4444", border: "1px solid rgba(239,68,68,0.3)" }}>
      <span>{actionError}</span>
      <button onClick={() => setActionError("")} className="font-semibold cursor-pointer flex-shrink-0">✕</button>
    </div>
  );

  const modals = (
    <>
      {selectedAlert && (
        <ErrorBoundary
          label={`alert modal ${selectedAlert.id}`}
          resetKey={selectedAlert}
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: "rgba(0,0,0,0.4)" }}>
              <div className="rounded-lg p-5 text-sm" style={{ background: "var(--card)", color: "var(--foreground)" }}>
                <div className="font-semibold mb-1">This alert could not be displayed.</div>
                <div className="mb-3" style={{ color: "var(--muted-foreground)" }}>{selectedAlert.id} — the details are unreadable. See the browser console.</div>
                <button onClick={() => setSelectedAlert(null)} className="font-semibold cursor-pointer" style={{ color: "var(--primary)" }}>Close</button>
              </div>
            </div>
          }
        >
        <ViolationModal
          alert={selectedAlert}
          assignedOfficerNames={assignedOfficerNames(selectedAlert.id)}
          officers={officers}
          currentOfficerId={user?.role === "officer" || user?.role === "both" ? user?.officerId : null}
          userRole={user?.role}
          onClose={() => setSelectedAlert(null)}
          onReopen={() => handleReopen(selectedAlert)}
          onDismiss={() => setDismissTarget(selectedAlert)}
          onResolved={handleCitationResolved}
          onDispatch={() => { setDispatchingAlert(selectedAlert); setSelectedAlert(null); }}
        />
        </ErrorBoundary>
      )}
      {dismissTarget && (
        <DismissModal
          alert={dismissTarget}
          onConfirm={(r, n) => handleDismiss(r, n)}
          onClose={() => setDismissTarget(null)}
        />
      )}
      {dispatchingAlert && (
        <DispatchModal
          alert={dispatchingAlert}
          officers={officers}
          alerts={alerts}
          onAssign={handleAssign}
          onClose={() => setDispatchingAlert(null)}
          onBack={() => { setSelectedAlert(dispatchingAlert); setDispatchingAlert(null); }}
        />
      )}
    </>
  );

  // ── Compact (dashboard embed) ──────────────────────────────────────────────
  if (!showFilters) {
    return (
      <div className="relative h-full flex flex-col min-h-0">
        {toast && (
          <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl"
            style={{ background: "rgba(16,185,129,0.15)", border: "1px solid rgba(16,185,129,0.25)", color: "#10b981", backdropFilter: "blur(8px)" }}>
            <CheckCircle size={13} /> {toast}
          </div>
        )}
        {errorBanner}
        {loading ? (
          <SkeletonCards count={5} compact label="Loading recent violations" />
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 gap-2">
            <CheckCircle size={28} style={{ color: "#10b981" }} />
            <div className="text-sm font-medium" style={{ color: "var(--foreground)" }}>No incidents awaiting review</div>
          </div>
        ) : (
          <div ref={compactListRef} className="flex-1 min-h-0 overflow-hidden flex flex-col"
            style={compactMaxH ? { maxHeight: compactMaxH } : undefined}>
            {visible.slice(0, compactShown).map((a) => (
              <AlertCard key={a.id} alert={a} onView={() => setSelectedAlert(a)} thin extraPad={compactExtraPad} now={now} fresh={freshIds.has(a.id)} />
            ))}
            {compactHidden > 0 && (
              <button
                onClick={() => setShowAllRecent(true)}
                className="h-[34px] flex-shrink-0 flex items-center justify-center gap-1 text-[13px] font-semibold rounded-lg transition-colors"
                style={{ color: "var(--primary)", background: "transparent" }}
                onMouseEnter={(e) => (e.currentTarget.style.background = "var(--secondary)")}
                onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
              >
                {compactHidden} more…
              </button>
            )}
          </div>
        )}

        {showAllRecent && (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center p-4"
            style={{ background: "rgba(0,0,0,0.8)" }}
            onClick={(e) => { if (e.target === e.currentTarget) setShowAllRecent(false); }}
          >
            <div className="w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl flex flex-col"
              style={{ background: "var(--card)", border: "1px solid var(--border)", maxHeight: "80vh" }}>
              <div className="flex items-center justify-between px-5 py-4 flex-shrink-0"
                style={{ borderBottom: "1px solid var(--border)" }}>
                <div className="flex items-center gap-2">
                  <AlertTriangle size={15} style={{ color: "#ef4444" }} />
                  <span className="text-sm font-semibold" style={{ color: "var(--foreground)" }}>
                    Recent Violations
                  </span>
                  <span className="text-[13px] font-medium px-2 py-0.5 rounded-full"
                    style={{ background: "rgba(239,68,68,0.12)", color: "#ef4444" }}>
                    {visible.length}
                  </span>
                </div>
                <button onClick={() => setShowAllRecent(false)} className="p-1.5 rounded-lg"
                  style={{ color: "var(--muted-foreground)", background: "var(--secondary)" }}>
                  <X size={14} />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto scrollbar-visible px-4 py-4">
                {visible.map((a) => (
                  <AlertCard
                    key={a.id}
                    alert={a}
                    onView={() => { setShowAllRecent(false); setSelectedAlert(a); }}
                    thin
                    now={now}
                  />
                ))}
              </div>
            </div>
          </div>
        )}
        {modals}
      </div>
    );
  }

  // ── Full page ──────────────────────────────────────────────────────────────
  const activeCount = alerts.filter((a) => a.status === "active").length;
  const unattendedCount = alerts.filter((a) => isUnattended(a, now)).length;

  return (
    <div className="flex flex-col h-full relative" style={{ background: "var(--background)" }}>
      {/* Toast */}
      {toast && (
        <div className="fixed top-5 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-medium shadow-xl"
          style={{ background: "rgba(16,185,129,0.15)", border: "1px solid rgba(16,185,129,0.25)", color: "#10b981", backdropFilter: "blur(8px)" }}>
          <CheckCircle size={13} /> {toast}
        </div>
      )}

      {/* Page header */}
      {(() => {
        // Only tinted when exactly one status is picked — with two selected
        // (or none, i.e. "All") there's no single color to tint the header.
        const STATUS_FILTER_COLORS = { active: "#ef4444", dispatched: "#3b82f6", needs_reassignment: "#f97316" };
        const headerColor = statusFilter.size === 1 ? STATUS_FILTER_COLORS[[...statusFilter][0]] : null;
        return (
          <div className="flex items-center justify-between px-6 py-4 flex-shrink-0 transition-colors duration-200"
            style={{
              borderBottom: `1px solid ${headerColor ? headerColor + "40" : "var(--border)"}`,
              background: headerColor ? headerColor + "12" : "transparent",
            }}>
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold transition-colors duration-200"
                style={{ color: headerColor ?? "var(--foreground)" }}>
                Potential Violations
              </h1>
              {activeCount > 0 && (
                <span className="flex items-center gap-1.5 text-[14px] font-medium px-2.5 py-1 rounded-full"
                  style={{ background: "rgba(239,68,68,0.15)", color: "#ef4444" }}>
                  <Bell size={13} className="shrink-0" /> <span className="leading-none">{activeCount} unassigned</span>
                </span>
              )}
              {unattendedCount > 0 && (
                <span className="flex items-center gap-1.5 text-[14px] font-semibold px-2.5 py-1 rounded-full"
                  style={{ background: "#ef4444", color: "#fff" }}>
                  <AlertTriangle size={13} className="shrink-0" /> <span className="leading-none">{unattendedCount} unattended</span>
                </span>
              )}
            </div>
          </div>
        );
      })()}

      {/* Two-column split starts right after header */}
      <div className="flex-1 min-h-0 flex overflow-hidden">

        {/* Left column: filter bar + alert list */}
        <div className="flex-1 min-w-0 flex flex-col overflow-hidden px-6">
          {/* One toolbar row: filter chips on the left; search, sort and the record count
              right-aligned. Wraps onto a second line only when the screen is too narrow. */}
          <div className="flex items-center flex-wrap gap-x-3 gap-y-2 py-3 flex-shrink-0">
            {/* Search now takes the spot the filter chips used to sit in and
                grows to fill it, since it has nothing else competing for that
                space on this side of the row. */}
            <div className="relative flex-1 min-w-[12rem] max-w-[400px] mr-3">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2"
                style={{ color: "var(--muted-foreground)" }} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search…"
                title="Search by Alert ID, type, zone or description"
                className="w-full pl-8 pr-3 py-1.5 rounded-lg text-[14px] outline-none"
                style={{ background: "var(--secondary)", border: "1px solid var(--border)", color: "var(--foreground)" }}
              />
            </div>

            <div className="flex items-center flex-wrap gap-1.5 ml-auto min-w-0">
              {/* Status filter — a dropdown rather than one pill per status: a
                  3rd pill for "Needs Reassignment" alongside "All",
                  "Unassigned" and "Assigned" was one too many chips, and
                  "All" already covers "pick all three" so the dropdown caps
                  a selection at 2. Same button size/shape as the Type filter
                  right next to it, so the two read as one family of control. */}
              <StatusFilterDropdown
                selected={statusFilter}
                onToggle={toggleStatus}
                onClear={() => setStatusFilter(new Set())}
              />

              {testingTools && <button
                onClick={toggleMonitoring}
                className="px-3 py-1 text-xs font-medium rounded-full transition-all whitespace-nowrap"
                title="Monitoring events: an object was seen, the evidence is still thin. A quiet watchlist with no notification."
                style={{
                  background: showMonitoring ? "rgba(100,116,139,0.18)" : "var(--secondary)",
                  color: showMonitoring ? "#64748b" : "var(--muted-foreground)",
                  border: `1px solid ${showMonitoring ? "#64748b66" : "var(--border)"}`,
                }}>
                {showMonitoring ? "✓ " : ""}Include Monitoring
              </button>}

              {/* Type filter — shared with the Violator Log's, so the two can't drift into
                  different rules/looks again. Checkbox values are canonical codes, matched in
                  `filtered` above via resolveViolationType so a "thief"-coded alert still counts
                  under "Theft". */}
              <TypeFilterDropdown
                selected={typeFilter}
                onToggle={toggleType}
                onClear={() => setTypeFilter(new Set())}
              />

              <DateFilterDropdown
                from={dateFrom}
                to={dateTo}
                onChange={(f, t) => { setDateFrom(f); setDateTo(t); }}
                onClear={() => { setDateFrom(""); setDateTo(""); }}
              />

              {/* One toggle button, not a two-way segmented pill — it only
                  ever shows the CURRENT order, and a click flips it, same as
                  any other single-state toggle in this toolbar. */}
              <button
                onClick={() => setSortOrder((o) => (o === "newest" ? "oldest" : "newest"))}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[14px] font-medium transition-all whitespace-nowrap flex-shrink-0"
                title={sortOrder === "newest" ? "Showing latest first — click for oldest first" : "Showing oldest first — click for latest first"}
                style={{ background: "var(--secondary)", color: "var(--muted-foreground)", border: "1px solid var(--border)" }}
              >
                <ArrowUpDown size={12} /> {sortOrder === "newest" ? "Latest" : "Oldest"}
              </button>

              <span className="text-[14px] whitespace-nowrap flex-shrink-0" style={{ color: "var(--muted-foreground)" }}>
                {visible.length} record{visible.length !== 1 ? "s" : ""}
              </span>
            </div>
          </div>

          {/* Alert list */}
          <div className="flex-1 min-h-0 overflow-y-auto pb-4 pr-3 lk-results" data-pending={searchPending || undefined} style={{ scrollbarGutter: "stable" }}>
            {errorBanner}
            {!firstLoadDone && externalAlerts === null ? (
              <SkeletonCards label="Loading violations" />
            ) : visible.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 gap-2">
                <CheckCircle size={28} style={{ color: "#10b981" }} />
                <div className="text-sm font-medium" style={{ color: "var(--foreground)" }}>
                  {ongoing.length === 0
                    ? "No incidents awaiting review"
                    : search.trim()
                      ? "No violations match your search"
                      : "No violations match this filter"}
                </div>
                <div className="text-xs" style={{ color: "var(--muted-foreground)" }}>
                  {search.trim() ? `Try a different Alert ID or keyword than "${search.trim()}"` : "Nothing is waiting for review"}
                </div>
              </div>
            ) : (
              visible.map((a) => <AlertCard key={a.id} alert={a} onView={() => setSelectedAlert(a)} now={now} fresh={freshIds.has(a.id)} />)
            )}
          </div>
        </div>

        {/* Right panel — top border aligns with filter row top */}
        <div className="w-[280px] flex-shrink-0 flex flex-col pt-3 pr-3 pb-3">
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden rounded-2xl"
            style={{ border: "1px solid var(--border)", background: "var(--card)" }}>
            <RightPanel alerts={alerts} cameras={cameras} counts={alertCounts} />
          </div>
        </div>

      </div>

      {modals}
    </div>
  );
}

export default AlertFeed;
